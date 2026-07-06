require('dotenv').config();

// Validate critical secrets before loading any app code that uses them
const { encrypt } = require('./utils/encryption');
const logger = require('./utils/logger');
try {
  encrypt('startup-check'); // throws if ENCRYPTION_KEY is missing or malformed
} catch (err) {
  logger.error(`ENCRYPTION_KEY validation failed: ${err.message}`);
  process.exit(1);
}

if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) {
  logger.error('JWT_SECRET must be set to at least 32 characters.');
  process.exit(1);
}

const app = require('./app');
const connectDB = require('./config/db');

const PORT = process.env.PORT || 8000;

const server = app.listen(PORT, () => {
  logger.info(`DDHTL-MS Server running on port ${PORT}`, { env: process.env.NODE_ENV });
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    logger.error(`Port ${PORT} is already in use.`);
    process.exit(1);
  } else {
    throw err;
  }
});

connectDB();

// Graceful shutdown lets nodemon restart cleanly without port conflicts.
const shutdown = () => {
  server.close(() => process.exit(0));
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
