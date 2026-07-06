#!/usr/bin/env node
/**
 * testModel.js
 * ─────────────────────────────────────────────────────────────────────────────
 * Quick smoke-test for the DDHTL-MS AI pipeline:
 *   1. Document Classifier  — identify land_title
 *   2. HTR Extraction       — extract fields with per-field confidence
 *   3. Few-shot injection   — verify verified training examples are loaded
 *
 * USAGE (from the backend folder):
 *   node scripts/testModel.js --image <path-or-url> [--type land_title]
 *
 * FLAGS:
 *   --image  <path|url>   Path to a local image file OR a public image URL
 *   --type   <doctype>    Skip auto-classification; force a document type
 *   --no-few-shot         Disable few-shot injection for this test run
 *   --json                Print the full raw JSON output (not the pretty summary)
 *
 * EXAMPLES:
 *   node scripts/testModel.js --image ./land-title.png --json
 * ─────────────────────────────────────────────────────────────────────────────
 */

require('dotenv').config({ path: require('path').join(__dirname, '../.env') });

const fs       = require('fs');
const path     = require('path');
const https    = require('https');
const http     = require('http');
const mongoose = require('mongoose');

// ── Parse CLI args ────────────────────────────────────────────────────────────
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

const IMAGE_ARG     = args.image || null;
const FORCED_TYPE   = args.type  || null;
const NO_FEW_SHOT   = 'no-few-shot' in args;
const JSON_OUTPUT   = 'json' in args;
const PING_ONLY     = 'ping' in args;

if (!IMAGE_ARG && !PING_ONLY) {
  console.error('\nUsage: node scripts/testModel.js --image <path> [--type land_title]');
  console.error('       node scripts/testModel.js --ping   (test API key only, no image needed)\n');
  process.exit(1);
}

// ── Load services ─────────────────────────────────────────────────────────────
const { classifyDocument, runHTR } = require('../services/gemini.service');
const { GoogleGenerativeAI } = require('@google/generative-ai');

// ── Utility: fetch image from URL or read from disk ───────────────────────────
const MIME_BY_EXT = {
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.png': 'image/png',  '.tif': 'image/tiff',
  '.tiff': 'image/tiff','.webp': 'image/webp',
};

const loadImage = (source) => {
  return new Promise((resolve, reject) => {
    // Local file
    if (!source.startsWith('http://') && !source.startsWith('https://')) {
      const fullPath = path.resolve(source);
      if (!fs.existsSync(fullPath)) return reject(new Error(`File not found: ${fullPath}`));
      const buffer   = fs.readFileSync(fullPath);
      const ext      = path.extname(fullPath).toLowerCase();
      const mimeType = MIME_BY_EXT[ext] || 'image/jpeg';
      return resolve({ base64: buffer.toString('base64'), mimeType, source: 'local' });
    }

    // Remote URL
    const client = source.startsWith('https') ? https : http;
    const req = client.get(source, { timeout: 15000 }, (res) => {
      if (res.statusCode === 301 || res.statusCode === 302) {
        return loadImage(res.headers.location).then(resolve).catch(reject);
      }
      if (res.statusCode !== 200) return reject(new Error(`HTTP ${res.statusCode} fetching image`));
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const buffer   = Buffer.concat(chunks);
        const mimeType = (res.headers['content-type'] || 'image/jpeg').split(';')[0].trim();
        resolve({ base64: buffer.toString('base64'), mimeType, source: 'url' });
      });
      res.on('error', reject);
    });
    req.on('timeout', () => { req.destroy(); reject(new Error('Timeout fetching image')); });
    req.on('error', reject);
  });
};

// ── Pretty print helpers ──────────────────────────────────────────────────────
const COLOR = {
  reset: '\x1b[0m',  bold: '\x1b[1m',
  green: '\x1b[32m', yellow: '\x1b[33m',  red: '\x1b[31m',
  cyan:  '\x1b[36m', gray:  '\x1b[90m',   white: '\x1b[37m',
};

const c = (color, text) => `${COLOR[color]}${text}${COLOR.reset}`;

