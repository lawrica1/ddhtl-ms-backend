const { validationResult } = require('express-validator');
const mongoose = require('mongoose');
const QRCode = require('qrcode');
const { createObjectCsvStringifier } = require('csv-writer');
const LandTitle = require('../models/LandTitleDeclaration');
const OwnershipHistory = require('../models/OwnershipHistory');
const { writeAuditLog, getClientIp } = require('../middleware/audit');
const { generatePDF } = require('../services/pdf.service');
const { encrypt } = require('../utils/encryption');
const { createNotification } = require('../utils/createNotification');

const DIRECT_APPLICATION_CUTOFF = new Date('1974-07-04T23:59:59.999Z');
const MAX_PAGE_LIMIT = parseInt(process.env.MAX_PAGE_LIMIT || '100');

// Optional date fields that HTML forms submit as "" when left blank;
// Mongoose rejects "" for Date type, so coerce to null first.
const OPTIONAL_DATE_FIELDS = ['ownerBirthDate', 'dateEstablished', 'dateDelivered', 'cancellationDate'];
const coerceDateFields = (body) => {
  OPTIONAL_DATE_FIELDS.forEach((f) => { if (body[f] === '') body[f] = null; });
  // HTML hidden inputs send "" for boolean fields — cast to proper boolean
  if (body.htrValidated !== undefined) {
    body.htrValidated = body.htrValidated === true || body.htrValidated === 'true' || body.htrValidated === '1';
  }
};

// Returns true (ineligible) only when a birth date is provided AND it is after the cutoff.
// Missing birth date is allowed — clerk may not have that information on hand.
const isDirectApplicationIneligible = (acquisitionMode, ownerBirthDate) => {
  if ((acquisitionMode || 'direct_application') !== 'direct_application') return false;
  if (!ownerBirthDate) return false;
  return new Date(ownerBirthDate) > DIRECT_APPLICATION_CUTOFF;
};

// ── GET /api/land-titles ──────────────────────────────────────────────────────
const search = async (req, res, next) => {
  try {
    const { q, parcelNumber, titleNumber, folioNumber, arrondissement, landType, status, page = 1, limit = 20 } = req.query;
    const safeLimit = Math.min(parseInt(limit) || 20, MAX_PAGE_LIMIT);
    const filter = {};

    if (parcelNumber) filter.parcelNumber = parcelNumber.trim();
    else if (titleNumber) filter.titleNumber = titleNumber.trim();
    else if (folioNumber) filter.folioNumber = folioNumber.trim();
    else if (q) filter.$text = { $search: q };

    if (arrondissement) filter.arrondissement = { $regex: arrondissement, $options: 'i' };
    if (landType) filter.landType = landType;
    if (status) filter.currentStatus = status;

    const skip = (parseInt(page) - 1) * safeLimit;

    // Also search ownership history for owner name matches
    let ownerHistoryTitleIds = [];
    if (q) {
      const historyMatches = await OwnershipHistory.find(
        { $text: { $search: q } },
        { titleId: 1, newOwnerName: 1 }
      ).distinct('titleId');
      ownerHistoryTitleIds = historyMatches;
    }

    // Merge: direct text match OR historical owner match
    if (ownerHistoryTitleIds.length > 0) {
      filter.$or = [
        ...(filter.$text ? [{ $text: filter.$text }] : []),
        { _id: { $in: ownerHistoryTitleIds } },
      ];
      delete filter.$text;
    }

    const [records, total] = await Promise.all([
      LandTitle.find(filter)
        .sort(q ? { score: { $meta: 'textScore' } } : { createdAt: -1 })
        .skip(skip)
        .limit(safeLimit)
        .populate('createdBy', 'username fullName'),
      LandTitle.countDocuments(filter),
    ]);

    // Decrypt sensitive fields and flag current vs historical owner
    const decryptedRecords = records.map((r) => {
      const obj = r.toDecryptedObject();
      if (ownerHistoryTitleIds.some((id) => String(id) === String(r._id))) {
        obj._ownerMatchType = 'previous';
      } else {
        obj._ownerMatchType = 'current';
      }
      return obj;
    });

    // Log search queries (not bare list requests)
    if (q || parcelNumber || titleNumber || folioNumber || arrondissement) {
      writeAuditLog({
        userId: req.user._id,
        action: 'SEARCH',
        documentType: 'land_title',
        ipAddress: getClientIp(req),
      }).catch(() => {});
    }

    res.json({ data: decryptedRecords, total, page: parseInt(page), pages: Math.ceil(total / safeLimit) });
  } catch (err) {
    next(err);
  }
};

