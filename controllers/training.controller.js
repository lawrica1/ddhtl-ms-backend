const multer = require('multer');
const TrainingExample = require('../models/TrainingExample');
const HTRFeedback = require('../models/HTRFeedback');
const { uploadBuffer } = require('../services/cloudinary.service');
const { fetchImageAsBase64 } = require('../utils/imageCache');
const logger = require('../utils/logger');

// Multer for training image uploads (same constraints as HTR)
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const allowed = ['image/jpeg', 'image/png', 'image/tiff', 'image/webp'];
    allowed.includes(file.mimetype) ? cb(null, true) : cb(new Error('Unsupported file type.'));
  },
});

// ── POST /api/training/examples ────────────────────────────────────────────────
// Upload a labeled training example (image + correct field values).
const addExample = async (req, res, next) => {
  try {
    if (!req.file) return res.status(400).json({ message: 'No image uploaded.' });

    const {
      documentType,
      correctFields,
      language,
      documentCondition,
      qualityScore,
      notes,
      useForClassifier,
    } = req.body;

    if (!['land_title'].includes(documentType)) {
      return res.status(400).json({ message: 'documentType must be land_title.' });
    }

    let parsedFields;
    try {
      parsedFields = typeof correctFields === 'string' ? JSON.parse(correctFields) : correctFields;
      validateCorrectFields(parsedFields);
    } catch (e) {
      return res.status(400).json({ message: `correctFields invalid: ${e.message}` });
    }

    // Upload to Cloudinary under training-data folder
    const imageUrl = await uploadBuffer(
      req.file.buffer,
      `training-data/${documentType}`,
      'image'
    );

    const example = await TrainingExample.create({
      documentType,
      imageUrl,
      mimeType: req.file.mimetype,
      correctFields: parsedFields,
      language: language || 'unknown',
      documentCondition: documentCondition || 'good',
      qualityScore: qualityScore != null ? parseFloat(qualityScore) : 0.8,
      notes: notes || '',
      useForClassifier: useForClassifier !== 'false',
      verified: false, // requires explicit verification by admin
      addedBy: req.user._id,
    });

    res.status(201).json({ message: 'Training example added (pending verification).', example });
  } catch (err) {
    next(err);
  }
};

// ── POST /api/training/examples/batch ──────────────────────────────────────────
// Archivist quick-upload: raw scanned images with no field labels yet.
// correctFields stays {} until an admin labels/verifies the example later.
const addExamplesBatch = async (req, res, next) => {
  try {
    if (!req.files || req.files.length === 0) {
      return res.status(400).json({ message: 'No images uploaded.' });
    }

    const { documentType, language, documentCondition } = req.body;

    if (!['land_title'].includes(documentType)) {
      return res.status(400).json({ message: 'documentType must be land_title.' });
    }

    const created = [];
    const errors = [];

    for (let i = 0; i < req.files.length; i++) {
      const file = req.files[i];
      try {
        const imageUrl = await uploadBuffer(file.buffer, `training-data/${documentType}`, 'image');
        const example = await TrainingExample.create({
          documentType,
          imageUrl,
          mimeType: file.mimetype,
          correctFields: {},
          language: language || 'unknown',
          documentCondition: documentCondition || 'good',
          verified: false,
          addedBy: req.user._id,
        });
        created.push(example);
      } catch (err) {
        errors.push({ index: i, error: err.message });
      }
    }

    res.status(201).json({
      message: `${created.length} image(s) uploaded (pending verification).`,
      created: created.length,
      failed: errors.length,
      errors,
    });
  } catch (err) {
    next(err);
  }
};

