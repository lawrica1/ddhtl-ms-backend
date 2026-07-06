const express = require('express');
const router = express.Router();
const { authenticate } = require('../middleware/auth');
const {
  getNotifications,
  markRead,
  markAllRead,
  deleteNotification,
  clearAll,
} = require('../controllers/notifications.controller');

router.use(authenticate);

router.get('/', getNotifications);
router.put('/read-all', markAllRead);
router.put('/:id/read', markRead);
router.delete('/clear-all', clearAll);
router.delete('/:id', deleteNotification);

module.exports = router;