// ── GET /api/land-titles/:id ──────────────────────────────────────────────────
const getOne = async (req, res, next) => {
  try {
    const record = await LandTitle.findById(req.params.id)
      .populate('createdBy', 'username fullName')
      .populate('lastModifiedBy', 'username fullName');
    if (!record) return res.status(404).json({ message: 'Land title not found.' });
    res.json(record.toDecryptedObject());
  } catch (err) {
    next(err);
  }
};

// ── POST /api/land-titles ─────────────────────────────────────────────────────
const create = async (req, res, next) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ message: 'Validation failed', errors: errors.array() });

    coerceDateFields(req.body);

    if (isDirectApplicationIneligible(req.body.acquisitionMode, req.body.ownerBirthDate)) {
      return res.status(400).json({
        message: 'Direct applications are restricted for owners born after July 4, 1974. Use total or partial alienation instead.',
      });
    }

    const data = { ...req.body, createdBy: req.user._id };
    const record = await LandTitle.create(data);

    // Auto-create initial OwnershipHistory entry
    await OwnershipHistory.create({
      titleId: record._id,
      previousOwnerName: null,
      newOwnerName: record.ownerName,
      transferDate: record.registrationDate,
      transferType: 'initial',
      recordedBy: req.user._id,
    });

    await writeAuditLog({
      userId: req.user._id, action: 'CREATE', documentType: 'land_title',
      documentId: String(record._id), ipAddress: getClientIp(req),
      description: `Created land title ${record.titleNumber} for owner "${record.ownerName}"`,
    });

    await createNotification(
      req.user._id,
      'land_title_created',
      'Land Title Created',
      `Title ${record.titleNumber} for ${record.ownerName} was successfully registered.`,
      `/land-titles/${record._id}`
    );

    res.status(201).json(record.toDecryptedObject());
  } catch (err) {
    if (err.code === 11000) return res.status(409).json({ message: 'Title number or parcel number already exists.' });
    next(err);
  }
};

// ── PUT /api/land-titles/:id ──────────────────────────────────────────────────
const update = async (req, res, next) => {
  try {
    const record = await LandTitle.findById(req.params.id);
    if (!record) return res.status(404).json({ message: 'Land title not found.' });

    // Block writes on frozen (court-stayed) titles
    if (record.currentStatus === 'frozen') {
      return res.status(423).json({ message: 'This title is under a court freeze (Sursis). No modifications are permitted until the freeze is lifted.' });
    }

    const changeSummary = [];
    const editableFields = [
      'titleNumber', 'parcelNumber', 'folioNumber', 'division', 'landType',
      'ownerName', 'ownerNIN', 'alternateId', 'ownerNationality', 'ownerBirthDate', 'surfaceArea',
      'locationDescription', 'arrondissement', 'region', 'gpsLat', 'gpsLng',
      'landUseClassification', 'registrationDate', 'dateEstablished', 'dateDelivered',
      'currentStatus', 'acquisitionMode', 'ministerialDecreeReference',
      'technicalFileReference', 'stampDutyReference', 'parentCertificateId',
      'cancellationReference', 'cancellationDate',
      'boundaryDescription', 'boundaryCoordinates', 'layoutPlanUrl', 'areaToPartition',
      'imageUrl', 'htrValidated',
    ];

    coerceDateFields(req.body);

    const wasAlreadyValidated = record.htrValidated;

    for (const field of editableFields) {
      if (req.body[field] !== undefined) {
        changeSummary.push({ field, oldValue: record[field], newValue: req.body[field] });
        record[field] = req.body[field];
      }
    }

    // Separation of duties: the user who scanned/uploaded cannot also validate the HTR output
    const settingValidated = req.body.htrValidated === true || req.body.htrValidated === 'true';
    if (settingValidated && !wasAlreadyValidated && record.imageUrl) {
      if (String(record.createdBy) === String(req.user._id)) {
        return res.status(403).json({
          message: 'Separation of duties violation: the person who scanned this document cannot also validate it. Another staff member must review and validate.',
        });
      }
    }

    record.lastModifiedBy = req.user._id;
    if (isDirectApplicationIneligible(record.acquisitionMode, record.ownerBirthDate)) {
      return res.status(400).json({
        message: 'Direct applications are restricted for owners born after July 4, 1974. Use total or partial alienation instead.',
      });
    }

    if (req.body.rawHtrOutput) record.rawHtrOutput = req.body.rawHtrOutput;
    await record.save();

    await writeAuditLog({
      userId: req.user._id, action: 'UPDATE', documentType: 'land_title',
      documentId: String(record._id), changeSummary, ipAddress: getClientIp(req),
      description: `Updated land title ${record.titleNumber} (${changeSummary.length} field${changeSummary.length !== 1 ? 's' : ''} changed: ${changeSummary.map(c => c.field).join(', ')})`,
    });

    const statusChanged = changeSummary.find((c) => c.field === 'currentStatus');
    if (statusChanged) {
      await createNotification(
        req.user._id,
        'land_title_status',
        'Land Title Status Changed',
        `Title ${record.titleNumber} status changed from "${statusChanged.oldValue}" to "${statusChanged.newValue}".`,
        `/land-titles/${record._id}`
      );
    } else {
      await createNotification(
        req.user._id,
        'land_title_updated',
        'Land Title Updated',
        `Title ${record.titleNumber} for ${record.ownerName} was updated.`,
        `/land-titles/${record._id}`
      );
    }

    res.json(record.toDecryptedObject());
  } catch (err) {
    if (err.code === 11000) return res.status(409).json({ message: 'Title number or parcel number already exists.' });
    next(err);
  }
};

