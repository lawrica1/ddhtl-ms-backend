const LandTitle = require('../models/LandTitleDeclaration');
const { writeAuditLog, getClientIp } = require('../middleware/audit');
const createNotification = require('../utils/createNotification');

// POST /api/land-titles/:id/freeze
const applyFreeze = async (req, res, next) => {
  try {
    const { courtOrderReference, reason } = req.body;
    if (!courtOrderReference?.trim()) {
      return res.status(400).json({ message: 'Court order reference number is required.' });
    }

    const record = await LandTitle.findById(req.params.id);
    if (!record) return res.status(404).json({ message: 'Land title not found.' });

    if (record.currentStatus === 'frozen') {
      return res.status(409).json({ message: 'This title is already frozen (Sursis applied).' });
    }

    const previousStatus = record.currentStatus;
    record.currentStatus = 'frozen';
    record.cancellationReference = courtOrderReference.trim();
    record.cancellationDate = new Date();
    record.lastModifiedBy = req.user._id;
    await record.save();

    await writeAuditLog({
      userId: req.user._id,
      action: 'UPDATE',
      documentType: 'land_title',
      documentId: String(record._id),
      changeSummary: [
        { field: 'currentStatus', oldValue: previousStatus, newValue: 'frozen' },
        { field: 'courtOrderReference', oldValue: null, newValue: courtOrderReference },
      ],
      description: `Applied court freeze (Sursis) on title ${record.titleNumber} — Court Order: ${courtOrderReference}${reason ? `, Reason: ${reason}` : ''}`,
      ipAddress: getClientIp(req),
    });

    await createNotification(
      req.user._id,
      'land_title_status',
      'Court Freeze Applied',
      `Title ${record.titleNumber} has been frozen per court order ${courtOrderReference}.`,
      `/land-titles/${record._id}`
    );

    res.json({ message: 'Court freeze (Sursis) applied successfully.', record: record.toDecryptedObject() });
  } catch (err) {
    next(err);
  }
};

// POST /api/land-titles/:id/unfreeze
const liftFreeze = async (req, res, next) => {
  try {
    const { courtOrderReference, reason } = req.body;
    if (!courtOrderReference?.trim()) {
      return res.status(400).json({ message: 'Court order reference for lifting the freeze is required.' });
    }

    const record = await LandTitle.findById(req.params.id);
    if (!record) return res.status(404).json({ message: 'Land title not found.' });

    if (record.currentStatus !== 'frozen') {
      return res.status(409).json({ message: 'This title is not currently frozen.' });
    }

    record.currentStatus = 'active';
    record.cancellationReference = null;
    record.cancellationDate = null;
    record.lastModifiedBy = req.user._id;
    await record.save();

    await writeAuditLog({
      userId: req.user._id,
      action: 'UPDATE',
      documentType: 'land_title',
      documentId: String(record._id),
      changeSummary: [
        { field: 'currentStatus', oldValue: 'frozen', newValue: 'active' },
        { field: 'courtOrderReference', oldValue: record.cancellationReference, newValue: courtOrderReference },
      ],
      description: `Lifted court freeze (Sursis) on title ${record.titleNumber} — Lift Order: ${courtOrderReference}${reason ? `, Reason: ${reason}` : ''}`,
      ipAddress: getClientIp(req),
    });

    await createNotification(
      req.user._id,
      'land_title_status',
      'Court Freeze Lifted',
      `Freeze on title ${record.titleNumber} has been lifted per court order ${courtOrderReference}.`,
      `/land-titles/${record._id}`
    );

    res.json({ message: 'Court freeze (Sursis) lifted successfully.', record: record.toDecryptedObject() });
  } catch (err) {
    next(err);
  }
};

module.exports = { applyFreeze, liftFreeze };
