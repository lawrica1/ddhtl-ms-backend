const express = require('express');
const { body } = require('express-validator');
const router = express.Router();
const { login, logout, changePassword, register, forgotPassword, resetPassword, getMe, updateMe } = require('../controllers/auth.controller');
const { authenticate } = require('../middleware/auth');
const { loginLimiter } = require('../utils/rateLimiter');
const { passwordField, newPasswordField } = require('../utils/validators');

/**
 * @openapi
 * /auth/register:
 *   post:
 *     tags: [Auth]
 *     summary: Register a new user account (pending admin approval)
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [fullName, username, email, password]
 *             properties:
 *               fullName: { type: string }
 *               username: { type: string }
 *               email: { type: string, format: email }
 *               password: { type: string, minLength: 8 }
 *               preferredLanguage: { type: string, enum: [en, fr] }
 *               institution: { type: string, enum: [civil_status, land_tenure] }
 *     responses:
 *       201: { description: Account created }
 *       400: { description: Validation failed }
 *       409: { description: Username or email already in use }
 */
// POST /api/auth/register — public
router.post(
  '/register',
  loginLimiter,
  [
    body('fullName').notEmpty().trim().isLength({ max: 100 }),
    body('username').notEmpty().trim().isLength({ min: 3, max: 30 }).matches(/^[a-zA-Z0-9_]+$/),
    body('email').isEmail().normalizeEmail(),
    passwordField(),
    body('preferredLanguage').optional().isIn(['en', 'fr']),
    body('institution').optional().isIn(['civil_status', 'land_tenure']),
  ],
  register
);

/**
 * @openapi
 * /auth/login:
 *   post:
 *     tags: [Auth]
 *     summary: Login with username and password
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [username, password]
 *             properties:
 *               username: { type: string }
 *               password: { type: string }
 *     responses:
 *       200: { description: Login successful, returns JWT token }
 *       401: { description: Invalid credentials }
 *       423: { description: Account locked }
 */
// POST /api/auth/login
router.post(
  '/login',
  loginLimiter,
  [
    body('username').notEmpty().trim(),
    body('password').notEmpty(),
  ],
  login
);

// POST /api/auth/logout — protected
router.post('/logout', authenticate, logout);

// PUT /api/auth/change-password — protected
router.put(
  '/change-password',
  authenticate,
  [
    body('currentPassword').notEmpty(),
    newPasswordField(),
  ],
  changePassword
);

// POST /api/auth/forgot-password — public
router.post('/forgot-password', loginLimiter, [body('email').isEmail().normalizeEmail()], forgotPassword);

// POST /api/auth/reset-password — public
router.post('/reset-password', loginLimiter, [
  body('token').notEmpty(),
  newPasswordField(),
], resetPassword);

// GET /api/auth/me — get own profile
router.get('/me', authenticate, getMe);

// PUT /api/auth/me — update own profile (fullName, email, preferredLanguage)
router.put(
  '/me',
  authenticate,
  [
    body('fullName').optional().trim().isLength({ min: 2, max: 100 }),
    body('email').optional().isEmail().normalizeEmail(),
    body('preferredLanguage').optional().isIn(['en', 'fr']),
  ],
  updateMe
);

module.exports = router;
