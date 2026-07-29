const multer = require('multer');
const { classifyDocument, runHTR, runMultiPageHTR } = require('../services/gemini.service');
const { uploadBuffer } = require('../services/cloudinary.service');
const { notifyHTRComplete } = require('../services/push.service');
const { fetchImageAsBase64 } = require('../utils/imageCache');
const User = require('../models/User');
const HTRFeedback = require('../models/HTRFeedback');
const TrainingExample = require('../models/TrainingExample');
const { writeAuditLog, getClientIp } = require('../middleware/audit');
const { characterErrorRate, aggregateCER } = require('../utils/cer');
const logger = require('../utils/logger');

const allowedDocumentTypesForUser = (user) => {
  return ['land_title'];
};

const isDocumentTypeAllowed = (user, documentType) => {
  return allowedDocumentTypesForUser(user).includes(documentType);
};

const FIELD_TEMPLATES = {
  land_title: [
    'titleNumber',
    'registryCity',
    'landRegister',
    'volumeNumber',
    'folioNumber',
    'copyNumber',
    'depositDate',
    'applicationDate',
    'referenceFileNumber',
    'visaDate',
    'parcelNumber',
    'plotNumber',
    'division',
    'arrondissement',
    'region',
    'place',
    'landType',
    'ownerName',
    'ownerNIN',
    'ownerBirthDate',
    'birthPlace',
    'ownerProfession',
    'ownerAddress',
    'ownerCivilStatus',
    'surfaceArea',
    'estimatedValue',
    'locationDescription',
    'natureOfProperty',
    'northBoundary',
    'southBoundary',
    'eastBoundary',
    'westBoundary',
    'northLength',
    'southLength',
    'eastLength',
    'westLength',
    'landUseClassification',
    'registrationDate',
    'dateEstablished',
    'dateDelivered',
    'occupiedSince',
    'legalBasis',
    'ministerialDecreeReference',
    'technicalFileReference',
    'stampDutyReference',
    'surveyPlanNumber',
    'surveyorName',
    'surveyDate',
    'abstractText',
    'regionalBulletin',
    'signedAt',
    'registrarTitle',
    'sectionNumber',
    'scale',
    'administrator',
    'abstractNumber',
    'deedReference',
    'gpsLat',
    'gpsLng',
  ],
};

const withFieldTemplate = (documentType, result) => {
  const fields = FIELD_TEMPLATES[documentType];
  if (!fields) return result;

  const values = result?.values || {};
  const confidences = result?.confidences || {};
  const templatedValues = {};
  const templatedConfidences = {};

  fields.forEach((field) => {
    templatedValues[field] = values[field] ?? null;
    templatedConfidences[field] = confidences[field] ?? 0;
  });

  const filledFields = Object.values(templatedValues).filter((value) => value !== null && value !== '').length;
  const totalFields = fields.length;
  const confidenceSum = Object.values(templatedConfidences).reduce((sum, value) => sum + (value ?? 0), 0);

  return {
    values: templatedValues,
    confidences: templatedConfidences,
    overallConfidence: totalFields > 0 ? Math.round((confidenceSum / totalFields) * 100) / 100 : 0,
    filledFields,
    totalFields,
  };
};

/**
 * Fetch up to `limit` verified training examples for a given documentType,
 * download their images, and return them ready for few-shot injection.
 */
const loadFewShotExamples = async (documentType, limit = 2) => {
  try {
    const examples = await TrainingExample.find({ documentType, verified: true })
      .sort({ qualityScore: -1 })
      .limit(limit);

    const loaded = [];
    for (const ex of examples) {
      try {
        const { base64, mimeType } = await fetchImageAsBase64(ex.imageUrl);
        loaded.push({ base64, mimeType, correctFields: ex.correctFields, documentType: ex.documentType });
      } catch (err) {
        logger.warn(`Could not load training example ${ex._id}: ${err.message}`);
      }
    }
    return loaded;
  } catch {
    return []; // never block HTR if dataset fetch fails
  }
};

// ── Multer: in-memory storage, max 10 MB, images only ────────────────────────
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const allowed = ['image/jpeg', 'image/png', 'image/tiff', 'image/webp'];
    if (allowed.includes(file.mimetype)) {
      cb(null, true);
    } else {
      cb(new Error('Unsupported file type. Accepted: JPEG, PNG, TIFF, WebP. For PDFs, please convert to an image first.'));
    }
  },
});

