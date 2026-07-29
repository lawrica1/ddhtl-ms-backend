const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

const userSchema = new mongoose.Schema(
  {
    username: {
      type: String,
      required: [true, 'Username is required'],
      unique: true,
      trim: true,
      lowercase: true,
      index: true,
    },
    passwordHash: {
      type: String,
      required: true,
    },
    email: {
      type: String,
      required: [true, 'Email is required'],
      unique: true,
      trim: true,
      lowercase: true,
    },
    role: {
      type: String,
      enum: ['admin', 'verifier', 'field_agent'],
      required: [true, 'Role is required'],
    },
    // Single-institution deployment: this system covers the Land Tenure
    // registry only (see dissertation scope, §1.8). Kept as a field rather
    // than removed outright since the API/UI still surface it.
    institution: {
      type: String,
      enum: ['land_tenure'],
      required: [true, 'Institution is required'],
      default: 'land_tenure',
    },
    preferredLanguage: {
      type: String,
      enum: ['en', 'fr'],
      default: 'en',
    },
    isActive: {
      type: Boolean,
      default: true,
      index: true,
    },
    failedLoginCount: {
      type: Number,
      default: 0,
    },
    lockUntil: {
      type: Date,
      default: null,
    },
    pushSubscription: {
      type: Object,
      default: null,
    },
    lastLogin: {
      type: Date,
      default: null,
    },
    fullName: {
      type: String,
      required: [true, 'Full name is required'],
      trim: true,
    },
    notificationPrefs: {
      loginAlerts: { type: Boolean, default: true },
      landTitleUpdates: { type: Boolean, default: true },
      systemAlerts: { type: Boolean, default: true },
    },
    resetTokenHash: {
      type: String,
      default: null,
    },
    resetTokenExpiry: {
      type: Date,
      default: null,
    },
  },
  { timestamps: true }
);

// ── Indexes ────────────────────────────────────────────────────────────────────
userSchema.index({ role: 1 });

// ── Instance methods ───────────────────────────────────────────────────────────
userSchema.methods.comparePassword = async function (plainPassword) {
  return bcrypt.compare(plainPassword, this.passwordHash);
};

userSchema.methods.isLocked = function () {
  return this.lockUntil && this.lockUntil > Date.now();
};

// ── Exclude sensitive fields from JSON output ──────────────────────────────────
userSchema.methods.toSafeObject = function () {
  const obj = this.toObject();
  delete obj.passwordHash;
  delete obj.failedLoginCount;
  delete obj.lockUntil;
  delete obj.pushSubscription;
  return obj;
};

module.exports = mongoose.model('User', userSchema);