// ── GET /api/training/examples ─────────────────────────────────────────────────
const listExamples = async (req, res, next) => {
  try {
    const { documentType, verified, page = 1, limit = 20 } = req.query;
    const safeLimit = Math.min(parseInt(limit) || 20, 100);
    const filter = {};
    if (documentType) filter.documentType = documentType;
    if (verified !== undefined) filter.verified = verified === 'true';

    const [examples, total] = await Promise.all([
      TrainingExample.find(filter)
        .populate('addedBy', 'fullName username')
        .sort({ qualityScore: -1, createdAt: -1 })
        .skip((parseInt(page) - 1) * safeLimit)
        .limit(safeLimit),
      TrainingExample.countDocuments(filter),
    ]);

    res.json({ examples, total, page: parseInt(page), pages: Math.ceil(total / safeLimit) });
  } catch (err) {
    next(err);
  }
};

// ── PUT /api/training/examples/:id ─────────────────────────────────────────────
// Update correctFields, verify, or change quality score
const updateExample = async (req, res, next) => {
  try {
    const { correctFields, verified, qualityScore, notes, documentCondition, language, useForClassifier } = req.body;

    const update = {};
    if (correctFields !== undefined) {
      const parsed = typeof correctFields === 'string' ? JSON.parse(correctFields) : correctFields;
      try {
        validateCorrectFields(parsed);
      } catch (e) {
        return res.status(400).json({ message: `correctFields invalid: ${e.message}` });
      }
      update.correctFields = parsed;
    }
    if (verified !== undefined) {
      update.verified = Boolean(verified);
      // Clear TTL when verifying so the example is pinned permanently
      if (update.verified) update.expiresAt = null;
    }
    if (qualityScore !== undefined) update.qualityScore = parseFloat(qualityScore);
    if (notes !== undefined) update.notes = notes;
    if (documentCondition !== undefined) update.documentCondition = documentCondition;
    if (language !== undefined) update.language = language;
    if (useForClassifier !== undefined) update.useForClassifier = Boolean(useForClassifier);

    const example = await TrainingExample.findByIdAndUpdate(req.params.id, update, { new: true });
    if (!example) return res.status(404).json({ message: 'Training example not found.' });

    res.json(example);
  } catch (err) {
    next(err);
  }
};

// ── DELETE /api/training/examples/:id ──────────────────────────────────────────
const deleteExample = async (req, res, next) => {
  try {
    const example = await TrainingExample.findByIdAndDelete(req.params.id);
    if (!example) return res.status(404).json({ message: 'Training example not found.' });
    res.json({ message: 'Deleted.' });
  } catch (err) {
    next(err);
  }
};

// ── GET /api/training/stats ────────────────────────────────────────────────────
const getStats = async (req, res, next) => {
  try {
    const [byType, feedbackStats] = await Promise.all([
      TrainingExample.aggregate([
        {
          $group: {
            _id: { documentType: '$documentType', verified: '$verified' },
            count: { $sum: 1 },
            avgQuality: { $avg: '$qualityScore' },
            totalUsage: { $sum: '$usageCount' },
          },
        },
        { $sort: { '_id.documentType': 1 } },
      ]),
      HTRFeedback.aggregate([
        {
          $group: {
            _id: '$documentType',
            totalFeedback: { $sum: 1 },
            avgAccuracy: { $avg: '$accuracyRate' },
            avgConfidence: { $avg: '$overallConfidence' },
          },
        },
      ]),
    ]);

    res.json({ trainingExamples: byType, htrFeedback: feedbackStats });
  } catch (err) {
    next(err);
  }
};