// ── POST /api/htr/upload ──────────────────────────────────────────────────────
const uploadAndProcess = async (req, res, next) => {
  try {
    if (!req.file) return res.status(400).json({ message: 'No file uploaded.' });

    const base64 = req.file.buffer.toString('base64');
    const mimeType = req.file.mimetype;

    // 1. Classify the document — reject if clearly not a land certificate.
    //    If Gemini is temporarily unavailable (503/quota) we skip the gate
    //    so users aren't blocked by a transient AI outage.
    let classification = null;
    try {
      const classifierExamples = await loadFewShotExamples('land_title', 1);
      classification = await classifyDocument(base64, mimeType, classifierExamples);
    } catch (classErr) {
      logger.warn(`Classification unavailable — proceeding without gate: ${classErr.message}`);
      // Non-blocking: continue to HTR when Gemini is temporarily down
    }

    // Reject only when the classifier is confident this ISN'T a land certificate.
    // Poor image quality (blur, low light) lowers confidence but should never by
    // itself block extraction — the verifier reviews every field regardless.
    if (classification && classification.documentType === 'unknown') {
      return res.status(422).json({
        message:
          'This document does not appear to be a Cameroonian land certificate (Titre Foncier). ' +
          'Please upload the correct document.',
        classification,
      });
    }

    const documentType = 'land_title';

    if (!isDocumentTypeAllowed(req.user, documentType)) {
      return res.status(403).json({
        message: 'This document type belongs to a different institution.',
        allowedDocumentTypes: allowedDocumentTypesForUser(req.user),
        documentType,
      });
    }

    // 2. Upload original image to Cloudinary
    const folder = 'land-titles';
    let imageUrl;
    try {
      imageUrl = await uploadBuffer(req.file.buffer, folder, 'image', undefined, req.file.mimetype);
    } catch (uploadErr) {
      logger.error(`Cloudinary upload error: ${uploadErr.message}`);
      return res.status(502).json({
        message: 'Image upload failed. Please check your connection and try again.',
        detail: process.env.NODE_ENV === 'development' ? uploadErr.message : undefined,
      });
    }

    // 3. Run Gemini HTR with confidence scoring + few-shot examples
    let htrResult = null;
    let htrStatus = 'success';

    try {
      const fewShotExamples = await loadFewShotExamples(documentType, 2);
      htrResult = await runHTR(base64, mimeType, documentType, fewShotExamples);
    } catch (htrErr) {
      logger.error(`HTR error: ${htrErr.message}`);
      htrStatus = 'needs_review';
      htrResult = { values: {}, confidences: {}, overallConfidence: 0, filledFields: 0, totalFields: 0 };
    }
    htrResult = withFieldTemplate(documentType, htrResult);

    // Determine htrStatus based on confidence if HTR succeeded
    if (htrStatus === 'success' && htrResult.overallConfidence < 0.5) {
      htrStatus = 'needs_review';
    }

    // 4. Send push notification if user has subscription
    const user = await User.findById(req.user._id);
    if (user?.pushSubscription) {
      notifyHTRComplete(user, documentType, imageUrl, htrStatus, user.preferredLanguage).catch(() => {});
    }

    res.json({
      imageUrl,
      documentType,
      classification,           // { documentType, confidence, language, documentCondition, reasoning }
      extractedData: htrResult.values,
      confidences: htrResult.confidences,
      overallConfidence: htrResult.overallConfidence,
      filledFields: htrResult.filledFields,
      totalFields: htrResult.totalFields,
      htrStatus,
    });

    // Audit: document uploaded and processed via HTR
    writeAuditLog({
      userId: req.user._id,
      action: 'UPLOAD',
      documentType: 'htr_document',
      description: `Uploaded document for HTR extraction (${htrResult.filledFields}/${htrResult.totalFields} fields extracted, confidence: ${Math.round(htrResult.overallConfidence * 100)}%, status: ${htrStatus})`,
      ipAddress: getClientIp(req),
    });
  } catch (err) {
    next(err);
  }
};

