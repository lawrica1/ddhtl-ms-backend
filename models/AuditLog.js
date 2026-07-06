const mongoose = require('mongoose');

const auditLogSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    action: {
      type: String,
      enum: [
        'CREATE', 'UPDATE', 'DELETE',
        'LOGIN', 'LOGOUT', 'FAILED_LOGIN',
        'TRANSFER', 'EXPORT', 'VIEW', 'SEARCH',
        'UPLOAD', 'VALIDATE', 'FEEDBACK',
        'SURVEY_COMPLAINT', 'CERTIFICATE_OF_OWNERSHIP_ISSUED',
      ],
      required: true,
    },
    documentType: {
      type: String,
      enum: ['land_title', 'user', 'survey_task', 'htr_document', 'system'],
      default: null,
    },
    description: {
      type: String,
      default: null,
    },
    documentId: {
      type: String,
      default: null,
    },
    // Array of { field, oldValue, newValue } for UPDATE actions
    changeSummary: {
      type: [
        {
          field: String,
          oldValue: mongoose.Schema.Types.Mixed,
          newValue: mongoose.Schema.Types.Mixed,
        },
      ],
      default: [],
    },
    ipAddress: {
      type: String,
      required: true,
    },
    timestamp: {
      type: Date,
      default: Date.now,
      immutable: true,
      index: true,
    },
  },
  {
    // No timestamps plugin — we manage timestamp manually as immutable
    versionKey: false,
  }
);

// ── Compound index for efficient admin queries ─────────────────────────────────
auditLogSchema.index({ userId: 1, timestamp: -1 });
auditLogSchema.index({ documentType: 1, timestamp: -1 });

// ── Prevent any updates to audit log entries ───────────────────────────────────
auditLogSchema.pre(['updateOne', 'findOneAndUpdate', 'updateMany'], function () {
  throw new Error('AuditLog entries are immutable and cannot be modified.');
});

module.exports = mongoose.model('AuditLog', auditLogSchema);
