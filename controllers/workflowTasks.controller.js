const QRCode = require('qrcode');
const WorkflowTask = require('../models/WorkflowTask');
const LandTitle = require('../models/LandTitleDeclaration');
const { writeAuditLog, getClientIp } = require('../middleware/audit');
const { createNotification } = require('../utils/createNotification');
const { uploadBuffer } = require('../services/cloudinary.service');
const { generatePDF } = require('../services/pdf.service');
const multer = require('multer');

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const allowed = ['image/jpeg', 'image/png', 'image/tiff', 'image/webp', 'application/pdf', 'application/octet-stream'];
    cb(null, true); // accept any file type for layout plans (CAD, PDF, images)
  },
});

// ── GET /api/survey-tasks ─────────────────────────────────────────────────────
const listTasks = async (req, res, next) => {
  try {
    const { status, taskType, titleId, page = 1, limit = 20 } = req.query;
    const filter = {};
    if (status) filter.status = status;
    if (taskType) filter.taskType = taskType;
    if (titleId) filter.titleId = titleId;

    const skip = (parseInt(page) - 1) * Math.min(parseInt(limit) || 20, 100);

    const [tasks, total] = await Promise.all([
      WorkflowTask.find(filter)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(Math.min(parseInt(limit) || 20, 100))
        .populate('titleId', 'titleNumber ownerName arrondissement')
        .populate('requestedBy', 'username fullName')
        .populate('assignedTo', 'username fullName'),
      WorkflowTask.countDocuments(filter),
    ]);

    res.json({ data: tasks, total, page: parseInt(page), pages: Math.ceil(total / (parseInt(limit) || 20)) });
  } catch (err) {
    next(err);
  }
};

// ── GET /api/survey-tasks/:id ─────────────────────────────────────────────────
const getTask = async (req, res, next) => {
  try {
    const task = await WorkflowTask.findById(req.params.id)
      .populate('titleId', 'titleNumber ownerName arrondissement parcelNumber surfaceArea')
      .populate('requestedBy', 'username fullName')
      .populate('assignedTo', 'username fullName');
    if (!task) return res.status(404).json({ message: 'Survey task not found.' });
    res.json(task);
  } catch (err) {
    next(err);
  }
};

// ── POST /api/survey-tasks ────────────────────────────────────────────────────
// Create a survey task (Doc 2 — Application Form for Surveys)
const createTask = async (req, res, next) => {
  try {
    const { titleId, taskType, areaToPartition, notes, assignedTo } = req.body;

    if (!titleId) return res.status(400).json({ message: 'titleId is required.' });

    const title = await LandTitle.findById(titleId);
    if (!title) return res.status(404).json({ message: 'Land title not found.' });

    let layoutPlanUrl = null;
    if (req.file) {
      try {
        layoutPlanUrl = await uploadBuffer(req.file.buffer, 'land-titles', 'raw', undefined, req.file.mimetype);
      } catch (uploadErr) {
        return res.status(502).json({ message: 'Layout plan upload failed.', detail: uploadErr.message });
      }
    }

    const task = await WorkflowTask.create({
      titleId,
      taskType,
      requestedBy: req.user._id,
      assignedTo: assignedTo || null,
      areaToPartition: areaToPartition || null,
      layoutPlanUrl,
      notes: notes || null,
    });

    await writeAuditLog({
      userId: req.user._id,
      action: 'CREATE',
      documentType: 'survey_task',
      documentId: String(task._id),
      changeSummary: [{ field: 'taskType', oldValue: null, newValue: taskType }],
      ipAddress: getClientIp(req),
    });

    await createNotification(
      req.user._id,
      'system',
      'Survey Task Created',
      `A ${taskType.replace('_', ' ')} survey task has been created for title ${title.titleNumber}.`,
      `/land-titles/${titleId}`
    );

    res.status(201).json(task);
  } catch (err) {
    next(err);
  }
};

// ── PUT /api/survey-tasks/:id ─────────────────────────────────────────────────
const updateTask = async (req, res, next) => {
  try {
    const task = await WorkflowTask.findById(req.params.id);
    if (!task) return res.status(404).json({ message: 'Survey task not found.' });

    const updatable = ['status', 'assignedTo', 'surveyorName', 'surveyDate', 'completedDate', 'notes', 'areaToPartition', 'boundaryCoordinates'];
    const changeSummary = [];

    for (const field of updatable) {
      if (req.body[field] !== undefined) {
        changeSummary.push({ field, oldValue: task[field], newValue: req.body[field] });
        task[field] = req.body[field];
      }
    }

    if (req.file) {
      const url = await uploadBuffer(req.file.buffer, 'land-titles', 'raw', undefined, req.file.mimetype);
      task.layoutPlanUrl = url;
      changeSummary.push({ field: 'layoutPlanUrl', oldValue: null, newValue: url });
    }

    await task.save();

    await writeAuditLog({
      userId: req.user._id,
      action: 'UPDATE',
      documentType: 'survey_task',
      documentId: String(task._id),
      changeSummary,
      ipAddress: getClientIp(req),
    });

    res.json(task);
  } catch (err) {
    next(err);
  }
};

