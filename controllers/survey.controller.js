const QRCode = require('qrcode');
const LandTitle = require('../models/LandTitleDeclaration');
const WorkflowTask = require('../models/WorkflowTask');
const { writeAuditLog, getClientIp } = require('../middleware/audit');
const { generatePDF } = require('../services/pdf.service');
const { createNotification } = require('../utils/createNotification');

// ── POST /api/land-titles/:id/survey-report ───────────────────────────────────
// Generates a Procès-Verbal de Bornage PDF from the boundary coordinate data
// stored on a WorkflowTask. Sets the title status to "surveyed" on success.
const generateSurveyReport = async (req, res, next) => {
  try {
    const record = await LandTitle.findById(req.params.id);
    if (!record) return res.status(404).json({ message: 'Land title not found.' });

    const {
      taskId,
      surveyorName,
      surveyDate,
      boundaryCoordinates = [],
      boundaryDescription,
      partiesPresent = 'were present',
      complaintStatus = 'none',
      complaintNotes,
      registrarTitle,
      lang = 'en',
    } = req.body;

    // Resolve the associated WorkflowTask if provided
    let task = null;
    if (taskId) {
      task = await WorkflowTask.findOne({ _id: taskId, titleId: record._id });
      if (!task) return res.status(404).json({ message: 'Survey task not found for this title.' });
    }

    const locale = lang === 'fr' ? 'fr-FR' : 'en-GB';
    const formatDate = (d) => d
      ? new Date(d).toLocaleDateString(locale, { day: 'numeric', month: 'long', year: 'numeric' })
      : '—';

    const parseDateParts = (d) => {
      if (!d) return { surveyYear: '', surveyDay: '', surveyMonth: '' };
      const dt = new Date(d);
      return {
        surveyYear: dt.getFullYear().toString(),
        surveyDay: dt.getDate().toString(),
        surveyMonth: dt.toLocaleDateString(locale, { month: 'long' }),
      };
    };

    // Convert m² to ha / a / ca for official form notation
    const toHaACa = (sqm) => {
      const total = Math.round(Number(sqm) || 0);
      const ha = Math.floor(total / 10000);
      const a = Math.floor((total % 10000) / 100);
      const ca = total % 100;
      return { surfaceHa: ha || '', surfaceA: a || '', surfaceCa: ca || '' };
    };

    // Build boundary rows HTML for the template table
    const coords = boundaryCoordinates.length > 0 ? boundaryCoordinates : (record.boundaryCoordinates || []);
    const boundaryRows = coords.length > 0
      ? coords.map((c) => `
          <tr>
            <td>${c.fromBeacon || '—'}</td>
            <td>${c.bearing != null ? c.bearing : '—'}</td>
            <td>${c.distance != null ? c.distance : '—'}</td>
            <td>${c.toBeacon || '—'}</td>
            <td>${c.x != null ? c.x : '—'}</td>
            <td>${c.y != null ? c.y : '—'}</td>
            <td>${c.remarks || '—'}</td>
          </tr>`).join('')
      : '<tr><td colspan="7" style="text-align:center;font-style:italic;">No coordinates recorded</td></tr>';

    const qrPayload = JSON.stringify({ titleNumber: record.titleNumber, id: String(record._id), type: 'survey_report' });
    const qrCodeDataUri = await QRCode.toDataURL(qrPayload, { errorCorrectionLevel: 'M', width: 200 });

    const complaintBoxClass = complaintStatus === 'none' ? 'none' : '';
    const complaintLabel = {
      none: lang === 'fr' ? 'Aucune plainte enregistrée. Rapport clôturé définitivement.' : 'No complaints recorded. Report closed definitively.',
      error_discovered: lang === 'fr' ? 'Erreur de limite découverte.' : 'Boundary error discovered.',
      contestation_raised: lang === 'fr' ? 'Contestation soulevée. Le titre est suspendu.' : 'Contestation raised. Title is suspended pending resolution.',
    };

    const dateParts = parseDateParts(surveyDate || task?.surveyDate);
    const areaParts = toHaACa(record.surfaceArea);

    const pdfUrl = await generatePDF('surveyReport', {
      lang,
      titleNumber: record.titleNumber,
      parcelNumber: record.parcelNumber || '—',
      taskType: task?.taskType || req.body.taskType || '—',
      applicationReference: task?._id?.toString() || '—',
      surveyDate: formatDate(surveyDate || task?.surveyDate),
      ...dateParts,
      surveyorName: surveyorName || task?.surveyorName || '—',
      ownerName: record.ownerName,
      locationDescription: record.locationDescription || '—',
      arrondissement: record.arrondissement || '—',
      division: record.division || '—',
      region: record.region || '—',
      surfaceArea: record.surfaceArea || '—',
      ...areaParts,
      landUseClassification: record.landUseClassification || '—',
      boundaryDescription: boundaryDescription || record.boundaryDescription || '—',
      boundaryRows,
      partiesPresent,
      complaintStatus: complaintLabel[complaintStatus] || complaintStatus,
      complaintNotes: complaintNotes || (complaintStatus === 'none' ? '' : '—'),
      complaintBoxClass,
      registrarTitle: registrarTitle || `The Divisional Registrar of Landed Property Right, ${record.arrondissement}`,
      QR_CODE: qrCodeDataUri,
      generatedAt: new Date().toLocaleString(lang === 'fr' ? 'fr-FR' : 'en-GB'),
    }, `survey-report-${record.titleNumber}`, lang);

    // Persist coordinates back onto the title and task
    if (coords.length > 0) record.boundaryCoordinates = coords;
    if (boundaryDescription) record.boundaryDescription = boundaryDescription;

    // Handle complaint — lock title and write audit entry
    if (complaintStatus !== 'none') {
      record.currentStatus = 'under_investigation';

      await writeAuditLog({
        userId: req.user._id,
        action: 'SURVEY_COMPLAINT',
        documentType: 'land_title',
        documentId: String(record._id),
        changeSummary: [
          { field: 'complaintStatus', oldValue: null, newValue: complaintStatus },
          { field: 'complaintNotes', oldValue: null, newValue: complaintNotes || null },
        ],
        ipAddress: getClientIp(req),
      });

      // Notify admin that a complaint has locked this title
      await createNotification(
        req.user._id,
        'land_title_status',
        'Survey Complaint Recorded',
        `A ${complaintStatus.replace('_', ' ')} was recorded on title ${record.titleNumber}. The title is now under investigation.`,
        `/land-titles/${record._id}`
      );
    } else {
      // No complaint — mark as surveyed
      record.currentStatus = 'surveyed';
    }

    record.pdfUrl = pdfUrl;
    await record.save();

    // Update the WorkflowTask if present
    if (task) {
      task.surveyReportUrl = pdfUrl;
      task.status = complaintStatus !== 'none' ? 'completed' : 'completed';
      task.complaintStatus = complaintStatus;
      task.complaintNotes = complaintNotes || null;
      task.boundaryCoordinates = coords;
      task.surveyorName = surveyorName || task.surveyorName;
      task.surveyDate = surveyDate ? new Date(surveyDate) : task.surveyDate;
      task.completedDate = new Date();
      await task.save();
    }

    await writeAuditLog({
      userId: req.user._id,
      action: 'CREATE',
      documentType: 'land_title',
      documentId: String(record._id),
      changeSummary: [{ field: 'surveyReportUrl', oldValue: null, newValue: pdfUrl }],
      ipAddress: getClientIp(req),
    });

    res.json({ pdfUrl, status: record.currentStatus });
  } catch (err) {
    next(err);
  }
};

module.exports = { generateSurveyReport };