// Treats multiple uploaded land title pages as one certificate file.
const uploadBatchAndProcess = async (req, res, next) => {
  try {
    const files = req.files || [];
    if (files.length === 0) return res.status(400).json({ message: 'No files uploaded.' });

    // Classify the first page — if clearly not a land certificate, reject the whole batch.
    // Skip the gate if Gemini is temporarily unavailable.
    let classification = null;
    try {
      const classifierExamples = await loadFewShotExamples('land_title', 1);
      const firstBase64 = files[0].buffer.toString('base64');
      classification = await classifyDocument(firstBase64, files[0].mimetype, classifierExamples);
    } catch (classErr) {
      logger.warn(`Batch classification unavailable — proceeding without gate: ${classErr.message}`);
    }

    // Reject only when the classifier is confident this ISN'T a land certificate.
    // Poor image quality (blur, low light) lowers confidence but should never by
    // itself block extraction — the verifier reviews every field regardless.
    if (classification && classification.documentType === 'unknown') {
      return res.status(422).json({
        message:
          'The uploaded documents do not appear to be Cameroonian land certificates (Titres Fonciers). ' +
          'Please upload the correct documents.',
        classification,
      });
    }

    const documentType = 'land_title';

    if (!isDocumentTypeAllowed(req.user, documentType)) {
      return res.status(403).json({
        message: 'This document type belongs to a different institution.',
        allowedDocumentTypes: allowedDocumentTypesForUser(req.user),
        documentType,
      });
    }

    const pages = files.map((file) => ({
      base64: file.buffer.toString('base64'),
      mimeType: file.mimetype,
      originalName: file.originalname,
    }));

    const folder = 'land-titles';
    const imageUrls = [];
    try {
      for (const file of files) {
        imageUrls.push(await uploadBuffer(file.buffer, folder, 'image', undefined, file.mimetype));
      }
    } catch (uploadErr) {
      logger.error(`Cloudinary batch upload error: ${uploadErr.message}`);
      return res.status(502).json({
        message: 'Image upload failed. Please check your connection and try again.',
        detail: process.env.NODE_ENV === 'development' ? uploadErr.message : undefined,
      });
    }

    let htrResult = null;
    let htrStatus = 'success';

    try {
      const fewShotExamples = await loadFewShotExamples(documentType, 2);
      htrResult = await runMultiPageHTR(pages, documentType, fewShotExamples);
    } catch (htrErr) {
      logger.error(`Multi-page HTR error: ${htrErr.message}`);
      htrStatus = 'needs_review';
      htrResult = { values: {}, confidences: {}, overallConfidence: 0, filledFields: 0, totalFields: 0 };
    }
    htrResult = withFieldTemplate(documentType, htrResult);

    if (htrStatus === 'success' && htrResult.overallConfidence < 0.5) {
      htrStatus = 'needs_review';
    }

    const user = await User.findById(req.user._id);
    if (user?.pushSubscription) {
      notifyHTRComplete(user, documentType, imageUrls[0], htrStatus, user.preferredLanguage).catch(() => {});
    }

    res.json({
      imageUrl: imageUrls[0],
      imageUrls,
      documentType,
      classification,
      extractedData: htrResult.values,
      confidences: htrResult.confidences,
      overallConfidence: htrResult.overallConfidence,
      filledFields: htrResult.filledFields,
      totalFields: htrResult.totalFields,
      htrStatus,
    });

    // Audit: batch document upload
    writeAuditLog({
      userId: req.user._id,
      action: 'UPLOAD',
      documentType: 'htr_document',
      description: `Uploaded ${files.length}-page batch for HTR extraction (${htrResult.filledFields}/${htrResult.totalFields} fields, confidence: ${Math.round(htrResult.overallConfidence * 100)}%, status: ${htrStatus})`,
      ipAddress: getClientIp(req),
    });
  } catch (err) {
    next(err);
  }
};

// ── POST /api/htr/classify-only ───────────────────────────────────────────────
// Lightweight endpoint: classify document type without full HTR extraction.
const classifyOnly = async (req, res, next) => {
  try {
    if (!req.file) return res.status(400).json({ message: 'No file uploaded.' });
    const base64 = req.file.buffer.toString('base64');
    const classifierExamples = await loadFewShotExamples('land_title', 1);
    const result = await classifyDocument(base64, req.file.mimetype, classifierExamples);
    res.json({
      ...result,
      allowedDocumentTypes: allowedDocumentTypesForUser(req.user),
      isAllowedForUser: isDocumentTypeAllowed(req.user, result.documentType),
    });
  } catch (err) {
    next(err);
  }
};

