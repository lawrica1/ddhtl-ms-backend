const mongoose = require('mongoose');

const submissionBookSchema = new mongoose.Schema(
  {
    // Auto-assigned sequence number per year (e.g., 001/2026)
    entryNumber: {
      type: String,
      required: true,
      unique: true,
      index: true,
    },
    // Linked land title (optional — may be submitted before record creation)
    titleId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'LandTitleDeclaration',
      default: null,
      index: true,
    },
    applicantName: {
      type: String,
      required: [true, 'Applicant name is required'],
      trim: true,
    },
    applicantNIN: {
      type: String,
      trim: true,
      default: null,
    },
    documentType: {
      type: String,
      enum: ['land_title_application', 'transfer_request', 'survey_request', 'opposition', 'other'],
      required: true,
    },
    description: {
      type: String,
      trim: true,
      default: null,
    },
    // Immutable submission timestamp — set by server only
    submittedAt: {
      type: Date,
      default: Date.now,
      immutable: true,
      index: true,
    },
    // Forwarding status tracking
    forwardingStatus: {
      type: String,
      enum: ['received', 'forwarded_to_surveyor', 'forwarded_to_registrar', 'forwarded_to_admin', 'completed', 'rejected'],
      default: 'received',
      index: true,
    },
    forwardedTo: {
      type: String,
      trim: true,
      default: null,
    },
    forwardedAt: {
      type: Date,
      default: null,
    },
    notes: {
      type: String,
      trim: true,
      default: null,
    },
    recordedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
  },
  {
    timestamps: { createdAt: true, updatedAt: true },
    versionKey: false,
  }
);

// Compound indexes
submissionBookSchema.index({ submittedAt: -1 });
submissionBookSchema.index({ forwardingStatus: 1, submittedAt: -1 });

// Prevent deletion of submission book entries (immutable register)
submissionBookSchema.pre(['deleteOne', 'deleteMany', 'findOneAndDelete'], function () {
  throw new Error('Submission book entries are immutable and cannot be deleted.');
});

module.exports = mongoose.model('SubmissionBook', submissionBookSchema);
