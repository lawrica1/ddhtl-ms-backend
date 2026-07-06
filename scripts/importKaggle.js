#!/usr/bin/env node
/**
 * importKaggle.js
 * ─────────────────────────────────────────────────────────────────────────────
 * Bulk-imports a Kaggle dataset (CSV + images folder) into the DDHTL-MS
 * training dataset.  Uploads images to Cloudinary and saves TrainingExample
 * documents in MongoDB.
 *
 * USAGE:
 *   cd backend
 *   node scripts/importKaggle.js \
 *     --csv    ../kaggle-data/labels.csv \
 *     --images ../kaggle-data/images \
 *     --type   land_title          [optional if CSV has a type column]
 *     --user   <MongoDB ObjectId of admin user>
 *     --verify                            [auto-verify imported examples]
 *     --limit  100                        [max rows to import, default: all]
 *     --skip   0                          [skip first N rows]
 *     --dry-run                           [parse CSV only, don't upload/save]
 *
 * REQUIREMENTS:
 *   - backend/.env must be present with MONGODB_URI and Cloudinary credentials
 *   - kaggleFieldMap.js must be configured to match your CSV column names
 *
 * The script is resumable: it tracks imported filenames in a local
 * .import-progress.json file and skips already-processed rows on re-run.
 * ─────────────────────────────────────────────────────────────────────────────
 */

require('dotenv').config({ path: require('path').join(__dirname, '../.env') });

const fs      = require('fs');
const path    = require('path');
const readline = require('readline');
const mongoose = require('mongoose');

// Parse CLI args before loading models (avoids mongoose "not connected" warnings)
const args = (() => {
  const map = {};
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith('--')) {
      const key = argv[i].slice(2);
      const val = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true;
      map[key] = val;
    }
  }
  return map;
})();

const CSV_PATH    = args.csv    ? path.resolve(args.csv)    : null;
const IMAGES_DIR  = args.images ? path.resolve(args.images) : null;
const FORCED_TYPE = args.type   || null;    // 'land_title'
const USER_ID     = args.user   || null;
const AUTO_VERIFY = 'verify' in args;
const DRY_RUN     = 'dry-run' in args;
const LIMIT       = args.limit  ? parseInt(args.limit)  : Infinity;
const SKIP        = args.skip   ? parseInt(args.skip)   : 0;
const PROGRESS_FILE = path.join(__dirname, '.import-progress.json');

// ── Validate required args ────────────────────────────────────────────────────
if (!CSV_PATH || !IMAGES_DIR) {
  console.error('Usage: node importKaggle.js --csv <path> --images <dir> [--user <id>] [--type <type>] [--verify] [--dry-run]');
  process.exit(1);
}
if (!fs.existsSync(CSV_PATH))   { console.error(`CSV not found: ${CSV_PATH}`);      process.exit(1); }
if (!fs.existsSync(IMAGES_DIR)) { console.error(`Images dir not found: ${IMAGES_DIR}`); process.exit(1); }

// ── Load after env is available ───────────────────────────────────────────────
const fieldMap       = require('../config/kaggleFieldMap');
const TrainingExample = require('../models/TrainingExample');
const { uploadBuffer } = require('../services/cloudinary.service');

// ── Progress tracking (for resumable imports) ──────────────────────────────────
let progress = { imported: [], failed: [] };
if (fs.existsSync(PROGRESS_FILE)) {
  try { progress = JSON.parse(fs.readFileSync(PROGRESS_FILE, 'utf8')); } catch {}
}
const saveProgress = () => fs.writeFileSync(PROGRESS_FILE, JSON.stringify(progress, null, 2));
const alreadyImported = new Set(progress.imported);

// ── CSV parser (no external deps — handles quoted fields with commas) ──────────
const parseCSV = (filePath) => {
  const text = fs.readFileSync(filePath, 'utf8');
  const lines = text.split(/\r?\n/).filter(Boolean);
  if (lines.length < 2) throw new Error('CSV must have a header row and at least one data row.');

  const parseRow = (line) => {
    const fields = [];
    let current = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        if (inQuotes && line[i + 1] === '"') { current += '"'; i++; }
        else { inQuotes = !inQuotes; }
      } else if (ch === ',' && !inQuotes) {
        fields.push(current.trim());
        current = '';
      } else {
        current += ch;
      }
    }
    fields.push(current.trim());
    return fields;
  };

  const headers = parseRow(lines[0]).map((h) => h.toLowerCase().replace(/\s+/g, '_'));
  const rows = [];
  for (let i = 1; i < lines.length; i++) {
    const values = parseRow(lines[i]);
    if (values.every((v) => v === '')) continue; // skip blank rows
    const row = {};
    headers.forEach((h, idx) => { row[h] = values[idx] ?? ''; });
    rows.push(row);
  }
  return rows;
};

