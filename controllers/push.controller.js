const User = require('../models/User');
const { sendPushNotification } = require('../services/push.service');

// ── POST /api/push/subscribe ──────────────────────────────────────────────────
const subscribe = async (req, res, next) => {
  try {
    const { subscription } = req.body;
    if (!subscription || !subscription.endpoint) {
      return res.status(400).json({ message: 'Invalid push subscription object.' });
    }

    await User.findByIdAndUpdate(req.user._id, { pushSubscription: subscription });

    // Send a welcome test notification
    await sendPushNotification(subscription, {
      title: 'DDHTL-MS',
      body: req.user.preferredLanguage === 'fr'
        ? 'Les notifications push sont activées.'
        : 'Push notifications are enabled.',
      url: '/',
    });

    res.json({ message: 'Push subscription saved.' });
  } catch (err) {
    next(err);
  }
};

// ── DELETE /api/push/subscribe ────────────────────────────────────────────────
const unsubscribe = async (req, res, next) => {
  try {
    await User.findByIdAndUpdate(req.user._id, { pushSubscription: null });
    res.json({ message: 'Push subscription removed.' });
  } catch (err) {
    next(err);
  }
};

module.exports = { subscribe, unsubscribe };
