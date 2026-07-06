const express = require('express');
const { body } = require('express-validator');
const router = express.Router();
const { listUsers, createUser, updateUser, deleteUser } = require('../controllers/users.controller');
const { authenticate } = require('../middleware/auth');
const { authorize } = require('../middleware/rbac');
const { passwordField } = require('../utils/validators');

// All user management routes require admin
router.use(authenticate, authorize('admin'));

router.get('/', listUsers);

router.post(
  '/',
  [
    body('fullName').notEmpty().trim(),
    body('email').isEmail().normalizeEmail(),
    body('username').notEmpty().trim().isAlphanumeric(),
    passwordField(),
    body('role').isIn(['admin', 'clerk', 'archivist']),
    body('institution').optional().isIn(['civil_status', 'land_tenure', 'both']),
  ],
  createUser
);

router.put(
  '/:id',
  [
    body('email').optional().isEmail().normalizeEmail(),
    body('role').optional().isIn(['admin', 'clerk', 'archivist']),
    body('institution').optional().isIn(['civil_status', 'land_tenure', 'both']),
    body('isActive').optional().isBoolean(),
    body('preferredLanguage').optional().isIn(['en', 'fr']),
  ],
  updateUser
);

// No delete route — users are deactivated, never deleted (immutable registry requirement)
// router.delete('/:id', deleteUser);

module.exports = router;
