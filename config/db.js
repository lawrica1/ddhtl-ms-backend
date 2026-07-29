const mongoose = require('mongoose');
const logger = require('../utils/logger');

const RETRY_DELAY_MS = Number(process.env.DB_RETRY_DELAY_MS || 5000);
let retryTimer = null;

const connectDB = async () => {
  if (retryTimer) {
    clearTimeout(retryTimer);
    retryTimer = null;
  }

  try {
    const conn = await mongoose.connect(process.env.MONGODB_URI, {
      serverSelectionTimeoutMS: 10000,
    });
    logger.info(`MongoDB connected`, { host: conn.connection.host });

    // Create text and compound indexes after connection
    await ensureIndexes();
  } catch (err) {
    logger.error(`MongoDB connection error: ${err.message}`);
    if (process.env.NODE_ENV === 'production') {
      process.exit(1);
    } else {
      logger.warn('Running without a database connection. Set a valid MONGODB_URI in backend/.env');
      retryTimer = setTimeout(connectDB, RETRY_DELAY_MS);
      retryTimer.unref?.();
    }
  }
};

const ensureIndexes = async () => {
  const db = mongoose.connection.db;

  // Migration: drop the non-sparse parcelNumber_1 index if it exists so Mongoose
  // can recreate it with sparse:true (allows multiple documents with null parcelNumber).
  try {
    const indexes = await db.collection('landtitledeclarations').indexes();
    const staleIndex = indexes.find((i) => i.name === 'parcelNumber_1' && !i.sparse);
    if (staleIndex) {
      await db.collection('landtitledeclarations').dropIndex('parcelNumber_1');
      logger.info('Migrated parcelNumber index to sparse:true');
    }
  } catch (e) {
    // Collection may not exist yet on first run — safe to ignore
  }

  // Indexes are defined on Mongoose schemas; this ensures they are built on startup
  await Promise.all(
    Object.values(mongoose.connection.models).map((model) =>
      model.ensureIndexes().catch((e) => logger.warn(`Index warning for ${model.modelName}: ${e.message}`))
    )
  );

  // Migration: this is a single-institution deployment (Land Tenure registry
  // only). Collapse any legacy 'civil_status' / 'both' / missing institution
  // values from earlier multi-institution builds onto 'land_tenure'.
  try {
    const result = await db.collection('users').updateMany(
      { $or: [{ institution: { $exists: false } }, { institution: { $nin: ['land_tenure'] } }] },
      { $set: { institution: 'land_tenure' } }
    );
    if (result.modifiedCount > 0) {
      logger.info(`Migrated users to single-institution scope`, { count: result.modifiedCount, field: 'institution' });
    }
  } catch (e) {
    logger.warn(`Migration warning: ${e.message}`);
  }
};

module.exports = connectDB;