// ── Map a CSV row to TrainingExample fields ────────────────────────────────────
const getDocumentType = (row) => {
  if (FORCED_TYPE) return FORCED_TYPE;
  if (!fieldMap.documentTypeColumn) return null;
  const raw = (row[fieldMap.documentTypeColumn] || '').toLowerCase().trim();
  for (const [type, aliases] of Object.entries(fieldMap.documentTypeValues)) {
    if (aliases.includes(raw)) return type;
  }
  return null;
};

const extractFields = (row, _docType) => {
  const mapping = fieldMap.landTitle;
  const result = {};
  for (const [stdField, csvCol] of Object.entries(mapping)) {
    if (!csvCol) continue;
    const val = row[csvCol.toLowerCase().replace(/\s+/g, '_')] ?? null;
    if (val !== null && val !== '') result[stdField] = val;
  }
  return result;
};

const getImagePath = (row) => {
  const col = fieldMap.imageFilenameColumn.toLowerCase().replace(/\s+/g, '_');
  const filename = row[col] || '';
  if (!filename) return null;

  // Try exact match first, then common image extensions
  const exts = ['', '.jpg', '.jpeg', '.png', '.tif', '.tiff', '.webp'];
  for (const ext of exts) {
    const p = path.join(IMAGES_DIR, filename + ext);
    if (fs.existsSync(p)) return p;
  }

  // Search subdirectories one level deep
  const subDirs = fs.readdirSync(IMAGES_DIR, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name);
  for (const sub of subDirs) {
    for (const ext of exts) {
      const p = path.join(IMAGES_DIR, sub, filename + ext);
      if (fs.existsSync(p)) return p;
    }
  }
  return null;
};

// ── Supported MIME types ──────────────────────────────────────────────────────
const MIME_MAP = {
  '.jpg':  'image/jpeg', '.jpeg': 'image/jpeg',
  '.png':  'image/png',  '.tif':  'image/tiff',
  '.tiff': 'image/tiff', '.webp': 'image/webp',
};

// ── Progress bar helper ───────────────────────────────────────────────────────
const bar = (done, total) => {
  const pct  = Math.floor((done / total) * 30);
  const fill = '█'.repeat(pct) + '░'.repeat(30 - pct);
  return `[${fill}] ${done}/${total}`;
};