// ── POST /api/land-titles/:id/transfer ────────────────────────────────────────
const recordTransfer = async (req, res, next) => {
  const session = await mongoose.startSession();
  session.startTransaction();
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      await session.abortTransaction();
      session.endSession();
      return res.status(400).json({ message: 'Validation failed', errors: errors.array() });
    }

    const record = await LandTitle.findById(req.params.id).session(session);
    if (!record) {
      await session.abortTransaction();
      session.endSession();
      return res.status(404).json({ message: 'Land title not found.' });
    }

    // Block writes on frozen (court-stayed) titles
    if (record.currentStatus === 'frozen') {
      await session.abortTransaction();
      session.endSession();
      return res.status(423).json({ message: 'This title is under a court freeze (Sursis). No modifications are permitted until the freeze is lifted.' });
    }

    const {
      newOwnerName,
      newOwnerNIN,
      transferDate,
      transferType,
      abstractNumber,
      deedReference,
      notarialActReference,
      registrationOffice,
      folioReference,
      childTitleId,
      notes,
    } = req.body;
    const previousOwnerName = record.ownerName;
    const registryDeedReference = deedReference || notarialActReference || null;

    // Partial alienation records an abstract only — owner and NIN must not change
    if (transferType === 'partial_alienation' && newOwnerNIN) {
      await session.abortTransaction();
      session.endSession();
      return res.status(400).json({
        message: 'Partial alienation does not transfer ownership. Do not provide newOwnerNIN for partial alienation.',
      });
    }

    const [historyEntry] = await OwnershipHistory.create(
      [
        {
          titleId: record._id,
          previousOwnerName,
          newOwnerName,
          transferDate,
          transferType,
          abstractNumber: abstractNumber || null,
          deedReference: registryDeedReference,
          notarialActReference: registryDeedReference,
          registrationOffice: registrationOffice || null,
          folioReference: folioReference || null,
          childTitleId: childTitleId || null,
          notes: notes || null,
          recordedBy: req.user._id,
        },
      ],
      { session }
    );

    // Total alienation (and other full transfers) change the legal owner.
    // Partial alienation only records an abstract — owner stays the same.
    if (transferType !== 'partial_alienation') {
      record.ownerName = newOwnerName;
      if (newOwnerNIN) record.ownerNIN = newOwnerNIN;
    }
    record.lastModifiedBy = req.user._id;
    await record.save({ session });

    await session.commitTransaction();
    session.endSession();

    await writeAuditLog({
      userId: req.user._id, action: 'TRANSFER', documentType: 'land_title',
      documentId: String(record._id),
      changeSummary: [
        { field: 'ownerName', oldValue: previousOwnerName, newValue: newOwnerName },
        { field: 'transferType', oldValue: null, newValue: transferType },
        { field: 'abstractNumber', oldValue: null, newValue: abstractNumber || null },
      ],
      ipAddress: getClientIp(req),
      description: `Transferred ownership of title ${record.titleNumber} from "${previousOwnerName}" to "${newOwnerName}" (${transferType})`,
    });

    res.status(201).json({ record: record.toDecryptedObject(), historyEntry });
  } catch (err) {
    await session.abortTransaction();
    session.endSession();
    next(err);
  }
};

