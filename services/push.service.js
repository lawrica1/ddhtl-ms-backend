const webpush = require('web-push');

// Only configure VAPID if all three values are present (optional in dev without push notifications)
if (process.env.VAPID_EMAIL && process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY) {
  webpush.setVapidDetails(
    process.env.VAPID_EMAIL,
    process.env.VAPID_PUBLIC_KEY,
    process.env.VAPID_PRIVATE_KEY
  );
}

/**
 * Send a Web Push notification to a single subscription.
 *
 * @param {Object} subscription  - PushSubscription object from the browser
 * @param {Object} payload       - { title, body, url, documentType, documentId }
 * @returns {boolean} true on success, false if subscription is no longer valid
 */
const sendPushNotification = async (subscription, payload) => {
  if (!subscription || !subscription.endpoint) return false;

  const notificationPayload = JSON.stringify({
    title: payload.title || 'DDHTL-MS',
    body: payload.body,
    url: payload.url || '/',
    documentType: payload.documentType,
    documentId: payload.documentId,
    timestamp: new Date().toISOString(),
  });

  try {
    await webpush.sendNotification(subscription, notificationPayload);
    return true;
  } catch (err) {
    // 410 Gone: subscription is expired — caller should remove it
    if (err.statusCode === 410) return false;
    console.error('Web Push send error:', err.message);
    return false;
  }
};

/**
 * Notify a user that their HTR job has completed.
 *
 * @param {Object} user         - Mongoose User document (must have pushSubscription)
 * @param {string} documentType - 'land_title'
 * @param {string} documentId   - MongoDB _id of the processed document
 * @param {string} status       - 'success' | 'needs_review'
 * @param {string} lang         - 'en' | 'fr'
 */
const notifyHTRComplete = async (user, documentType, documentId, status, lang = 'en') => {
  if (!user.pushSubscription) return;

  const labels = {
    en: {
      title: 'DDHTL-MS — HTR Complete',
      land_title: 'Land Title',
      success: 'ready for review.',
      needs_review: 'needs your review.',
    },
    fr: {
      title: 'DDHTL-MS — HTR Terminé',
      land_title: 'Titre Foncier',
      success: 'prêt pour validation.',
      needs_review: 'nécessite votre vérification.',
    },
  };

  const l = labels[lang] || labels.en;
  const docLabel = l[documentType] || documentType;
  const statusLabel = l[status] || status;

  // Route to the HTR validation page; the frontend handles session state for the upload result
  const docPath = `/htr/validate`;

  await sendPushNotification(user.pushSubscription, {
    title: l.title,
    body: `${docLabel} ${statusLabel}`,
    url: docPath,
    documentType,
    documentId,
  });
};

module.exports = { sendPushNotification, notifyHTRComplete };
