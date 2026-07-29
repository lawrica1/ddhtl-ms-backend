const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const { validationResult } = require('express-validator');
const User = require('../models/User');
const { writeAuditLog, getClientIp } = require('../middleware/audit');
const { roleLabel } = require('../utils/roleLabels');

const LOCK_THRESHOLD = 5;
const LOCK_DURATION_MS = 10 * 60 * 1000; // 10 minutes
const DEFAULT_JWT_EXPIRES_IN = '8h';

const createHttpError = (statusCode, message) => {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
};

const isDatabaseConnected = () => mongoose.connection.readyState === 1;

const databaseUnavailableMessage = 'Database connection is unavailable. Start MongoDB and restart the backend server.';

// ── POST /api/auth/login ───────────────────────────────────────────────────────
const login = async (req, res, next) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ message: 'Validation failed', errors: errors.array() });
    }

    const { username, password } = req.body;
    const ip = getClientIp(req);

    if (!isDatabaseConnected()) {
      return res.status(503).json({ message: databaseUnavailableMessage });
    }

    const user = await User.findOne({ username: username.toLowerCase().trim() });

    if (!user) {
      return res.status(401).json({ message: 'Invalid credentials.' });
    }

    // Separate 403 for inactive accounts so the frontend can show a helpful message
    if (!user.isActive) {
      return res.status(403).json({ message: 'Your account is pending activation. Please contact an administrator.' });
    }

    // ── Account lock check ─────────────────────────────────────────────────────
    if (user.isLocked()) {
      await writeAuditLog({ userId: user._id, action: 'FAILED_LOGIN', documentType: 'system', ipAddress: ip, description: `Login attempt on locked account "${user.username}"` });
      return res.status(423).json({ message: 'Account is temporarily locked. Please try again later or contact an administrator.' });
    }

    const isPasswordValid = await user.comparePassword(password);

    if (!isPasswordValid) {
      user.failedLoginCount += 1;
      if (user.failedLoginCount >= LOCK_THRESHOLD) {
        user.lockUntil = new Date(Date.now() + LOCK_DURATION_MS);
        user.failedLoginCount = 0;
      }
      await user.save();
      await writeAuditLog({ userId: user._id, action: 'FAILED_LOGIN', documentType: 'system', ipAddress: ip, description: `Failed login attempt for "${user.username}" (${user.failedLoginCount} consecutive failures)` });
      return res.status(401).json({ message: 'Invalid credentials.' });
    }

    // ── Successful login ───────────────────────────────────────────────────────
    user.failedLoginCount = 0;
    user.lockUntil = null;
    user.lastLogin = new Date();
    await user.save();

    const institution = 'land_tenure';

    if (!process.env.JWT_SECRET) {
      throw createHttpError(503, 'Authentication service is not configured. Missing JWT_SECRET.');
    }

    const token = jwt.sign(
      { userId: user._id, role: user.role, institution },
      process.env.JWT_SECRET,
      { expiresIn: process.env.JWT_EXPIRES_IN || DEFAULT_JWT_EXPIRES_IN }
    );

    await writeAuditLog({ userId: user._id, action: 'LOGIN', documentType: 'system', ipAddress: ip, description: `User "${user.username}" logged in successfully` });

    res.json({
      token,
      user: {
        _id: user._id,
        username: user.username,
        fullName: user.fullName,
        email: user.email,
        role: user.role,
        roleLabel: roleLabel(user.role),
        institution,
        preferredLanguage: user.preferredLanguage,
      },
    });
  } catch (err) {
    next(err);
  }
};

// ── POST /api/auth/logout ──────────────────────────────────────────────────────
const logout = async (req, res, next) => {
  try {
    // JWT is stateless; client discards the token. We log the event for audit.
    await writeAuditLog({
      userId: req.user._id,
      action: 'LOGOUT',
      documentType: 'system',
      ipAddress: getClientIp(req),
    });
    res.json({ message: 'Logged out successfully.' });
  } catch (err) {
    next(err);
  }
};

// ── PUT /api/auth/change-password ──────────────────────────────────────────────
const changePassword = async (req, res, next) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ message: 'Validation failed', errors: errors.array() });
    }

    const { currentPassword, newPassword } = req.body;
    const user = await User.findById(req.user._id);

    const isValid = await user.comparePassword(currentPassword);
    if (!isValid) {
      return res.status(401).json({ message: 'Current password is incorrect.' });
    }

    user.passwordHash = await bcrypt.hash(newPassword, 12);
    await user.save();

    await writeAuditLog({
      userId: user._id,
      action: 'UPDATE',
      documentType: 'user',
      documentId: String(user._id),
      changeSummary: [{ field: 'password', oldValue: '[hidden]', newValue: '[hidden]' }],
      ipAddress: getClientIp(req),
    });

    res.json({ message: 'Password changed successfully.' });
  } catch (err) {
    next(err);
  }
};