// ── POST /api/htr/feedback ────────────────────────────────────────────────────
// Called by the frontend after the user saves a form that was pre-filled via HTR.
// Records any corrections the user made, enabling accuracy analytics.
const submitFeedback = async (req, res, next) => {
  try {
    const {
      documentType,
      imageUrl,
      classification,
      overallConfidence,
      originalValues,    // { field: value } — what HTR extracted
      confidences,       // { field: 0-1 } — per-field confidence
      finalValues,       // { field: value } — what the user saved
      savedDocumentId,
      reviewDurationMs,
    } = req.body;

    if (!documentType || !originalValues || !finalValues) {
      return res.status(400).json({ message: 'documentType, originalValues, and finalValues are required.' });
    }

    if (!isDocumentTypeAllowed(req.user, documentType)) {
      return res.status(403).json({ message: 'This document type belongs to a different institution.' });
    }

    // Build per-field correction records
    const allFields = new Set([...Object.keys(originalValues), ...Object.keys(finalValues)]);
    const fieldCorrections = [];
    let correctCount = 0;

    for (const field of allFields) {
      const modelValue = originalValues[field] ?? null;
      const userValue = finalValues[field] ?? null;
      // Compare as strings to handle type mismatches between model output and form values
      const wasCorrect = String(modelValue ?? '').trim() === String(userValue ?? '').trim();
      if (wasCorrect) correctCount++;
      fieldCorrections.push({
        field,
        modelValue,
        userValue,
        confidenceScore: confidences?.[field] ?? null,
        wasCorrect,
        cer: characterErrorRate(modelValue, userValue),
      });
    }

    const totalFields = fieldCorrections.length;
    const accuracyRate = totalFields > 0 ? Math.round((correctCount / totalFields) * 100) / 100 : null;
    const characterErrorRateOverall = aggregateCER(
      fieldCorrections.map((f) => ({ hypothesis: f.modelValue, reference: f.userValue }))
    );

    const feedback = await HTRFeedback.create({
      userId: req.user._id,
      documentType,
      imageUrl: imageUrl || '',
      classification: classification || null,
      overallConfidence: overallConfidence ?? null,
      fieldCorrections,
      totalFields,
      correctFields: correctCount,
      accuracyRate,
      characterErrorRate: characterErrorRateOverall,
      savedDocumentId: savedDocumentId || null,
      reviewDurationMs: reviewDurationMs || null,
    });

    res.status(201).json({
      message: 'Feedback recorded.',
      feedbackId: feedback._id,
      accuracyRate,
      characterErrorRate: characterErrorRateOverall,
      correctFields: correctCount,
      totalFields,
    });
  } catch (err) {
    next(err);
  }
};

// ── GET /api/htr/feedback/stats ───────────────────────────────────────────────
// Admin endpoint: aggregate accuracy statistics across all processed documents.
const getFeedbackStats = async (req, res, next) => {
  try {
    const { documentType, days = 30 } = req.query;
    const since = new Date(Date.now() - parseInt(days) * 24 * 60 * 60 * 1000);
    const match = { createdAt: { $gte: since } };
    if (documentType) match.documentType = documentType;

    const stats = await HTRFeedback.aggregate([
      { $match: match },
      {
        $group: {
          _id: '$documentType',
          count: { $sum: 1 },
          avgAccuracy: { $avg: '$accuracyRate' },
          avgCER: { $avg: '$characterErrorRate' },
          avgConfidence: { $avg: '$overallConfidence' },
          needsReviewCount: { $sum: { $cond: [{ $lt: ['$overallConfidence', 0.5] }, 1, 0] } },
        },
      },
      { $sort: { _id: 1 } },
    ]);

    // Per-field accuracy breakdown
    const fieldStats = await HTRFeedback.aggregate([
      { $match: match },
      { $unwind: '$fieldCorrections' },
      {
        $group: {
          _id: { documentType: '$documentType', field: '$fieldCorrections.field' },
          totalOccurrences: { $sum: 1 },
          correctCount: { $sum: { $cond: ['$fieldCorrections.wasCorrect', 1, 0] } },
          avgConfidence: { $avg: '$fieldCorrections.confidenceScore' },
          avgCER: { $avg: '$fieldCorrections.cer' },
        },
      },
      {
        $project: {
          documentType: '$_id.documentType',
          field: '$_id.field',
          accuracy: { $divide: ['$correctCount', '$totalOccurrences'] },
          avgConfidence: 1,
          avgCER: 1,
          totalOccurrences: 1,
        },
      },
      { $sort: { documentType: 1, accuracy: 1 } },
    ]);

    res.json({ period: `${days} days`, summary: stats, fieldBreakdown: fieldStats });
  } catch (err) {
    next(err);
  }
};

module.exports = { upload, uploadAndProcess, uploadBatchAndProcess, classifyOnly, submitFeedback, getFeedbackStats };