// ── GET /api/training/export/jsonl ─────────────────────────────────────────────
// Export verified training examples as JSONL for Vertex AI Gemini fine-tuning.
// Format: each line = { "contents": [{ "role": "user", "parts": [...] }, { "role": "model", "parts": [...] }] }
//
// Also supports "feedback" source: export from HTRFeedback where accuracy >= threshold.
const exportJSONL = async (req, res, next) => {
  try {
    const {
      documentType,
      source = 'training', // 'training' | 'feedback' | 'both'
      minAccuracy = 0.9,   // for feedback source: only export high-accuracy examples
      format = 'vertexai', // 'vertexai' | 'openai'
    } = req.query;

    const filter = { verified: true };
    if (documentType) filter.documentType = documentType;

    const examples = await TrainingExample.find(filter).sort({ qualityScore: -1 });

    res.setHeader('Content-Type', 'application/jsonl');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="ddhtlms-training-${documentType || 'all'}-${Date.now()}.jsonl"`
    );

    let lineCount = 0;

    // ── Training examples (labeled images from dataset) ──────────────────────
    if (source === 'training' || source === 'both') {
      for (const ex of examples) {
        let imageData;
        try {
          imageData = await fetchImageAsBase64(ex.imageUrl);
        } catch (err) {
          logger.warn(`Skipping training example ${ex._id}: ${err.message}`);
          continue;
        }

        const promptText = buildHTRPrompt(ex.documentType);
        const expectedOutput = JSON.stringify(
          buildExpectedOutput(ex.documentType, ex.correctFields),
          null,
          2
        );

        let line;
        if (format === 'vertexai') {
          line = {
            contents: [
              {
                role: 'user',
                parts: [
                  { text: promptText },
                  { inlineData: { mimeType: imageData.mimeType, data: imageData.base64 } },
                ],
              },
              {
                role: 'model',
                parts: [{ text: expectedOutput }],
              },
            ],
          };
        } else {
          // OpenAI-compatible (for tools like LLaMA-factory, etc.)
          line = {
            messages: [
              {
                role: 'user',
                content: [
                  { type: 'text', text: promptText },
                  { type: 'image_url', image_url: { url: ex.imageUrl } },
                ],
              },
              { role: 'assistant', content: expectedOutput },
            ],
          };
        }

        res.write(JSON.stringify(line) + '\n');
        lineCount++;

        // Increment usage count async (non-blocking)
        TrainingExample.findByIdAndUpdate(ex._id, { $inc: { usageCount: 1 } }).exec().catch(() => {});
      }
    }

    // ── Feedback-sourced examples (high-accuracy user corrections) ────────────
    if (source === 'feedback' || source === 'both') {
      const fbFilter = { accuracyRate: { $gte: parseFloat(minAccuracy) } };
      if (documentType) fbFilter.documentType = documentType;

      const feedbackDocs = await HTRFeedback.find(fbFilter)
        .sort({ accuracyRate: -1, createdAt: -1 })
        .limit(200);

      for (const fb of feedbackDocs) {
        if (!fb.imageUrl) continue;

        let imageData;
        try {
          imageData = await fetchImageAsBase64(fb.imageUrl);
        } catch {
          continue;
        }

        // Reconstruct correct fields from feedback (use user's final values)
        const correctFields = {};
        for (const fc of fb.fieldCorrections) {
          correctFields[fc.field] = fc.userValue;
        }

        const promptText = buildHTRPrompt(fb.documentType);
        const expectedOutput = JSON.stringify(
          buildExpectedOutput(fb.documentType, correctFields),
          null,
          2
        );

        const line =
          format === 'vertexai'
            ? {
                contents: [
                  {
                    role: 'user',
                    parts: [
                      { text: promptText },
                      { inlineData: { mimeType: imageData.mimeType, data: imageData.base64 } },
                    ],
                  },
                  { role: 'model', parts: [{ text: expectedOutput }] },
                ],
              }
            : {
                messages: [
                  {
                    role: 'user',
                    content: [
                      { type: 'text', text: promptText },
                      { type: 'image_url', image_url: { url: fb.imageUrl } },
                    ],
                  },
                  { role: 'assistant', content: expectedOutput },
                ],
              };

        res.write(JSON.stringify(line) + '\n');
        lineCount++;
      }
    }

    res.end();
    logger.info(`JSONL export complete`, { lineCount });
  } catch (err) {
    next(err);
  }
};

// ── Helper: build the HTR prompt string used in fine-tuning ───────────────────
const buildHTRPrompt = (_documentType) => {
  return `You are an expert at reading handwritten Cameroonian land title declarations (Titres Fonciers).
Extract all visible text from this land certificate using the five-page skeleton: pink cover, bordereau analytique, premier feuillet/property description, allocation site plan, and pink back page.
Return a JSON object with EXACTLY these fields. For each field, provide a confidence score (0-1):
{ "titleNumber": {"value":..,"confidence":..}, "registryCity": {"value":..,"confidence":..}, "landRegister": {"value":..,"confidence":..}, "volumeNumber": {"value":..,"confidence":..}, "folioNumber": {"value":..,"confidence":..}, "copyNumber": {"value":..,"confidence":..}, "depositDate": {"value":..,"confidence":..}, "applicationDate": {"value":..,"confidence":..}, "referenceFileNumber": {"value":..,"confidence":..}, "visaDate": {"value":..,"confidence":..}, "parcelNumber": {"value":..,"confidence":..}, "plotNumber": {"value":..,"confidence":..}, "division": {"value":..,"confidence":..}, "arrondissement": {"value":..,"confidence":..}, "region": {"value":..,"confidence":..}, "place": {"value":..,"confidence":..}, "landType": {"value":..,"confidence":..}, "ownerName": {"value":..,"confidence":..}, "ownerNIN": {"value":..,"confidence":..}, "ownerBirthDate": {"value":..,"confidence":..}, "birthPlace": {"value":..,"confidence":..}, "ownerProfession": {"value":..,"confidence":..}, "ownerAddress": {"value":..,"confidence":..}, "ownerCivilStatus": {"value":..,"confidence":..}, "surfaceArea": {"value":..,"confidence":..}, "estimatedValue": {"value":..,"confidence":..}, "locationDescription": {"value":..,"confidence":..}, "natureOfProperty": {"value":..,"confidence":..}, "northBoundary": {"value":..,"confidence":..}, "southBoundary": {"value":..,"confidence":..}, "eastBoundary": {"value":..,"confidence":..}, "westBoundary": {"value":..,"confidence":..}, "northLength": {"value":..,"confidence":..}, "southLength": {"value":..,"confidence":..}, "eastLength": {"value":..,"confidence":..}, "westLength": {"value":..,"confidence":..}, "landUseClassification": {"value":..,"confidence":..}, "registrationDate": {"value":..,"confidence":..}, "dateEstablished": {"value":..,"confidence":..}, "dateDelivered": {"value":..,"confidence":..}, "occupiedSince": {"value":..,"confidence":..}, "legalBasis": {"value":..,"confidence":..}, "ministerialDecreeReference": {"value":..,"confidence":..}, "technicalFileReference": {"value":..,"confidence":..}, "stampDutyReference": {"value":..,"confidence":..}, "surveyPlanNumber": {"value":..,"confidence":..}, "surveyorName": {"value":..,"confidence":..}, "surveyDate": {"value":..,"confidence":..}, "abstractText": {"value":..,"confidence":..}, "regionalBulletin": {"value":..,"confidence":..}, "signedAt": {"value":..,"confidence":..}, "registrarTitle": {"value":..,"confidence":..}, "sectionNumber": {"value":..,"confidence":..}, "scale": {"value":..,"confidence":..}, "administrator": {"value":..,"confidence":..}, "abstractNumber": {"value":..,"confidence":..}, "deedReference": {"value":..,"confidence":..}, "gpsLat": {"value":..,"confidence":..}, "gpsLng": {"value":..,"confidence":..} }
Return ONLY valid JSON.`;
};

// ── Helper: validate that correctFields is a non-empty plain object ───────────
const validateCorrectFields = (correctFields) => {
  if (!correctFields || typeof correctFields !== 'object' || Array.isArray(correctFields)) {
    throw new Error('correctFields must be a non-empty plain object');
  }
  if (Object.keys(correctFields).length === 0) {
    throw new Error('correctFields must contain at least one field');
  }
};

// ── Helper: wrap correctFields in { value, confidence: 1.0 } format ───────────
const buildExpectedOutput = (_documentType, correctFields) => {
  const LAND_KEYS = [
    'titleNumber','registryCity','landRegister','volumeNumber','folioNumber',
    'copyNumber','depositDate','applicationDate','referenceFileNumber','visaDate',
    'parcelNumber','plotNumber','division','arrondissement','region','place','landType',
    'ownerName','ownerNIN','ownerBirthDate','birthPlace','ownerProfession','ownerAddress',
    'ownerCivilStatus','surfaceArea','estimatedValue','locationDescription','natureOfProperty',
    'northBoundary','southBoundary','eastBoundary','westBoundary','northLength','southLength',
    'eastLength','westLength','landUseClassification','registrationDate','dateEstablished',
    'dateDelivered','occupiedSince','legalBasis','ministerialDecreeReference',
    'technicalFileReference','stampDutyReference','surveyPlanNumber','surveyorName',
    'surveyDate','abstractText','regionalBulletin','signedAt','registrarTitle','sectionNumber','scale',
    'administrator','abstractNumber','deedReference','gpsLat','gpsLng',
  ];
  const keys = LAND_KEYS;
  const out = {};
  for (const k of keys) {
    const val = correctFields[k] ?? null;
    out[k] = { value: val, confidence: val !== null ? 1.0 : 0.0 };
  }
  return out;
};

// ── POST /api/training/import/bulk ────────────────────────────────────────────
// Accepts a JSON array of labeled examples (image URLs already hosted somewhere)
// for bulk import from Kaggle datasets that are accessible via URL.
// Body: { examples: [ { documentType, imageUrl, correctFields, language?,
//                       documentCondition?, qualityScore?, notes? } ], autoVerify? }
// Max 100 examples per request.
const bulkImportJSON = async (req, res, next) => {
  try {
    const { examples: rows, autoVerify = false } = req.body;

    if (!Array.isArray(rows) || rows.length === 0) {
      return res.status(400).json({ message: 'Provide a non-empty "examples" array.' });
    }
    if (rows.length > 100) {
      return res.status(400).json({ message: 'Maximum 100 examples per request. Use the CLI script for larger batches.' });
    }

    const results = { imported: 0, failed: 0, errors: [] };

    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      try {
        const { documentType, imageUrl, correctFields, language, documentCondition, qualityScore, notes } = row;

        if (!['land_title'].includes(documentType)) {
          throw new Error(`documentType must be land_title`);
        }
        if (!imageUrl || typeof imageUrl !== 'string') {
          throw new Error('imageUrl is required');
        }
        if (!correctFields || typeof correctFields !== 'object') {
          throw new Error('correctFields is required and must be an object');
        }

        // Fetch image from external URL and re-upload to Cloudinary
        // (ensures all training images live under our own Cloudinary account)
        const { base64, mimeType } = await fetchImageAsBase64(imageUrl);
        const buffer = Buffer.from(base64, 'base64');
        const folder = 'land-titles';
        const hostedUrl = await uploadBuffer(buffer, `training-data/${folder}`, 'image');

        await TrainingExample.create({
          documentType,
          imageUrl: hostedUrl,
          mimeType,
          correctFields,
          language:          ['french','english','bilingual','unknown'].includes(language) ? language : 'unknown',
          documentCondition: ['good','fair','poor'].includes(documentCondition) ? documentCondition : 'good',
          qualityScore:      qualityScore != null ? Math.min(1, Math.max(0, parseFloat(qualityScore))) : 0.8,
          notes:             notes || '',
          verified:          Boolean(autoVerify),
          useForClassifier:  true,
          addedBy:           req.user._id,
        });

        results.imported++;
      } catch (err) {
        results.failed++;
        results.errors.push({ index: i, error: err.message });
      }
    }

    res.status(201).json({
      message: `Bulk import complete: ${results.imported} imported, ${results.failed} failed.`,
      ...results,
    });
  } catch (err) {
    next(err);
  }
};

module.exports = { upload, addExample, addExamplesBatch, listExamples, updateExample, deleteExample, getStats, exportJSONL, bulkImportJSON };
