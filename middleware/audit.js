const AuditLog = require('../models/AuditLog');
const logger = require('../utils/logger');

/**
 * Extracts the real client IP, accounting for proxies.
 */
const getClientIp = (req) => {
  return (
    (req.headers['x-forwarded-for'] || '').split(',')[0].trim() ||
    req.socket?.remoteAddress ||
    'unknown'
  );
};

/**
 * Middleware factory to auto-log audit events after a successful response.
 *
 * @param {string} action  - One of: CREATE | UPDATE | DELETE | TRANSFER | EXPORT
 * @param {string} docType - land_title | user | system
 * @param {Function} [getDocId]  - Optional: (req, res) => string — extracts document ID from req
 * @param {Function} [getChanges] - Optional: (req) => Array — extracts change summary array
 */
const auditLog = (action, docType, getDocId, getChanges) => {
  return async (req, res, next) => {
    // Capture the original res.json to intercept response
    const originalJson = res.json.bind(res);
    res.json = function (body) {
      // Only log on successful responses (2xx)
      if (res.statusCode >= 200 && res.statusCode < 300 && req.user) {
        const documentId = getDocId ? String(getDocId(req, body)) : (body?._id || body?.data?._id || null);
        const changeSummary = getChanges ? getChanges(req) : [];

        AuditLog.create({
          userId: req.user._id,
          action,
          documentType: docType,
          documentId: documentId ? String(documentId) : null,
          changeSummary,
          ipAddress: getClientIp(req),
        }).catch((err) => logger.error(`Audit log write failed: ${err.message}`));
      }
      return originalJson(body);
    };
    next();
  };
};

/**
 * Direct audit log write (for use inside controllers when middleware isn't sufficient).
 */
const writeAuditLog = async ({ userId, action, documentType, documentId, changeSummary, description, ipAddress }) => {
  try {
    await AuditLog.create({
      userId,
      action,
      documentType: documentType || null,
      documentId: documentId ? String(documentId) : null,
      changeSummary: changeSummary || [],
      description: description || null,
      ipAddress: ipAddress || 'system',
    });
  } catch (err) {
    logger.error(`Direct audit log write failed: ${err.message}`);
  }
};

module.exports = { auditLog, writeAuditLog, getClientIp };
