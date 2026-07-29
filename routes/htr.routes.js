const express = require('express');
const { body } = require('express-validator');
const router = express.Router();
const {
  upload,
  uploadAndProcess,
  uploadBatchAndProcess,
  classifyOnly,
  submitFeedback,
  getFeedbackStats,
} = require('../controllers/htr.controller');
const { authenticate } = require('../middleware/auth');
const { authorize } = require('../middleware/rbac');
const { htrLimiter } = require('../utils/rateLimiter');

// POST /api/htr/upload — full pipeline: classify + HTR + confidence scoring
router.post(
  '/upload',
  authenticate,
  authorize('admin', 'field_agent'),
  htrLimiter,
  upload.single('document'),
  uploadAndProcess
);

// POST /api/htr/upload-batch — process multiple land title pages as one record
router.post(
  '/upload-batch',
  authenticate,
  authorize('admin', 'field_agent'),
  htrLimiter,
  upload.array('documents', 20),
  uploadBatchAndProcess
);

// POST /api/htr/classify — lightweight: classify document type only (no full extraction)
router.post(
  '/classify',
  authenticate,
  authorize('admin', 'field_agent'),
  htrLimiter,
  upload.single('document'),
  classifyOnly
);

// POST /api/htr/feedback — record user corrections after validating HTR output
router.post(
  '/feedback',
  authenticate,
  authorize('admin', 'field_agent', 'verifier'),
  [
    body('documentType').isIn(['land_title']),
    body('fieldCorrections').isArray({ min: 1 }),
    body('overallConfidence').optional().isFloat({ min: 0, max: 1 }),
    body('reviewDurationMs').optional().isInt({ min: 0 }),
  ],
  submitFeedback
);

// GET /api/htr/feedback/stats — admin analytics: model accuracy over time
router.get(
  '/feedback/stats',
  authenticate,
  authorize('admin'),
  getFeedbackStats
);

module.exports = router;
