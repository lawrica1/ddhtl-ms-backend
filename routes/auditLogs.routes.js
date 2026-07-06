const express = require('express');
const router = express.Router();
const { getLogs, exportCSV } = require('../controllers/auditLogs.controller');
const { authenticate } = require('../middleware/auth');
const { authorize } = require('../middleware/rbac');

router.use(authenticate, authorize('admin'));

router.get('/', getLogs);
router.get('/export', exportCSV);

module.exports = router;