const confBar = (score) => {
  if (score === null || score === undefined) return c('gray', '  —');
  const pct   = Math.round(score * 100);
  const fill  = Math.round(score * 20);
  const bar   = '█'.repeat(fill) + '░'.repeat(20 - fill);
  const color = score >= 0.85 ? 'green' : score >= 0.55 ? 'yellow' : 'red';
  return `${c(color, bar)} ${c('bold', pct + '%')}`;
};

const section = (title) => {
  console.log('\n' + c('cyan', '─'.repeat(60)));
  console.log(c('bold', `  ${title}`));
  console.log(c('cyan', '─'.repeat(60)));
};

// ── PING MODE: test Gemini API key without an image ───────────────────────────
if (PING_ONLY) {
  (async () => {
    console.log(c('bold', '\n╔══════════════════════════════════════════════════════════╗'));
    console.log(c('bold',   '║          DDHTL-MS — Gemini API Connectivity Test         ║'));
    console.log(c('bold',   '╚══════════════════════════════════════════════════════════╝\n'));

    const key = (process.env.GEMINI_API_KEY || '').trim();
    if (!key) {
      console.error(c('red', '  ❌ GEMINI_API_KEY is not set in backend/.env'));
      process.exit(1);
    }
    console.log(c('gray', `  API key: ${key.slice(0, 8)}...${key.slice(-4)}`));
    console.log('  Sending test prompt to Gemini 2.5 Flash...\n');

    try {
      const genAI = new GoogleGenerativeAI(key);
      const model = genAI.getGenerativeModel({ model: 'gemini-2.5-flash' });
      const start = Date.now();
      const result = await model.generateContent(
        'Reply with exactly this JSON and nothing else: {"status":"ok","model":"gemini-2.5-flash"}'  
      );
      const text    = result.response.text().trim();
      const elapsed = Date.now() - start;

      let parsed;
      try {
        parsed = JSON.parse(text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, ''));
      } catch { parsed = null; }

      if (parsed?.status === 'ok') {
        console.log(c('green', '  ✅ Gemini API is working!'));
        console.log(`  Model:    ${c('bold', parsed.model)}`);
        console.log(`  Latency:  ${c('bold', elapsed + 'ms')}`);
        console.log(c('green', '\n  Your AI model is ready to use.'));
        console.log(c('gray',  '  Next: run  node scripts/testModel.js --image <path-to-document.jpg>\n'));
      } else {
        console.log(c('yellow', '  ⚠️  Gemini responded but output was unexpected:'));
        console.log('  ' + text.substring(0, 200));
      }
    } catch (err) {
      console.error(c('red', `  ❌ Gemini API error: ${err.message}`));
      if (err.message.includes('API_KEY') || err.message.includes('403')) {
        console.error(c('yellow', '  → Check GEMINI_API_KEY in backend/.env is correct.'));
        console.error(c('gray',   '  → Get a key at: https://aistudio.google.com/app/apikey'));
      } else if (err.message.includes('quota') || err.message.includes('429')) {
        console.error(c('yellow', '  → API quota exceeded. Check your Google AI Studio account.'));
      }
      process.exit(1);
    }
  })();
} else {

// ── Main ──────────────────────────────────────────────────────────────────────
(async () => {
  console.log(c('bold', '\n╔══════════════════════════════════════════════════════════╗'));
  console.log(c('bold',   '║          DDHTL-MS — AI Model Test Runner                 ║'));
  console.log(c('bold',   '╚══════════════════════════════════════════════════════════╝'));
  console.log(c('gray', `  Image: ${IMAGE_ARG}`));
  console.log(c('gray', `  Forced type: ${FORCED_TYPE || '(auto-detect)'}`));
  console.log(c('gray', `  Few-shot: ${NO_FEW_SHOT ? 'disabled' : 'enabled (if verified examples exist)'}`));

  // ── 1. Load image ────────────────────────────────────────────────────────────
  section('STEP 1 — Loading Image');
  let imageData;
  try {
    const start = Date.now();
    imageData = await loadImage(IMAGE_ARG);
    console.log(`  ✅ Loaded from ${imageData.source} in ${Date.now() - start}ms`);
    console.log(`  MIME type:   ${imageData.mimeType}`);
    console.log(`  Size:        ${Math.round(imageData.base64.length * 0.75 / 1024)} KB`);
  } catch (err) {
    console.error(c('red', `  ❌ Failed to load image: ${err.message}`));
    process.exit(1);
  }

  // ── 2. Connect to MongoDB (for few-shot lookup) ───────────────────────────────
  let fewShotExamples = [];
  if (!NO_FEW_SHOT && process.env.MONGODB_URI) {
    section('STEP 2 — Loading Few-Shot Training Examples');
    try {
      const connStart = Date.now();
      await mongoose.connect(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 8000 });
      console.log(`  ✅ MongoDB connected in ${Date.now() - connStart}ms`);

      const TrainingExample = require('../models/TrainingExample');
      const { fetchImageAsBase64 } = require('../utils/imageCache');

      const types = FORCED_TYPE ? [FORCED_TYPE] : ['land_title'];

      for (const t of types) {
        const examples = await TrainingExample.find({ documentType: t, verified: true })
          .sort({ qualityScore: -1 })
          .limit(2);

        for (const ex of examples) {
          try {
            const { base64, mimeType } = await fetchImageAsBase64(ex.imageUrl);
            fewShotExamples.push({ base64, mimeType, correctFields: ex.correctFields, documentType: t });
            console.log(`  ✅ Loaded ${t} example (quality: ${Math.round((ex.qualityScore || 0.8) * 100)}%)`);
          } catch (e) {
            console.warn(c('yellow', `  ⚠️  Could not load example ${ex._id}: ${e.message}`));
          }
        }
      }

      if (fewShotExamples.length === 0) {
        console.log(c('yellow', '  ⚠️  No verified training examples found in database.'));
        console.log(c('gray',   '      Add examples via AI Training Data page → verify them to enable few-shot learning.'));
      } else {
        console.log(`\n  📚 ${fewShotExamples.length} few-shot example(s) will be injected into the prompt.`);
      }
    } catch (err) {
      console.warn(c('yellow', `  ⚠️  Could not connect to MongoDB: ${err.message}`));
      console.warn(c('gray',   '      Proceeding without few-shot examples.'));
    }
  } else {
    section('STEP 2 — Few-Shot Examples');
    console.log(c('gray', '  Skipped (--no-few-shot flag set or MONGODB_URI not configured).'));
  }

  // ── 3. Document Classification ────────────────────────────────────────────────
  section('STEP 3 — Document Classification');
  let documentType = FORCED_TYPE;
  let classification = null;

  if (!documentType) {
    console.log('  Sending image to Gemini for classification...\n');
    const classStart = Date.now();
    try {
      // Use classifier few-shots (one per type)
      const classifierShots = fewShotExamples.slice(0, 2);
      classification = await classifyDocument(imageData.base64, imageData.mimeType, classifierShots);

      const elapsed = Date.now() - classStart;
      console.log(`  ⏱️  Classifier response: ${elapsed}ms\n`);

      if (JSON_OUTPUT) {
        console.log('  Raw classifier output:');
        console.log(JSON.stringify(classification, null, 4).split('\n').map((l) => '  ' + l).join('\n'));
      } else {
        const typeColor = classification.documentType === 'unknown' ? 'red' : 'green';
        console.log(`  Document Type:  ${c(typeColor, c('bold', classification.documentType))}`);
        console.log(`  Confidence:     ${confBar(classification.confidence)}`);
        console.log(`  Language:       ${classification.language || '—'}`);
        console.log(`  Condition:      ${classification.documentCondition || '—'}`);
        console.log(`  Reasoning:      ${c('gray', classification.reasoning || '—')}`);
      }

      documentType = classification.documentType;

      if (!['land_title'].includes(documentType)) {
        console.log(c('red', '\n  ❌ Document classified as "unknown". Cannot run HTR.'));
        console.log(c('gray', '     Try --type land_title to force a type.'));
        await mongoose.disconnect().catch(() => {});
        process.exit(0);
      }
    } catch (err) {
      console.error(c('red', `  ❌ Classification failed: ${err.message}`));
      await mongoose.disconnect().catch(() => {});
      process.exit(1);
    }
  } else {
    console.log(`  Using forced type: ${c('bold', documentType)}`);
  }

  // ── 4. HTR Extraction ────────────────────────────────────────────────────────
  section('STEP 4 — HTR Extraction with Confidence Scoring');
  console.log(`  Running Gemini HTR for "${documentType}"...\n`);

  const htrStart = Date.now();
  let htrResult;
  try {
    // Use type-matching few-shot examples
    const htrShots = NO_FEW_SHOT
      ? []
      : fewShotExamples.filter((e) => e.documentType === documentType);

    if (htrShots.length > 0) {
      console.log(c('gray', `  (injecting ${htrShots.length} few-shot example(s))`));
    }

    htrResult = await runHTR(imageData.base64, imageData.mimeType, documentType, htrShots);
    const elapsed = Date.now() - htrStart;
    console.log(c('gray', `  ⏱️  HTR response: ${elapsed}ms\n`));
  } catch (err) {
    console.error(c('red', `  ❌ HTR failed: ${err.message}`));
    await mongoose.disconnect().catch(() => {});
    process.exit(1);
  }

  if (JSON_OUTPUT) {
    console.log('  Raw HTR output:');
    console.log(JSON.stringify(htrResult, null, 4).split('\n').map((l) => '  ' + l).join('\n'));
  } else {
    // Pretty table of fields + confidence
    const { values, confidences, overallConfidence, filledFields, totalFields } = htrResult;
    const fields = Object.keys(values);

    console.log('  Field                    Value                                 Confidence');
    console.log('  ' + '─'.repeat(80));

    for (const field of fields) {
      const val   = values[field];
      const conf  = confidences[field];
      const label = field.replace(/([A-Z])/g, ' $1').trim().padEnd(24);
      const valStr = (val !== null && val !== undefined ? String(val) : c('gray', 'null')).substring(0, 38).padEnd(38);
      const confStr = confBar(conf);
      console.log(`  ${label} ${valStr} ${confStr}`);
    }

    console.log('  ' + '─'.repeat(80));

    const pct         = Math.round(overallConfidence * 100);
    const confColor   = pct >= 80 ? 'green' : pct >= 55 ? 'yellow' : 'red';
    const htrStatus   = pct >= 50 ? c('green', 'success') : c('yellow', 'needs_review');

    console.log(`\n  Overall Confidence: ${c(confColor, c('bold', pct + '%'))}`);
    console.log(`  Fields Extracted:   ${c('bold', filledFields + '/' + totalFields)}`);
    console.log(`  HTR Status:         ${htrStatus}`);
  }

  // ── 5. Summary ────────────────────────────────────────────────────────────────
  section('TEST SUMMARY');
  const allOk = htrResult && htrResult.filledFields > 0;
  console.log(`  Classifier:   ${classification ? c('green', '✅ Passed') : c('gray', '— Skipped (type forced)')}`);
  console.log(`  HTR:          ${allOk ? c('green', '✅ Passed') : c('red', '❌ No fields extracted')}`);
  console.log(`  Few-shot:     ${fewShotExamples.length > 0 ? c('green', `✅ ${fewShotExamples.length} example(s) injected`) : c('yellow', '⚠️  None (add verified examples for better accuracy)')}`);

  if (!allOk) {
    console.log(c('yellow', '\n  Tip: If the image is unreadable, try --type with the correct document type.'));
    console.log(c('yellow', '       If Gemini returns no fields, the image quality may be too low.\n'));
  } else {
    console.log(c('green', '\n  ✅ AI model is working correctly.\n'));
  }

  await mongoose.disconnect().catch(() => {});
})();

} // end else (not PING_ONLY)
