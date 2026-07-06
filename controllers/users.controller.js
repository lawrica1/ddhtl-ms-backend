const bcrypt = require('bcryptjs');
const { validationResult } = require('express-validator');
const User = require('../models/User');
const LandTitle = require('../models/LandTitleDeclaration');
const HTRFeedback = require('../models/HTRFeedback');
const TrainingExample = require('../models/TrainingExample');
const { writeAuditLog, getClientIp } = require('../middleware/audit');

const normalizeInstitution = (role, institution) => {
  if (role === 'admin') return 'both';
  return institution === 'both' ? 'civil_status' : (institution || 'civil_status');
};

// ── GET /api/users ─────────────────────────────────────────────────────────────
const listUsers = async (req, res, next) => {
  try {
    const users = await User.find({}, '-passwordHash -failedLoginCount -lockUntil -pushSubscription').sort({ createdAt: -1 });
    res.json(users);
  } catch (err) {
    next(err);
  }
};

// ── POST /api/users ────────────────────────────────────────────────────────────
const createUser = async (req, res, next) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ message: 'Validation failed', errors: errors.array() });
    }

    const { fullName, email, username, password, role, institution } = req.body;

    const exists = await User.findOne({ $or: [{ username: username.toLowerCase() }, { email: email.toLowerCase() }] });
    if (exists) {
      return res.status(409).json({ message: 'Username or email already exists.' });
    }

    const passwordHash = await bcrypt.hash(password, 12);
    const user = await User.create({
      fullName,
      email: email.toLowerCase(),
      username: username.toLowerCase(),
      passwordHash,
      role,
      institution: normalizeInstitution(role, institution),
    });

    await writeAuditLog({
      userId: req.user._id,
      action: 'CREATE',
      documentType: 'user',
      documentId: String(user._id),
      ipAddress: getClientIp(req),
    });

    res.status(201).json(user.toSafeObject());
  } catch (err) {
    next(err);
  }
};

// ── PUT /api/users/:id ─────────────────────────────────────────────────────────
const updateUser = async (req, res, next) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ message: 'Validation failed', errors: errors.array() });
    }

    const user = await User.findById(req.params.id);
    if (!user) return res.status(404).json({ message: 'User not found.' });

    const changeSummary = [];
    const allowedFields = ['fullName', 'email', 'role', 'isActive', 'preferredLanguage', 'institution'];

    const normalizedBody = { ...req.body };
    if (normalizedBody.role !== undefined || normalizedBody.institution !== undefined) {
      normalizedBody.role = normalizedBody.role || user.role;
      normalizedBody.institution = normalizeInstitution(normalizedBody.role, normalizedBody.institution || user.institution);
    }

    for (const field of allowedFields) {
      if (normalizedBody[field] !== undefined && String(user[field]) !== String(normalizedBody[field])) {
        changeSummary.push({ field, oldValue: user[field], newValue: normalizedBody[field] });
        user[field] = normalizedBody[field];
      }
    }

    // Handle password reset by admin
    if (req.body.newPassword) {
      user.passwordHash = await bcrypt.hash(req.body.newPassword, 12);
      changeSummary.push({ field: 'password', oldValue: '[hidden]', newValue: '[reset by admin]' });
    }

    // Unlock account
    if (req.body.unlockAccount) {
      user.failedLoginCount = 0;
      user.lockUntil = null;
      changeSummary.push({ field: 'lockStatus', oldValue: 'locked', newValue: 'unlocked' });
    }

    await user.save();

    await writeAuditLog({
      userId: req.user._id,
      action: 'UPDATE',
      documentType: 'user',
      documentId: String(user._id),
      changeSummary,
      ipAddress: getClientIp(req),
    });

    res.json(user.toSafeObject());
  } catch (err) {
    next(err);
  }
};

// ── DELETE /api/users/:id ──────────────────────────────────────────────────────
const deleteUser = async (req, res, next) => {
  try {
    const user = await User.findById(req.params.id);
    if (!user) return res.status(404).json({ message: 'User not found.' });

    // Prevent self-deletion
    if (String(user._id) === String(req.user._id)) {
      return res.status(400).json({ message: 'You cannot delete your own account.' });
    }

    // Cascade: nullify references in land titles so records remain but show deleted user
    await LandTitle.updateMany({ createdBy: user._id }, { $set: { createdBy: null } });
    await LandTitle.updateMany({ lastModifiedBy: user._id }, { $set: { lastModifiedBy: null } });

    // Remove user-specific data that has no value without the user
    await HTRFeedback.deleteMany({ userId: user._id });
    await TrainingExample.updateMany({ addedBy: user._id }, { $set: { addedBy: null } });

    await user.deleteOne();

    await writeAuditLog({
      userId: req.user._id,
      action: 'DELETE',
      documentType: 'user',
      documentId: String(user._id),
      changeSummary: [{ field: 'username', oldValue: user.username, newValue: null }],
      ipAddress: getClientIp(req),
    });

    res.json({ message: 'User deleted.' });
  } catch (err) {
    next(err);
  }
};

module.exports = { listUsers, createUser, updateUser, deleteUser };