// ── DELETE /api/survey-tasks/:id ──────────────────────────────────────────────
const deleteTask = async (req, res, next) => {
  try {
    const task = await WorkflowTask.findById(req.params.id);
    if (!task) return res.status(404).json({ message: 'Survey task not found.' });
    if (task.status === 'completed') {
      return res.status(400).json({ message: 'Completed survey tasks cannot be deleted.' });
    }
    await task.deleteOne();
    await writeAuditLog({
      userId: req.user._id,
      action: 'DELETE',
      documentType: 'survey_task',
      documentId: String(task._id),
      ipAddress: getClientIp(req),
    });
    res.json({ message: 'Survey task deleted.' });
  } catch (err) {
    next(err);
  }
};

// ── GET /api/survey-tasks/:id/application-pdf ────────────────────────────────
// Generates Doc 2 — Application Form for Surveys (Ministry of State Property form)
const generateSurveyApplicationPDF = async (req, res, next) => {
  try {
    const task = await WorkflowTask.findById(req.params.id).populate('titleId');
    if (!task) return res.status(404).json({ message: 'Survey task not found.' });

    const title = task.titleId;
    const lang = req.query.lang || 'en';
    const locale = lang === 'fr' ? 'fr-FR' : 'en-GB';

    const taskTypeToCheck = {
      partitioning: 'checkPartitioning',
      total_transfer: 'checkTotalTransfer',
      reestablishment: 'checkReestablishment',
      site_plan: 'checkSitePlan',
      block_plan: 'checkBlockPlan',
      demarcation: 'checkDemarcation',
    };
    const checkboxes = {
      checkPartitioning: '',
      checkTotalTransfer: '',
      checkReestablishment: '',
      checkSitePlan: '',
      checkBlockPlan: '',
      checkDemarcation: '',
    };
    const checkKey = taskTypeToCheck[task.taskType];
    if (checkKey) checkboxes[checkKey] = 'checked';

    const qrPayload = JSON.stringify({ taskId: String(task._id), titleNumber: title?.titleNumber, type: 'survey_application' });
    const qrCodeDataUri = await QRCode.toDataURL(qrPayload, { errorCorrectionLevel: 'M', width: 180 });

    const pdfUrl = await generatePDF('surveyApplication', {
      lang,
      checkPartitioning: checkboxes.checkPartitioning,
      checkTotalTransfer: checkboxes.checkTotalTransfer,
      checkReestablishment: checkboxes.checkReestablishment,
      checkSitePlan: checkboxes.checkSitePlan,
      checkBlockPlan: checkboxes.checkBlockPlan,
      checkDemarcation: checkboxes.checkDemarcation,
      titleNumber: title?.titleNumber || '—',
      ownerName: title?.ownerName || '—',
      ownerNIN: title?.alternateId || '—',
      ownerAddress: title?.ownerAddress || title?.locationDescription || '—',
      idDeliveredOn: '',
      plotNumber: title?.parcelNumber || '—',
      blockNumber: '—',
      arrondissement: title?.arrondissement || '—',
      division: title?.division || '—',
      areaMainTitle: title?.surfaceArea ? `${title.surfaceArea}` : '—',
      areaToPartition: task.areaToPartition ? `${task.areaToPartition}` : '—',
      onBehalfOf: '',
      representativeAddress: '',
      representativeNIN: '',
      hasLayoutPlan: title?.layoutPlanUrl ? 'YES' : 'NO',
      isPlanApproved: '',
      delegationDu: title?.region || '',
      serviceDe: title?.arrondissement || '',
      generatedDate: new Date().toLocaleDateString(locale),
      QR_CODE: qrCodeDataUri,
      generatedAt: new Date().toLocaleString(locale),
    }, `survey-application-${title?.titleNumber || task._id}`, lang);

    await writeAuditLog({
      userId: req.user._id,
      action: 'EXPORT',
      documentType: 'survey_task',
      documentId: String(task._id),
      changeSummary: [{ field: 'applicationPDF', oldValue: null, newValue: pdfUrl }],
      ipAddress: getClientIp(req),
    });

    res.json({ pdfUrl });
  } catch (err) {
    next(err);
  }
};

module.exports = { upload, listTasks, getTask, createTask, updateTask, deleteTask, generateSurveyApplicationPDF };
