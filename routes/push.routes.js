const express = require('express');
const router = express.Router();
const { subscribe, unsubscribe } = require('../controllers/push.controller');
const { authenticate } = require('../middleware/auth');

router.post('/subscribe', authenticate, subscribe);
router.delete('/subscribe', authenticate, unsubscribe);

module.exports = router;
