const SubmissionBook = require('../models/SubmissionBook');
const { writeAuditLog, getClientIp } = require('../middleware/audit');

// Generate next entry number: NNN/YYYY
const generateEntryNumber = async () => {
  const year = new Date().getFullYear();
  const lastEntry = await SubmissionBook.findOne({ entryNumber: new RegExp(`/${year}$`) })
    .sort({ submittedAt: -1 });
  const seq = lastEntry ? parseInt(lastEntry.entryNumber.split('/')[0]) + 1 : 1;
  return `${String(seq).padStart(3, '0')}/${year}`;
};

// GET /api/submission-book
const listEntries = async (req, res, next) => {
  try {
    const { status, dateFrom, dateTo, page = 1, limit = 50 } = req.query;
    const safeLimit = Math.min(parseInt(limit) || 50, 200);
    const filter = {};

    if (status) filter.forwardingStatus = status;
    if (dateFrom || dateTo) {
      filter.submittedAt = {};
      if (dateFrom) filter.submittedAt.$gte = new Date(dateFrom);
      if (dateTo) filter.submittedAt.$lte = new Date(dateTo + 'T23:59:59.999Z');
    }

    const skip = (parseInt(page) - 1) * safeLimit;
    const [entries, total] = await Promise.all([
      SubmissionBook.find(filter)
        .sort({ submittedAt: -1 })
        .skip(skip)
        .limit(safeLimit)
        .populate('recordedBy', 'username fullName')
        .populate('titleId', 'titleNumber ownerName'),
      SubmissionBook.countDocuments(filter),
    ]);

    res.json({ data: entries, total, page: parseInt(page), pages: Math.ceil(total / safeLimit) });
  } catch (err) {
    next(err);
  }
};

// POST /api/submission-book
const createEntry = async (req, res, next) => {
  try {
    const { applicantName, applicantNIN, documentType, description, titleId } = req.body;
    const entryNumber = await generateEntryNumber();

    const entry = await SubmissionBook.create({
      entryNumber,
      applicantName,
      applicantNIN: applicantNIN || null,
      documentType,
      description: description || null,
      titleId: titleId || null,
      recordedBy: req.user._id,
    });

    await writeAuditLog({
      userId: req.user._id,
      action: 'CREATE',
      documentType: 'system',
      documentId: String(entry._id),
      description: `Registered submission book entry ${entryNumber} for "${applicantName}" (${documentType})`,
      ipAddress: getClientIp(req),
    });

    res.status(201).json(entry);
  } catch (err) {
    next(err);
  }
};

// PUT /api/submission-book/:id/forward
const forwardEntry = async (req, res, next) => {
  try {
    const { forwardingStatus, forwardedTo, notes } = req.body;
    const entry = await SubmissionBook.findById(req.params.id);
    if (!entry) return res.status(404).json({ message: 'Entry not found.' });

    entry.forwardingStatus = forwardingStatus;
    entry.forwardedTo = forwardedTo || null;
    entry.forwardedAt = new Date();
    if (notes) entry.notes = notes;
    await entry.save();

    await writeAuditLog({
      userId: req.user._id,
      action: 'UPDATE',
      documentType: 'system',
      documentId: String(entry._id),
      description: `Updated submission ${entry.entryNumber} status to "${forwardingStatus}"${forwardedTo ? ` (forwarded to ${forwardedTo})` : ''}`,
      ipAddress: getClientIp(req),
    });

    res.json(entry);
  } catch (err) {
    next(err);
  }
};

module.exports = { listEntries, createEntry, forwardEntry };
