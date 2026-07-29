const express = require('express');
const { body } = require('express-validator');
const router = express.Router();
const ctrl = require('../controllers/landTitles.controller');
const { generateSurveyReport } = require('../controllers/survey.controller');
const { applyFreeze, liftFreeze } = require('../controllers/courtFreeze.controller');
const { authenticate } = require('../middleware/auth');
const { authorize, authorizeInstitution } = require('../middleware/rbac');

router.use(authenticate);
router.use(authorizeInstitution('land_tenure'));

router.get('/', ctrl.search);
router.get('/export/csv', authorize('admin', 'verifier'), ctrl.exportCSV);
router.get('/:id', ctrl.getOne);
router.get('/:id/history', ctrl.getHistory);
router.get('/:id/pdf', ctrl.getPDF);
router.get('/:id/application-pdf', authorize('admin', 'verifier', 'field_agent'), ctrl.generateApplicationPDF);
router.post('/:id/survey-report', authorize('admin', 'verifier'), generateSurveyReport);

router.post(
  '/',
  authorize('admin', 'verifier'),
  [
    body('titleNumber').notEmpty().trim(),
    body('parcelNumber').optional({ nullable: true, checkFalsy: true }).trim(),
    body('folioNumber').optional({ nullable: true, checkFalsy: true }).trim(),
    body('division').optional({ nullable: true, checkFalsy: true }).trim(),
    body('landType').optional().isIn(['state', 'national', 'communal']),
    body('ownerName').notEmpty().trim(),
    body('ownerNIN').notEmpty().trim(),
    body('ownerBirthDate').optional({ nullable: true, checkFalsy: true }).isISO8601(),
    body('surfaceArea').isFloat({ min: 0 }),
    body('locationDescription').notEmpty().trim(),
    body('arrondissement').notEmpty().trim(),
    body('region').notEmpty().trim(),
    body('landUseClassification').isIn(['residential', 'commercial', 'agricultural', 'mixed']),
    body('registrationDate').isISO8601(),
    body('dateEstablished').optional({ nullable: true, checkFalsy: true }).isISO8601(),
    body('dateDelivered').optional({ nullable: true, checkFalsy: true }).isISO8601(),
    body('acquisitionMode').optional().isIn(['direct_application', 'total_alienation', 'partial_alienation']),
  ],
  ctrl.create
);

router.put(
  '/:id',
  authorize('admin', 'verifier'),
  [
    body('titleNumber').optional().trim(),
    body('parcelNumber').optional().trim(),
    body('ownerName').optional().trim(),
    body('surfaceArea').optional().isFloat({ min: 0 }),
    body('locationDescription').optional().trim(),
    body('arrondissement').optional().trim(),
    body('region').optional().trim(),
    body('landUseClassification').optional().isIn(['residential', 'commercial', 'agricultural', 'mixed']),
    body('registrationDate').optional().isISO8601(),
  ],
  ctrl.update
);

router.post(
  '/:id/transfer',
  authorize('admin', 'verifier'),
  [
    body('newOwnerName').notEmpty().trim(),
    body('transferDate').isISO8601(),
    body('transferType').isIn(['total_alienation', 'partial_alienation', 'sale', 'inheritance', 'donation', 'court_order']),
  ],
  ctrl.recordTransfer
);

router.delete(
  '/:id',
  authorize('admin'),
  [body('confirmTitle').notEmpty()],
  ctrl.remove
);

// Reject HTR record — verifier/admin only
router.post(
  '/:id/reject',
  authorize('admin', 'verifier'),
  [body('reason').notEmpty().trim().withMessage('Rejection reason is required')],
  ctrl.reject
);

// Court Freeze (Sursis) — admin only
router.post(
  '/:id/freeze',
  authorize('admin'),
  [body('courtOrderReference').notEmpty().trim().withMessage('Court order reference is required')],
  applyFreeze
);
router.post(
  '/:id/unfreeze',
  authorize('admin'),
  [body('courtOrderReference').notEmpty().trim().withMessage('Court order reference is required')],
  liftFreeze
);

module.exports = router;