// ── GET /api/land-titles/:id/history ─────────────────────────────────────────
const getHistory = async (req, res, next) => {
  try {
    const record = await LandTitle.findById(req.params.id);
    if (!record) return res.status(404).json({ message: 'Land title not found.' });

    const history = await OwnershipHistory.find({ titleId: record._id })
      .sort({ transferDate: -1 })
      .populate('recordedBy', 'username fullName');

    res.json(history);
  } catch (err) {
    next(err);
  }
};

// ── DELETE /api/land-titles/:id ───────────────────────────────────────────────
const remove = async (req, res, next) => {
  try {
    const { confirmTitle } = req.body;
    const record = await LandTitle.findById(req.params.id);
    if (!record) return res.status(404).json({ message: 'Land title not found.' });

    // Block writes on frozen (court-stayed) titles
    if (record.currentStatus === 'frozen') {
      return res.status(423).json({ message: 'This title is under a court freeze (Sursis). No modifications are permitted until the freeze is lifted.' });
    }

    if (confirmTitle !== record.titleNumber) {
      return res.status(400).json({ message: 'Confirmation title number does not match.' });
    }

    await OwnershipHistory.deleteMany({ titleId: record._id });
    await record.deleteOne();

    await writeAuditLog({
      userId: req.user._id, action: 'DELETE', documentType: 'land_title',
      documentId: String(record._id),
      changeSummary: [{ field: 'parcelNumber', oldValue: record.parcelNumber, newValue: null }],
      ipAddress: getClientIp(req),
      description: `Deleted land title ${record.titleNumber} (owner: \"${record.ownerName}\", parcel: ${record.parcelNumber || 'N/A'})`,
    });

    await createNotification(
      req.user._id,
      'land_title_deleted',
      'Land Title Deleted',
      `Title ${record.titleNumber} (Parcel ${record.parcelNumber}) has been permanently deleted.`,
      null
    );

    res.json({ message: 'Land title and ownership history deleted.' });
  } catch (err) {
    next(err);
  }
};

