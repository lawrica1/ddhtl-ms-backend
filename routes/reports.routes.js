const express = require('express');
const router = express.Router();
const { getReports } = require('../controllers/reports.controller');
const { authenticate } = require('../middleware/auth');
const { authorize } = require('../middleware/rbac');

// GET /api/reports — admin-only management report
router.get('/', authenticate, authorize('admin'), getReports);

module.exports = router;
