const LandTitle = require('../models/LandTitleDeclaration');
const AuditLog = require('../models/AuditLog');
const User = require('../models/User');

// ── GET /api/reports ──────────────────────────────────────────────────────────
// Returns three report sections:
//   1. titlesPerMonth  — new land titles registered per calendar month
//   2. pendingValidations — HTR-sourced records not yet validated by a human
//   3. userActivity    — per-user action counts over the requested period
const getReports = async (req, res, next) => {
  try {
    const { months = 6 } = req.query;
    const monthCount = Math.min(Math.max(parseInt(months) || 6, 1), 24);
    const since = new Date();
    since.setMonth(since.getMonth() - monthCount);
    since.setDate(1);
    since.setHours(0, 0, 0, 0);

    const [titlesPerMonth, pendingValidations, userActivity] = await Promise.all([
      // 1. Land titles created per month
      LandTitle.aggregate([
        { $match: { createdAt: { $gte: since } } },
        {
          $group: {
            _id: {
              year: { $year: '$createdAt' },
              month: { $month: '$createdAt' },
            },
            count: { $sum: 1 },
          },
        },
        { $sort: { '_id.year': 1, '_id.month': 1 } },
        {
          $project: {
            _id: 0,
            year: '$_id.year',
            month: '$_id.month',
            count: 1,
          },
        },
      ]),

      // 2. HTR-sourced records awaiting human validation
      LandTitle.find({ imageUrl: { $ne: null }, htrValidated: false })
        .select('titleNumber parcelNumber ownerName arrondissement createdAt imageUrl createdBy')
        .populate('createdBy', 'username fullName')
        .sort({ createdAt: -1 })
        .limit(200),

      // 3. Per-user action counts (from audit log)
      AuditLog.aggregate([
        { $match: { timestamp: { $gte: since } } },
        {
          $group: {
            _id: { userId: '$userId', action: '$action' },
            count: { $sum: 1 },
          },
        },
        {
          $group: {
            _id: '$_id.userId',
            actions: {
              $push: { action: '$_id.action', count: '$count' },
            },
            total: { $sum: '$count' },
          },
        },
        { $sort: { total: -1 } },
      ]).then(async (rows) => {
        const userIds = rows.map((r) => r._id).filter(Boolean);
        const users = await User.find({ _id: { $in: userIds } }).select('username fullName role');
        const userMap = {};
        users.forEach((u) => { userMap[String(u._id)] = u; });
        return rows.map((r) => ({
          user: userMap[String(r._id)] || { username: 'deleted', fullName: 'Deleted User' },
          actions: r.actions,
          total: r.total,
        }));
      }),
    ]);

    res.json({
      period: { months: monthCount, since },
      titlesPerMonth,
      pendingValidations: {
        count: pendingValidations.length,
        records: pendingValidations,
      },
      userActivity,
    });
  } catch (err) {
    next(err);
  }
};

module.exports = { getReports };
