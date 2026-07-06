const AuditLog = require('../models/AuditLog');
const { createObjectCsvStringifier } = require('csv-writer');
const { writeAuditLog, getClientIp } = require('../middleware/audit');
const logger = require('../utils/logger');

// ── GET /api/audit-logs ────────────────────────────────────────────────────────
const getLogs = async (req, res, next) => {
  try {
    const { userId, action, documentType, dateFrom, dateTo, page = 1, limit = 50 } = req.query;
    const safeLimit = Math.min(parseInt(limit) || 50, 200);
    const filter = {};

    if (userId) filter.userId = userId;
    if (action) filter.action = action;
    if (documentType) filter.documentType = documentType;

    if (dateFrom || dateTo) {
      filter.timestamp = {};
      if (dateFrom) filter.timestamp.$gte = new Date(dateFrom);
      if (dateTo) filter.timestamp.$lte = new Date(dateTo + 'T23:59:59.999Z');
    }

    const skip = (parseInt(page) - 1) * safeLimit;
    const [logs, total] = await Promise.all([
      AuditLog.find(filter)
        .sort({ timestamp: -1 })
        .skip(skip)
        .limit(safeLimit)
        .populate('userId', 'username fullName role'),
      AuditLog.countDocuments(filter),
    ]);

    res.json({ data: logs, total, page: parseInt(page), pages: Math.ceil(total / safeLimit) });
  } catch (err) {
    next(err);
  }
};

// ── GET /api/audit-logs/export ─────────────────────────────────────────────────
const exportCSV = async (req, res, next) => {
  try {
    const { userId, action, documentType, dateFrom, dateTo } = req.query;
    const filter = {};

    if (userId) filter.userId = userId;
    if (action) filter.action = action;
    if (documentType) filter.documentType = documentType;
    if (dateFrom || dateTo) {
      filter.timestamp = {};
      if (dateFrom) filter.timestamp.$gte = new Date(dateFrom);
      if (dateTo) filter.timestamp.$lte = new Date(dateTo + 'T23:59:59.999Z');
    }

    const logs = await AuditLog.find(filter)
      .sort({ timestamp: -1 })
      .populate('userId', 'username fullName role')
      .lean();

    const csvStringifier = createObjectCsvStringifier({
      header: [
        { id: 'timestamp', title: 'Timestamp' },
        { id: 'username', title: 'Username' },
        { id: 'fullName', title: 'Full Name' },
        { id: 'role', title: 'Role' },
        { id: 'action', title: 'Action' },
        { id: 'description', title: 'Description' },
        { id: 'documentType', title: 'Document Type' },
        { id: 'documentId', title: 'Document ID' },
        { id: 'changeSummary', title: 'Change Summary' },
        { id: 'ipAddress', title: 'IP Address' },
      ],
    });

    const records = logs.map((log) => ({
      timestamp: new Date(log.timestamp).toISOString(),
      username: log.userId?.username || log.userId || 'system',
      fullName: log.userId?.fullName || '—',
      role: log.userId?.role || '—',
      action: log.action,
      description: log.description || '—',
      documentType: log.documentType || '—',
      documentId: log.documentId || '—',
      changeSummary: log.changeSummary?.length
        ? log.changeSummary.map((c) => `${c.field}: ${c.oldValue} → ${c.newValue}`).join(' | ')
        : '—',
      ipAddress: log.ipAddress,
    }));

    const dateLabel = `${dateFrom || 'all'}_to_${dateTo || 'all'}`;
    const csv = csvStringifier.getHeaderString() + csvStringifier.stringifyRecords(records);

    // Log the export action
    await writeAuditLog({
      userId: req.user._id,
      action: 'EXPORT',
      documentType: 'system',
      ipAddress: getClientIp(req),
    });

    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', `attachment; filename="audit_log_${dateLabel}.csv"`);
    res.send(csv);
  } catch (err) {
    next(err);
  }
};

module.exports = { getLogs, exportCSV };
