const express = require('express');
const { body, query } = require('express-validator');
const router = express.Router();
const ctrl = require('../controllers/workflowTasks.controller');
const { generateSurveyApplicationPDF } = ctrl;
const { authenticate } = require('../middleware/auth');
const { authorize, authorizeInstitution } = require('../middleware/rbac');

router.use(authenticate);
router.use(authorizeInstitution('land_tenure'));

router.get('/', authorize('admin', 'clerk', 'archivist'), ctrl.listTasks);
router.get('/:id/application-pdf', authorize('admin', 'clerk', 'archivist'), generateSurveyApplicationPDF);
router.get('/:id', authorize('admin', 'clerk', 'archivist'), ctrl.getTask);

router.post(
  '/',
  authorize('admin', 'clerk'),
  ctrl.upload.single('layoutPlan'),
  [
    body('titleId').notEmpty().withMessage('titleId is required'),
    body('taskType').isIn(['partitioning', 'total_transfer', 'reestablishment', 'site_plan', 'block_plan', 'demarcation']),
    body('areaToPartition').optional({ nullable: true }).isFloat({ min: 0 }),
  ],
  ctrl.createTask
);

router.put(
  '/:id',
  authorize('admin', 'clerk'),
  ctrl.upload.single('layoutPlan'),
  [
    body('status').optional().isIn(['pending', 'in_progress', 'completed', 'cancelled']),
  ],
  ctrl.updateTask
);

router.delete('/:id', authorize('admin'), ctrl.deleteTask);

module.exports = router;
