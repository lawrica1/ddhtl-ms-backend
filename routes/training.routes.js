const express = require('express');
const { body } = require('express-validator');
const router = express.Router();
const {
  upload,
  addExample,
  addExamplesBatch,
  listExamples,
  updateExample,
  deleteExample,
  getStats,
  exportJSONL,
  bulkImportJSON,
} = require('../controllers/training.controller');
const { authenticate } = require('../middleware/auth');
const { authorize } = require('../middleware/rbac');

// All routes require authentication
router.use(authenticate);

// ── Dataset management ────────────────────────────────────────────────────────
// POST /api/training/examples — upload a labeled training image
router.post(
  '/examples',
  authorize('admin', 'field_agent'),
  upload.single('image'),
  [
    body('documentType').isIn(['land_title']),
    body('correctFields').notEmpty(),
  ],
  addExample
);

// POST /api/training/examples/batch — archivist quick-upload: multiple raw images,
// no field labels yet (labeled later by an admin during verification)
router.post(
  '/examples/batch',
  authorize('admin', 'field_agent'),
  upload.array('images', 20),
  [
    body('documentType').isIn(['land_title']),
    body('language').optional().isIn(['french', 'english', 'bilingual', 'unknown']),
    body('documentCondition').optional().isIn(['good', 'fair', 'poor']),
  ],
  addExamplesBatch
);

// GET /api/training/examples — list examples (with filters)
router.get('/examples', authorize('admin', 'field_agent'), listExamples);

// PUT /api/training/examples/:id — verify, update fields, set quality score
router.put(
  '/examples/:id',
  authorize('admin'),
  [
    body('qualityScore').optional().isFloat({ min: 0, max: 1 }),
    body('verified').optional().isBoolean(),
    body('documentCondition').optional().isIn(['good', 'fair', 'poor']),
    body('language').optional().isIn(['french', 'english', 'bilingual', 'unknown']),
  ],
  updateExample
);

// DELETE /api/training/examples/:id — remove an example
router.delete('/examples/:id', authorize('admin'), deleteExample);

// ── Bulk import ────────────────────────────────────────────────────────────────
// POST /api/training/import/bulk — import up to 100 examples from a JSON array
// (images fetched from external URLs and re-uploaded to Cloudinary)
router.post(
  '/import/bulk',
  authorize('admin'),
  [
    body('examples').isArray({ min: 1, max: 100 }),
    body('autoVerify').optional().isBoolean(),
  ],
  bulkImportJSON
);

// ── Analytics & Export ────────────────────────────────────────────────────────
// GET /api/training/stats — dataset + model accuracy statistics
router.get('/stats', authorize('admin'), getStats);

// GET /api/training/export/jsonl — download JSONL for Vertex AI fine-tuning
// Query params: documentType, source (training|feedback|both), minAccuracy, format (vertexai|openai)
router.get('/export/jsonl', authorize('admin'), exportJSONL);

module.exports = router;

