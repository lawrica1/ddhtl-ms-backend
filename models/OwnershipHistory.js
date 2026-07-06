const mongoose = require('mongoose');

const ownershipHistorySchema = new mongoose.Schema(
  {
    titleId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'LandTitleDeclaration',
      required: true,
      index: true,
    },
    // null for the initial creation entry
    previousOwnerName: {
      type: String,
      default: null,
      trim: true,
    },
    newOwnerName: {
      type: String,
      required: [true, 'New owner name is required'],
      trim: true,
    },
    transferDate: {
      type: Date,
      required: [true, 'Transfer date is required'],
    },
    transferType: {
      type: String,
      enum: ['initial', 'total_alienation', 'partial_alienation', 'sale', 'inheritance', 'donation', 'court_order'],
      required: [true, 'Transfer type is required'],
    },
    abstractNumber: {
      type: String,
      trim: true,
      default: null,
    },
    deedReference: {
      type: String,
      trim: true,
      default: null,
    },
    notarialActReference: {
      type: String,
      trim: true,
      default: null,
    },
    registrationOffice: {
      type: String,
      trim: true,
      default: null,
    },
    folioReference: {
      type: String,
      trim: true,
      default: null,
    },
    childTitleId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'LandTitleDeclaration',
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
  { timestamps: true }
);

// ── Compound index for chain-of-title queries ──────────────────────────────────
ownershipHistorySchema.index({ titleId: 1, transferDate: -1 });

// ── Full-text index for owner name search ─────────────────────────────────────
ownershipHistorySchema.index({ previousOwnerName: 'text', newOwnerName: 'text' });

module.exports = mongoose.model('OwnershipHistory', ownershipHistorySchema);