// ── Main ──────────────────────────────────────────────────────────────────────
(async () => {
  console.log('\n═══════════════════════════════════════════════════════');
  console.log('  DDHTL-MS — Kaggle Dataset Importer');
  console.log('═══════════════════════════════════════════════════════');
  console.log(`  CSV:         ${CSV_PATH}`);
  console.log(`  Images dir:  ${IMAGES_DIR}`);
  console.log(`  Forced type: ${FORCED_TYPE || '(from CSV column)'}`);
  console.log(`  Auto-verify: ${AUTO_VERIFY}`);
  console.log(`  Dry run:     ${DRY_RUN}`);
  console.log('───────────────────────────────────────────────────────\n');

  // 1. Parse CSV
  console.log('📄 Parsing CSV...');
  let rows;
  try {
    rows = parseCSV(CSV_PATH);
  } catch (err) {
    console.error('CSV parse error:', err.message);
    process.exit(1);
  }
  console.log(`   Found ${rows.length} data rows.\n`);

  // Apply skip/limit
  const workRows = rows.slice(SKIP, SKIP + LIMIT);

  if (DRY_RUN) {
    console.log('DRY RUN — parsing first 5 rows without uploading:\n');
    workRows.slice(0, 5).forEach((row, i) => {
      const docType = getDocumentType(row);
      const fields  = docType ? extractFields(row, docType) : {};
      const imgPath = getImagePath(row);
      console.log(`Row ${i + 1 + SKIP}:`);
      console.log(`  documentType: ${docType || '⚠️  NOT DETECTED'}`);
      console.log(`  image:        ${imgPath || '⚠️  NOT FOUND'}`);
      console.log(`  fields:       ${JSON.stringify(fields, null, 2).split('\n').join('\n              ')}`);
      console.log();
    });
    console.log('Dry run complete. Remove --dry-run to import for real.');
    process.exit(0);
  }

  // 2. Connect to MongoDB
  if (!process.env.MONGODB_URI) {
    console.error('MONGODB_URI not set in backend/.env');
    process.exit(1);
  }
  console.log('🔗 Connecting to MongoDB...');
  await mongoose.connect(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 15000 });
  console.log('   Connected.\n');

  // 3. Resolve admin user ID
  let addedBy;
  if (USER_ID) {
    addedBy = mongoose.Types.ObjectId.isValid(USER_ID)
      ? new mongoose.Types.ObjectId(USER_ID)
      : null;
    if (!addedBy) { console.error('Invalid --user ObjectId:', USER_ID); process.exit(1); }
  } else {
    // Fall back to first admin user
    const User = require('../models/User');
    const admin = await User.findOne({ role: 'admin' });
    if (!admin) { console.error('No admin user found. Pass --user <ObjectId>'); process.exit(1); }
    addedBy = admin._id;
    console.log(`👤 Using admin: ${admin.username} (${admin._id})\n`);
  }

  // 4. Process rows
  let imported = 0, skipped = 0, failed = 0;
  const errors = [];

  for (let i = 0; i < workRows.length; i++) {
    const row      = workRows[i];
    const rowNum   = i + 1 + SKIP;
    const filename = row[fieldMap.imageFilenameColumn?.toLowerCase().replace(/\s+/g, '_')] || `row_${rowNum}`;

    process.stdout.write(`\r  ${bar(i, workRows.length)}  ${i}/${workRows.length}  `);

    // Skip already-imported
    if (alreadyImported.has(filename)) { skipped++; continue; }

    try {
      // a. Determine document type
      const docType = getDocumentType(row);
      if (!docType) {
        throw new Error(`Could not determine document type. Set --type or check documentTypeColumn in kaggleFieldMap.js`);
      }

      // b. Find image file
      const imgPath = getImagePath(row);
      if (!imgPath) throw new Error(`Image not found for filename: ${filename}`);

      const ext      = path.extname(imgPath).toLowerCase();
      const mimeType = MIME_MAP[ext] || 'image/jpeg';
      const buffer   = fs.readFileSync(imgPath);

      // c. Upload to Cloudinary
      const folder   = 'land-titles';
      const imageUrl = await uploadBuffer(buffer, `training-data/${folder}`, 'image');

      // d. Extract fields
      const correctFields = extractFields(row, docType);

      // e. Read optional metadata
      const language  = row[fieldMap.languageColumn?.toLowerCase().replace(/\s+/g, '_')]?.toLowerCase() || 'unknown';
      const condition = row[fieldMap.documentConditionColumn?.toLowerCase().replace(/\s+/g, '_')]?.toLowerCase() || 'good';
      const rawQ      = row[fieldMap.qualityScoreColumn?.toLowerCase().replace(/\s+/g, '_')];
      const quality   = rawQ ? parseFloat(rawQ) : 0.8;
      const notes     = row[fieldMap.notesColumn?.toLowerCase().replace(/\s+/g, '_')] || '';

      // f. Save to MongoDB
      await TrainingExample.create({
        documentType:      docType,
        imageUrl,
        mimeType,
        correctFields,
        language:          ['french','english','bilingual','unknown'].includes(language) ? language : 'unknown',
        documentCondition: ['good','fair','poor'].includes(condition) ? condition : 'good',
        qualityScore:      isNaN(quality) ? 0.8 : Math.min(1, Math.max(0, quality)),
        notes,
        verified:          AUTO_VERIFY,
        useForClassifier:  true,
        addedBy,
      });

      progress.imported.push(filename);
      alreadyImported.add(filename);
      saveProgress();
      imported++;

    } catch (err) {
      failed++;
      errors.push({ row: rowNum, filename, error: err.message });
      progress.failed.push({ filename, error: err.message });
      saveProgress();
    }
  }

  process.stdout.write('\n\n');

  // 5. Summary
  console.log('═══════════════════════════════════════════════════════');
  console.log('  IMPORT COMPLETE');
  console.log('═══════════════════════════════════════════════════════');
  console.log(`  ✅ Imported:    ${imported}`);
  console.log(`  ⏭️  Skipped:     ${skipped} (already imported)`);
  console.log(`  ❌ Failed:      ${failed}`);
  if (errors.length > 0) {
    console.log('\n  Errors:');
    errors.slice(0, 20).forEach(({ row, filename, error }) => {
      console.log(`    Row ${row} [${filename}]: ${error}`);
    });
    if (errors.length > 20) console.log(`    ... and ${errors.length - 20} more (see .import-progress.json)`);
  }
  if (!AUTO_VERIFY) {
    console.log('\n  ⚠️  Examples are NOT verified yet.');
    console.log('     Go to AI Training Data → click each example → mark as Verified,');
    console.log('     OR re-run with --verify to auto-verify all imported examples.');
  }
  console.log('\n  Progress saved to: backend/scripts/.import-progress.json');
  console.log('  Re-run the command to resume from where it left off.');
  console.log('═══════════════════════════════════════════════════════\n');

  await mongoose.disconnect();
})();
