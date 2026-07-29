const express = require('express');
const path = require('path');
const helmet = require('helmet');
const cors = require('cors');
const compression = require('compression');
const morgan = require('morgan');
const mongoose = require('mongoose');

const { apiLimiter } = require('./utils/rateLimiter');
const logger = require('./utils/logger');
const swaggerUi = require('swagger-ui-express');
const swaggerSpec = require('./config/swagger');

const authRoutes = require('./routes/auth.routes');
const userRoutes = require('./routes/users.routes');
const landTitleRoutes = require('./routes/landTitles.routes');
const htrRoutes = require('./routes/htr.routes');
const pushRoutes = require('./routes/push.routes');
const auditRoutes = require('./routes/auditLogs.routes');
const trainingRoutes = require('./routes/training.routes');
const notificationRoutes = require('./routes/notifications.routes');
const reportsRoutes = require('./routes/reports.routes');
const workflowTasksRoutes = require('./routes/workflowTasks.routes');
const submissionBookRoutes = require('./routes/submissionBook.routes');

const app = express();

// ── Security headers ──────────────────────────────────────────────────────────
app.use(
  helmet({
    crossOriginResourcePolicy: { policy: 'cross-origin' },
    // Enable HSTS in production (1 year, include subdomains)
    hsts: process.env.NODE_ENV === 'production'
      ? { maxAge: 31536000, includeSubDomains: true, preload: true }
      : false,
  })
);

// Redirect HTTP → HTTPS in production (when behind a proxy that sets X-Forwarded-Proto)
if (process.env.NODE_ENV === 'production') {
  app.use((req, res, next) => {
    if (req.headers['x-forwarded-proto'] === 'http') {
      return res.redirect(301, `https://${req.headers.host}${req.url}`);
    }
    next();
  });
}

// ── CORS ──────────────────────────────────────────────────────────────────────
app.use(
  cors({
    origin: process.env.CLIENT_URL || 'http://localhost:5175',
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
  })
);

// ── Body parsing & compression ────────────────────────────────────────────────
app.use(compression());
app.use(express.json({ limit: '15mb' }));
app.use(express.urlencoded({ extended: true, limit: '15mb' }));

// ── Rate limiting ────────────────────────────────────────────────────────────
app.use('/api', apiLimiter);

// ── Request logging ───────────────────────────────────────────────────────────
if (process.env.NODE_ENV !== 'test') {
  app.use(morgan(process.env.NODE_ENV === 'production' ? 'combined' : 'dev'));
}

// ── API Routes ────────────────────────────────────────────────────────────────
app.get('/api/health', (_req, res) => {
  const database =
    mongoose.connection.readyState === 1
      ? 'connected'
      : ['disconnected', 'connected', 'connecting', 'disconnecting'][mongoose.connection.readyState] || 'unknown';

  res.json({ status: 'ok', database, timestamp: new Date() });
});

// Return a clean 503 while DB is reconnecting, instead of surfacing route-level 500s.
app.use('/api', (req, res, next) => {
  if (req.path === '/health') return next();
  if (mongoose.connection.readyState !== 1) {
    return res.status(503).json({ message: 'Service unavailable: database is not connected.' });
  }
  return next();
});

app.use('/api/template-assets', express.static(path.join(__dirname, 'templates', 'assets')));

app.use('/api/auth', authRoutes);
app.use('/api/users', userRoutes);
app.use('/api/land-titles', landTitleRoutes);
app.use('/api/htr', htrRoutes);
app.use('/api/push', pushRoutes);
app.use('/api/audit-logs', auditRoutes);
app.use('/api/training', trainingRoutes);
app.use('/api/notifications', notificationRoutes);
app.use('/api/reports', reportsRoutes);
app.use('/api/survey-tasks', workflowTasksRoutes);
app.use('/api/submission-book', submissionBookRoutes);

// ── API Documentation ────────────────────────────────────────────────────────
app.use('/api-docs', swaggerUi.serve, swaggerUi.setup(swaggerSpec));

// ── Health check ──────────────────────────────────────────────────────────────
/**
 * @openapi
 * /health:
 *   get:
 *     tags: [System]
 *     summary: Health check endpoint
 *     security: []
 *     responses:
 *       200:
 *         description: API is running
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 status: { type: string }
 *                 timestamp: { type: string, format: date-time }
 */

// ── 404 handler ───────────────────────────────────────────────────────────────
app.use((_req, res) => res.status(404).json({ message: 'Route not found' }));

// ── Global error handler ──────────────────────────────────────────────────────
// eslint-disable-next-line no-unused-vars
app.use((err, _req, res, _next) => {
  // Mongoose validation errors are caused by bad client input — return 400
  if (err.name === 'ValidationError') {
    const messages = Object.values(err.errors).map((e) => e.message);
    return res.status(400).json({ message: messages[0] || 'Validation failed', errors: messages });
  }

  // Mongoose CastError (e.g. invalid ObjectId or date string) — return 400
  if (err.name === 'CastError') {
    return res.status(400).json({ message: `Invalid value for field "${err.path}": ${err.value}` });
  }

  // MongoDB duplicate key — return 409
  if (err.code === 11000) {
    const field = Object.keys(err.keyValue || {})[0] || 'field';
    return res.status(409).json({ message: `A record with this ${field} already exists.` });
  }

  const status = err.statusCode || err.status || 500;
  if (status >= 500) {
    logger.error(err.message, { stack: err.stack });
  }
  res.status(status).json({
    message: err.message || 'Internal server error',
    ...(process.env.NODE_ENV === 'development' && { stack: err.stack }),
  });
});

module.exports = app;
