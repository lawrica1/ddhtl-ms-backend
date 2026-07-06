const rateLimit = require('express-rate-limit');

const WINDOW_MS = 15 * 60 * 1000; // 15 minutes

const apiLimiter = rateLimit({
  windowMs: WINDOW_MS,
  max: parseInt(process.env.RATE_LIMIT_API || '100'),
  standardHeaders: true,
  legacyHeaders: false,
  message: { message: 'Too many requests, please try again later.' },
});

const loginLimiter = rateLimit({
  windowMs: WINDOW_MS,
  max: parseInt(process.env.RATE_LIMIT_LOGIN || '10'),
  standardHeaders: true,
  legacyHeaders: false,
  message: { message: 'Too many login attempts, please try again in 15 minutes.' },
});

// HTR endpoints are expensive (Gemini API + Cloudinary). Limit aggressively.
const htrLimiter = rateLimit({
  windowMs: WINDOW_MS,
  max: parseInt(process.env.RATE_LIMIT_HTR || '20'),
  standardHeaders: true,
  legacyHeaders: false,
  message: { message: 'Too many document processing requests, please try again later.' },
});

module.exports = { apiLimiter, loginLimiter, htrLimiter };