// ── GET /api/land-titles/:id/pdf ──────────────────────────────────────────────
const getPDF = async (req, res, next) => {
  try {
    const record = await LandTitle.findById(req.params.id).populate('createdBy', 'fullName');
    if (!record) return res.status(404).json({ message: 'Land title not found.' });

    // Block PDF generation for HTR-sourced records that haven't been validated by a human
    if (record.imageUrl && !record.htrValidated) {
      return res.status(400).json({
        message: 'This record was created via HTR and has not been validated yet. Please review and validate the extracted data before generating a PDF.',
      });
    }

    const lang = req.query.lang || req.user?.preferredLanguage || 'en';
    const history = await OwnershipHistory.find({ titleId: record._id }).sort({ transferDate: 1 });
    const obj = record.toDecryptedObject();

    const formatDate = (d) => d ? new Date(d).toLocaleDateString(lang === 'fr' ? 'fr-FR' : 'en-GB') : '-';
    const formatLongDate = (d) => d
      ? new Date(d).toLocaleDateString(lang === 'fr' ? 'fr-FR' : 'en-GB', { day: 'numeric', month: 'long', year: 'numeric' })
      : '-';

    const historyHTML = history.map((h, i) => `
      <tr>
        <td>${i + 1}</td>
        <td>${h.previousOwnerName || (lang === 'fr' ? 'Enregistrement initial' : 'Initial registration')}</td>
        <td>${h.newOwnerName}</td>
        <td>${formatDate(h.transferDate)}</td>
        <td>${h.transferType}</td>
        <td>${h.abstractNumber || '-'}</td>
        <td>${h.deedReference || h.notarialActReference || '-'}</td>
      </tr>
    `).join('');
    const rawHtr = obj.rawHtrOutput || {};
    const division = obj.division || rawHtr.division || 'FAKO';
    const arrondissement = obj.arrondissement || rawHtr.arrondissement || 'TIKO';
    const folioNumber = obj.folioNumber || rawHtr.folioNumber || rawHtr.folio || '33';
    const volumeNumber = rawHtr.volumeNumber || rawHtr.volume || '12';
    const plotNumber = rawHtr.plotNumber || rawHtr.plot || obj.parcelNumber || '36';
    const applicationDate = formatLongDate(rawHtr.applicationDate || obj.registrationDate);
    const deliveredDate = formatLongDate(obj.dateDelivered || obj.registrationDate);
    const establishedDate = formatLongDate(obj.dateEstablished || obj.registrationDate);

    // Derived / HTR-sourced fields
    const registryCity    = rawHtr.registryCity || arrondissement;
    const landRegister    = rawHtr.landRegister || division;
    const referenceFileNumber = rawHtr.referenceFileNumber || obj.technicalFileReference || rawHtr.technicalFileReference || rawHtr.surveyPlanNumber || '-';
    const depositDate     = rawHtr.depositDate ? formatLongDate(new Date(rawHtr.depositDate)) : formatLongDate(obj.registrationDate);
    const visaDate        = rawHtr.visaDate ? formatLongDate(new Date(rawHtr.visaDate)) : deliveredDate;
    const legalBasis      = rawHtr.legalBasis || obj.ministerialDecreeReference || 'Article 9 of Decree N° 76/167 of April 1976';
    const ownerProfession = rawHtr.ownerProfession || rawHtr.profession || '—';
    const ownerAddress    = rawHtr.ownerAddress || rawHtr.address || '—';
    const northBoundary   = rawHtr.northBoundary || (rawHtr.northPlot ? `Landlord Plot N° ${rawHtr.northPlot}` : '—');
    const southBoundary   = rawHtr.southBoundary || (rawHtr.southPlot ? `Landlord Plot N° ${rawHtr.southPlot}` : '—');
    const eastBoundary    = rawHtr.eastBoundary  || (rawHtr.eastPlot  ? `Landlord Plot N° ${rawHtr.eastPlot}`  : '—');
    const westBoundary    = rawHtr.westBoundary  || (rawHtr.westPlot  ? `Landlord Plot N° ${rawHtr.westPlot}`  : '—');
    const northLength     = rawHtr.northLength || '—';
    const southLength     = rawHtr.southLength || '—';
    const occupiedSince   = rawHtr.occupiedSince || formatDate(obj.dateEstablished || obj.registrationDate);
    const regionalBulletin = rawHtr.regionalBulletin || '—';
    const signedAt        = rawHtr.signedAt || arrondissement;
    const registrarTitle  = rawHtr.registrarTitle || rawHtr.registrar || `The Divisional Registrar of Landed Property Right, ${arrondissement}`;
    const sectionNumber   = rawHtr.sectionNumber || '1';
    const natureOfProperty = rawHtr.natureOfProperty || obj.locationDescription;
    const ownerCivilStatus = rawHtr.ownerCivilStatus || rawHtr.civilStatus || '—';
    const surveyDate      = rawHtr.surveyDate ? formatLongDate(new Date(rawHtr.surveyDate)) : '—';
    const surveyDivision  = rawHtr.surveyDivision || `${division} Division`;
    const administrator   = rawHtr.administrator || rawHtr.surveyorName || rawHtr.surveyorName || '—';
    const scale           = rawHtr.scale || '1:500';
    const eastLength      = rawHtr.eastLength || '-';
    const westLength      = rawHtr.westLength || '-';
    const place           = rawHtr.place || arrondissement;
    const surveyPlanNumber = rawHtr.surveyPlanNumber || referenceFileNumber;
    const abstractText    = rawHtr.abstractText || `Following an application dated ${applicationDate}, reference file N° ${referenceFileNumber}, title number ${obj.titleNumber}, volume ${volumeNumber}, folio ${folioNumber}, ${obj.ownerName} is registered as proprietor of land situated at ${arrondissement}, ${division} Division, with an area of ${obj.surfaceArea} square metres and an estimated value of ${rawHtr.estimatedValue || '30,000,000'} Francs CFA.
The said land is bounded:
TO THE NORTH: ${northBoundary}
TO THE SOUTH: ${southBoundary}
TO THE EAST: ${eastBoundary}
TO THE WEST: ${westBoundary}`;

    const qrPayload = JSON.stringify({
      titleNumber: obj.titleNumber,
      parcelNumber: obj.parcelNumber || null,
      ownerName: obj.ownerName,
      registrationDate: obj.registrationDate,
      id: String(obj._id),
    });
    const qrCodeDataUri = await QRCode.toDataURL(qrPayload, { errorCorrectionLevel: 'M', width: 200 });

    const pdfUrl = await generatePDF('landTitle', {
      titleNumber: obj.titleNumber,
      QR_CODE: qrCodeDataUri,
      parcelNumber: obj.parcelNumber,
      folioNumber,
      volumeNumber,
      plotNumber,
      division,
      landType: obj.landType || '-',
      ownerName: obj.ownerName,
      ownerNIN: obj.ownerNIN,
      ownerBirthDate: formatDate(obj.ownerBirthDate),
      surfaceArea: obj.surfaceArea,
      locationDescription: obj.locationDescription,
      arrondissement,
      region: obj.region,
      gpsLat: obj.gpsLat || '-',
      gpsLng: obj.gpsLng || '-',
      landUseClassification: obj.landUseClassification,
      registrationDate: formatDate(obj.registrationDate),
      dateEstablished: establishedDate,
      dateDelivered: deliveredDate,
      applicationDate,
      currentStatus: obj.currentStatus,
      ownershipHistoryRows: historyHTML,
      createdBy: record.createdBy?.fullName || '-',
      technicalFileReference: obj.technicalFileReference || rawHtr.technicalFileReference || rawHtr.surveyPlanNumber || referenceFileNumber || 'TUB:2974',
      stampDutyReference: obj.stampDutyReference || rawHtr.stampDutyReference || '',
      estimatedValue: rawHtr.estimatedValue || '30,000,000',
      surveyorName: rawHtr.surveyorName || 'MOKA JOHNSON ELIVE',
      northPlot: rawHtr.northPlot || '34',
      westPlot: rawHtr.westPlot || '35',
      copyNumber: rawHtr.copyNumber || '377',
      birthPlace: rawHtr.birthPlace || 'BAMUNKA',
      // new fields for 4-page template
      registryCity,
      landRegister,
      depositDate,
      visaDate,
      referenceFileNumber,
      legalBasis,
      ownerProfession,
      ownerAddress,
      northBoundary,
      southBoundary,
      eastBoundary,
      westBoundary,
      northLength,
      southLength,
      eastLength,
      westLength,
      occupiedSince,
      regionalBulletin,
      signedAt,
      registrarTitle,
      sectionNumber,
      natureOfProperty,
      ownerCivilStatus,
      surveyDate,
      abstractText,
      surveyDivision,
      administrator,
      scale,
      place,
      surveyPlanNumber,
    }, obj.titleNumber, lang);

    record.pdfUrl = pdfUrl;
    await record.save();

    await writeAuditLog({
      userId: req.user._id,
      action: 'CERTIFICATE_OF_OWNERSHIP_ISSUED',
      documentType: 'land_title',
      documentId: String(record._id),
      changeSummary: [{ field: 'pdfUrl', oldValue: null, newValue: pdfUrl }],
      ipAddress: getClientIp(req),
    });

    res.json({ pdfUrl });
  } catch (err) {
    next(err);
  }
};