// ── POST /api/auth/register ────────────────────────────────────────────────────
// Public endpoint — creates a new account with isActive: false (pending admin approval)
const register = async (req, res, next) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ message: 'Validation failed', errors: errors.array() });
    }

    const { fullName, username, email, password, preferredLanguage } = req.body;

    const existing = await User.findOne({
      $or: [
        { username: username.toLowerCase().trim() },
        { email: email.toLowerCase().trim() },
      ],
    });
    if (existing) {
      return res.status(409).json({ message: 'Username or email already in use.' });
    }

    const passwordHash = await bcrypt.hash(password, 12);

    await User.create({
      fullName,
      username: username.toLowerCase().trim(),
      email: email.toLowerCase().trim(),
      passwordHash,
      role: 'verifier',
      institution: 'land_tenure',
      preferredLanguage: preferredLanguage || 'en',
      isActive: false,
    });

    res.status(201).json({
      message: 'Account created. Please wait for an administrator to activate your account before logging in.',
    });
  } catch (err) {
    next(err);
  }
};

// ── POST /api/auth/forgot-password ───────────────────────────────────────────
const forgotPassword = async (req, res, next) => {
  try {
    const { email } = req.body;
    if (!email) return res.status(400).json({ message: 'Email is required.' });

    const user = await User.findOne({ email: email.toLowerCase().trim() });

    // Always respond the same way to prevent email enumeration
    if (!user) {
      return res.json({ message: 'If that email is registered you will receive a reset link.' });
    }

    const token = crypto.randomBytes(32).toString('hex');
    // Store only the hash — the raw token is sent to the user's email and never persisted
    user.resetTokenHash = crypto.createHash('sha256').update(token).digest('hex');
    user.resetTokenExpiry = new Date(Date.now() + 60 * 60 * 1000); // 1 hour
    await user.save();

    // In production: send email with the reset link
    // e.g. `${process.env.CLIENT_URL}/reset-password?token=${token}`
    if (process.env.NODE_ENV === 'development') {
      console.log(`[DEV] Password reset token for ${user.email}: ${token}`);
      console.log(`[DEV] Reset URL: ${process.env.CLIENT_URL || 'http://localhost:5175'}/reset-password?token=${token}`);
    }

    res.json({ message: 'If that email is registered you will receive a reset link.' });
  } catch (err) {
    next(err);
  }
};

// ── POST /api/auth/reset-password ────────────────────────────────────────────
const resetPassword = async (req, res, next) => {
  try {
    const { token, newPassword } = req.body;
    if (!token || !newPassword) {
      return res.status(400).json({ message: 'Token and new password are required.' });
    }
    if (newPassword.length < 8 || !/(?=.*[A-Za-z])(?=.*\d)/.test(newPassword)) {
      return res.status(400).json({ message: 'Password must be at least 8 characters and contain letters and numbers.' });
    }

    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
    const user = await User.findOne({
      resetTokenHash: tokenHash,
      resetTokenExpiry: { $gt: new Date() },
    });

    if (!user) {
      return res.status(400).json({ message: 'Invalid or expired reset token.' });
    }

    user.passwordHash = await bcrypt.hash(newPassword, 12);
    user.resetTokenHash = null;
    user.resetTokenExpiry = null;
    user.failedLoginCount = 0;
    user.lockUntil = null;
    await user.save();

    await writeAuditLog({
      userId: user._id,
      action: 'UPDATE',
      documentType: 'user',
      documentId: String(user._id),
      changeSummary: [{ field: 'password', oldValue: '[hidden]', newValue: '[reset]' }],
      ipAddress: 'system',
    });

    res.json({ message: 'Password has been reset successfully.' });
  } catch (err) {
    next(err);
  }
};

// ── GET /api/auth/me ──────────────────────────────────────────────────────────
const getMe = async (req, res, next) => {
  try {
    const user = await User.findById(req.user._id);
    if (!user) return res.status(404).json({ message: 'User not found.' });
    res.json(user.toSafeObject());
  } catch (err) {
    next(err);
  }
};

// ── PUT /api/auth/me ──────────────────────────────────────────────────────────
const updateMe = async (req, res, next) => {
  try {
    const user = await User.findById(req.user._id);
    if (!user) return res.status(404).json({ message: 'User not found.' });

    const { fullName, email, preferredLanguage, notificationPrefs } = req.body;

    if (fullName && fullName.trim()) user.fullName = fullName.trim();

    if (email) {
      const conflict = await User.findOne({ email: email.toLowerCase(), _id: { $ne: user._id } });
      if (conflict) return res.status(409).json({ message: 'Email is already in use by another account.' });
      user.email = email.toLowerCase();
    }

    if (preferredLanguage && ['en', 'fr'].includes(preferredLanguage)) {
      user.preferredLanguage = preferredLanguage;
    }

    if (notificationPrefs && typeof notificationPrefs === 'object') {
      user.notificationPrefs = { ...user.notificationPrefs, ...notificationPrefs };
    }

    await user.save();

    await writeAuditLog({
      userId: user._id,
      action: 'UPDATE',
      documentType: 'user',
      documentId: String(user._id),
      changeSummary: [{ field: 'profile', oldValue: null, newValue: 'self-updated' }],
      ipAddress: getClientIp(req),
    });

    res.json(user.toSafeObject());
  } catch (err) {
    next(err);
  }
};

module.exports = { login, logout, changePassword, register, forgotPassword, resetPassword, getMe, updateMe };
