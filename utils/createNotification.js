const Notification = require('../models/Notification');

/**
 * Safely creates a notification without throwing if it fails.
 * @param {string|ObjectId} userId
 * @param {'land_title_created'|'land_title_updated'|'land_title_deleted'|'land_title_status'|'htr_uploaded'|'system'} type
 * @param {string} title
 * @param {string} message
 * @param {string|null} link  - frontend route to navigate to on click
 */
async function createNotification(userId, type, title, message, link = null) {
  try {
    await Notification.create({ userId, type, title, message, link });
  } catch (err) {
    console.error('[notification] Failed to create:', err.message);
  }
}

module.exports = { createNotification };