// ── GET /api/land-titles/export ───────────────────────────────────────────────
const exportCSV = async (req, res, next) => {
  try {
    const { status, arrondissement, landType, dateFrom, dateTo } = req.query;
    const filter = {};
    if (status) filter.currentStatus = status;
    if (arrondissement) filter.arrondissement = { $regex: arrondissement, $options: 'i' };
    if (landType) filter.landType = landType;
    if (dateFrom || dateTo) {
      filter.registrationDate = {};
      if (dateFrom) filter.registrationDate.$gte = new Date(dateFrom);
      if (dateTo) filter.registrationDate.$lte = new Date(dateTo);
    }

    const records = await LandTitle.find(filter).sort({ createdAt: -1 }).lean();

    const csvStringifier = createObjectCsvStringifier({
      header: [
        { id: 'titleNumber', title: 'Title Number' },
        { id: 'parcelNumber', title: 'Parcel Number' },
        { id: 'folioNumber', title: 'Folio Number' },
        { id: 'ownerName', title: 'Owner Name' },
        { id: 'ownerNIN', title: 'Owner NIN' },
        { id: 'alternateId', title: 'Alternate ID' },
        { id: 'ownerNationality', title: 'Nationality' },
        { id: 'ownerBirthDate', title: 'Date of Birth' },
        { id: 'surfaceArea', title: 'Surface Area (m²)' },
        { id: 'locationDescription', title: 'Location' },
        { id: 'arrondissement', title: 'Arrondissement' },
        { id: 'region', title: 'Region' },
        { id: 'division', title: 'Division' },
        { id: 'landType', title: 'Land Type' },
        { id: 'landUseClassification', title: 'Land Use' },
        { id: 'acquisitionMode', title: 'Acquisition Mode' },
        { id: 'currentStatus', title: 'Status' },
        { id: 'registrationDate', title: 'Registration Date' },
        { id: 'boundaryDescription', title: 'Boundary Description' },
        { id: 'ministerialDecreeReference', title: 'Ministerial Decree Ref' },
        { id: 'createdAt', title: 'Created At' },
      ],
    });

    const { decrypt } = require('../utils/encryption');
    const rows = records.map((r) => {
      let nin = r.ownerNIN || '';
      try { if (nin) nin = decrypt(nin); } catch { nin = ''; }
      return {
        titleNumber: r.titleNumber || '',
        parcelNumber: r.parcelNumber || '',
        folioNumber: r.folioNumber || '',
        ownerName: r.ownerName || '',
        ownerNIN: nin,
        alternateId: r.alternateId || '',
        ownerNationality: r.ownerNationality || '',
        ownerBirthDate: r.ownerBirthDate ? new Date(r.ownerBirthDate).toISOString().split('T')[0] : '',
        surfaceArea: r.surfaceArea || '',
        locationDescription: r.locationDescription || '',
        arrondissement: r.arrondissement || '',
        region: r.region || '',
        division: r.division || '',
        landType: r.landType || '',
        landUseClassification: r.landUseClassification || '',
        acquisitionMode: r.acquisitionMode || '',
        currentStatus: r.currentStatus || '',
        registrationDate: r.registrationDate ? new Date(r.registrationDate).toISOString().split('T')[0] : '',
        boundaryDescription: r.boundaryDescription || '',
        ministerialDecreeReference: r.ministerialDecreeReference || '',
        createdAt: r.createdAt ? new Date(r.createdAt).toISOString() : '',
      };
    });

    await writeAuditLog({
      userId: req.user._id,
      action: 'EXPORT',
      documentType: 'land_title',
      ipAddress: getClientIp(req),
    });

    const dateLabel = new Date().toISOString().split('T')[0];
    const csv = csvStringifier.getHeaderString() + csvStringifier.stringifyRecords(rows);
    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', `attachment; filename="land_titles_${dateLabel}.csv"`);
    res.send(csv);
  } catch (err) {
    next(err);
  }
};

