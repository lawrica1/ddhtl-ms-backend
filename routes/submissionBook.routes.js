const express = require('express');
const { body } = require('express-validator');
const router = express.Router();
const { listEntries, createEntry, forwardEntry } = require('../controllers/submissionBook.controller');
const { authenticate } = require('../middleware/auth');
const { authorize } = require('../middleware/rbac');

router.use(authenticate);

// Archivist, Clerk, Admin can view and create entries
router.get('/', authorize('admin', 'verifier', 'field_agent'), listEntries);

router.post(
  '/',
  authorize('admin', 'verifier', 'field_agent'),
  [
    body('applicantName').notEmpty().trim().withMessage('Applicant name is required'),
    body('documentType').isIn(['land_title_application', 'transfer_request', 'survey_request', 'opposition', 'other']),
    body('description').optional().trim(),
    body('applicantNIN').optional().trim(),
    body('titleId').optional().isMongoId(),
  ],
  createEntry
);

// Only admin/clerk can forward
router.put(
  '/:id/forward',
  authorize('admin', 'verifier'),
  [
    body('forwardingStatus').isIn(['received', 'forwarded_to_surveyor', 'forwarded_to_registrar', 'forwarded_to_admin', 'completed', 'rejected']),
    body('forwardedTo').optional().trim(),
    body('notes').optional().trim(),
  ],
  forwardEntry
);

module.exports = router;