// ── GET /api/land-titles/:id/application-pdf ─────────────────────────────────
// Generates Doc 1 — Demande de Titre Foncier / Application for Land Certificate
const generateApplicationPDF = async (req, res, next) => {
  try {
    const record = await LandTitle.findById(req.params.id);
    if (!record) return res.status(404).json({ message: 'Land title not found.' });

    const dec = record.toDecryptedObject();
    const lang = req.query.lang || 'en';
    const locale = lang === 'fr' ? 'fr-FR' : 'en-GB';

    const formatDate = (d) => d
      ? new Date(d).toLocaleDateString(locale, { day: '2-digit', month: '2-digit', year: 'numeric' })
      : '';

    const qrPayload = JSON.stringify({ titleNumber: record.titleNumber, id: String(record._id), type: 'application_form' });
    const qrCodeDataUri = await QRCode.toDataURL(qrPayload, { errorCorrectionLevel: 'M', width: 180 });

    // Pre-render joint owners table rows (simple token replacement, no Handlebars)
    const jointOwnerRows = (() => {
      const owners = record.jointOwners || [];
      const filledRows = owners.map((name, i) =>
        `<tr><td class="jo-num">${i + 1}. —</td><td class="jo-name">${name}</td><td class="jo-sig"></td></tr>`
      ).join('');
      const emptyCount = Math.max(0, 7 - owners.length);
      const emptyRows = Array.from({ length: emptyCount }, (_, i) =>
        `<tr><td class="jo-num">${owners.length + i + 1}. —</td><td class="jo-name"></td><td class="jo-sig"></td></tr>`
      ).join('');
      return filledRows + emptyRows;
    })();

    const pdfUrl = await generatePDF('demandeTitreFoncier', {
      lang,
      ownerName: record.ownerName,
      fatherName: record.fatherName || '',
      motherName: record.motherName || '',
      ownerNationality: record.ownerNationality || '',
      ownerBirthDate: formatDate(record.ownerBirthDate),
      birthPlace: record.birthPlace || '',
      occupation: record.occupation || '',
      domicile: record.domicile || '',
      ownerAddress: record.ownerAddress || '',
      maritalStatus: record.maritalStatus || '',
      matrimonialSystem: record.matrimonialSystem || '',
      arrondissement: record.arrondissement || '',
      division: record.division || '',
      boundaryNorth: '',
      boundaryEast: '',
      boundaryWest: '',
      boundarySouth: '',
      existingDevelopments: record.existingDevelopments || '',
      investmentValueA: record.investmentValueExisting ? record.investmentValueExisting.toLocaleString() : '',
      investmentValueB: record.investmentValueProposed ? record.investmentValueProposed.toLocaleString() : '',
      otherPersonsOnLand: record.otherPersonsOnLand || '',
      equalRights: record.equalRights || '',
      occupationMode: lang === 'fr' ? 'Occupé' : 'Occupied',
      jointOwnerRows,
      QR_CODE: qrCodeDataUri,
      generatedAt: new Date().toLocaleString(locale),
    }, `application-${record.titleNumber}`, lang);

    await writeAuditLog({
      userId: req.user._id,
      action: 'EXPORT',
      documentType: 'land_title',
      documentId: String(record._id),
      changeSummary: [{ field: 'applicationPDF', oldValue: null, newValue: pdfUrl }],
      ipAddress: getClientIp(req),
    });

    res.json({ pdfUrl });
  } catch (err) {
    next(err);
  }
};

// ── POST /api/land-titles/:id/reject ──────────────────────────────────────────
const reject = async (req, res, next) => {
  try {
    const record = await LandTitle.findById(req.params.id);
    if (!record) return res.status(404).json({ message: 'Land title not found.' });

    const { reason } = req.body;
    if (!reason || !reason.trim()) {
      return res.status(400).json({ message: 'A rejection reason is required.' });
    }

    // Separation of duties: the scanner cannot reject their own submission either
    if (String(record.createdBy) === String(req.user._id)) {
      return res.status(403).json({
        message: 'Separation of duties violation: the person who scanned this document cannot also reject it.',
      });
    }

    record.htrValidated = false;
    record.currentStatus = 'rejected';
    record.rejectionReason = reason.trim();
    record.rejectedBy = req.user._id;
    record.rejectedAt = new Date();
    record.lastModifiedBy = req.user._id;
    await record.save();

    await writeAuditLog({
      userId: req.user._id, action: 'REJECT', documentType: 'land_title',
      documentId: String(record._id),
      changeSummary: [{ field: 'currentStatus', oldValue: 'active', newValue: 'rejected' }],
      ipAddress: getClientIp(req),
      description: `Rejected land title ${record.titleNumber}: ${reason.trim()}`,
    });

    // Notify the original scanner about the rejection
    if (record.createdBy) {
      await createNotification(
        record.createdBy,
        'land_title_rejected',
        'Land Title Rejected',
        `Title ${record.titleNumber} was rejected: ${reason.trim()}`,
        `/land-titles/${record._id}`
      );
    }

    res.json({ message: 'Record rejected.', record: record.toDecryptedObject() });
  } catch (err) {
    next(err);
  }
};

module.exports = { search, getOne, create, update, recordTransfer, getHistory, remove, getPDF, exportCSV, generateApplicationPDF, reject };
