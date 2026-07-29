const { GoogleGenerativeAI } = require('@google/generative-ai');

const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);

// ── Retry / fallback helpers ───────────────────────────────────────────────────
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Models tried in order. Override with GEMINI_MODELS=gemini-2.5-flash,gemini-1.5-flash
const FALLBACK_MODELS = (process.env.GEMINI_MODELS || 'gemini-2.5-flash,gemini-1.5-flash')
  .split(',')
  .map((modelName) => modelName.trim())
  .filter(Boolean);

const MAX_ATTEMPTS_PER_MODEL = Number(process.env.GEMINI_RETRY_ATTEMPTS || 2);
const BASE_RETRY_DELAY_MS = Number(process.env.GEMINI_RETRY_DELAY_MS || 1500);

const isQuotaError = (err) =>
  err.message?.includes('429') || err.message?.includes('quota') || err.message?.includes('RESOURCE_EXHAUSTED');

const isTransientError = (err) =>
  err.message?.includes('503') ||
  err.message?.includes('overloaded') ||
  err.message?.includes('Service Unavailable') ||
  err.message?.includes('timeout');

/**
 * Retries fn on transient (503/overload/timeout) errors only.
 * Quota (429) errors are NOT retried here — they trigger model fallback instead.
 */
const withRetry = async (fn, maxAttempts = MAX_ATTEMPTS_PER_MODEL, baseDelayMs = BASE_RETRY_DELAY_MS) => {
  let lastErr;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (isQuotaError(err)) throw err; // let the caller handle quota errors
      if (!isTransientError(err) || attempt === maxAttempts) throw err;
      const delay = baseDelayMs * Math.pow(2, attempt - 1);
      console.warn(`Gemini attempt ${attempt} failed (${err.message}). Retrying in ${delay}ms...`);
      await sleep(delay);
    }
  }
  throw lastErr;
};

/**
 * True for errors caused by the responseSchema itself being rejected or too
 * complex for Gemini's constrained-decoding solver (as opposed to a genuine
 * model/network/auth failure) — these should fall back to plain prompting
 * rather than being treated as a hard failure.
 */
const isSchemaError = (err) =>
  err.status === 400 ||
  err.message?.includes('responseSchema') ||
  err.message?.includes('INVALID_ARGUMENT') ||
  err.message?.toLowerCase().includes('schema');

/**
 * Returns true for errors that indicate the model itself is unavailable
 * (not found, permission denied, deprecated, etc.) so we can try the next one.
 */
const isModelUnavailableError = (err) =>
  err.message?.includes('not found') ||
  err.message?.includes('does not exist') ||
  err.message?.includes('MODEL_NOT_FOUND') ||
  err.message?.includes('PERMISSION_DENIED') ||
  err.message?.includes('403') ||
  err.message?.includes('404') ||
  (err.message?.includes('400') && err.message?.toLowerCase().includes('model'));

/**
 * Tries buildFn with each model in FALLBACK_MODELS in sequence.
 * Falls back to the next model on quota (429), model-unavailability, or
 * transient service overload after this model's retry budget is exhausted.
 * buildFn receives the GenerativeModel instance.
 */
const withModelFallback = async (buildFn) => {
  let lastErr;
  for (const [index, modelName] of FALLBACK_MODELS.entries()) {
    try {
      const model = genAI.getGenerativeModel({ model: modelName });
      return await withRetry(() => buildFn(model));
    } catch (err) {
      lastErr = err;
      const shouldFallback = isQuotaError(err) || isModelUnavailableError(err) || isTransientError(err);
      const canTryNextModel = index < FALLBACK_MODELS.length - 1;

      if (!shouldFallback || !canTryNextModel) throw err;

      console.warn(`Model "${modelName}" failed (${err.message}). Trying next Gemini model...`);
    }
  }
  throw lastErr;
};

// ── JSON parse helper — strips fences, then falls back to extracting first {...} block ──
const parseJSON = (raw) => {
  // 1. Try stripping markdown fences
  let cleaned = raw.trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '')
    .trim();
  try {
    return JSON.parse(cleaned);
  } catch { /* fall through */ }

  // 2. Try extracting the first complete JSON object from anywhere in the string
  const match = raw.match(/\{[\s\S]*\}/);
  if (match) {
    try {
      return JSON.parse(match[0]);
    } catch { /* fall through */ }
  }

  throw new Error(`Model returned non-JSON: ${raw.substring(0, 300)}`);
};

// ── DOCUMENT CLASSIFIER PROMPT ─────────────────────────────────────────────────
const CLASSIFIER_PROMPT = `You are an expert at identifying official Cameroonian government land documents.

Examine this document image carefully and classify it.

A LAND CERTIFICATE (land_title) has ALL or MOST of these characteristics:
- Printed on PINK or light red paper (the most distinctive feature)
- Has "TITRE FONCIER" or "LAND CERTIFICATE" printed as a header
- Contains bilingual text in both French and English
- Has pre-printed field labels such as: N° Titre Foncier, Volume, Folio, Division, Arrondissement, Région, Nom du Propriétaire / Owner's Name, Superficie / Area, Valeur / Value
- Has handwritten or stamped values filled in by a registry officer
- May contain sections: "Bordereau Analytique / Abstract", "Premier Feuillet", boundary descriptions (Nord/North, Sud/South, Est/East, Ouest/West)
- Issued by the Cameroonian land registry (Conservation Foncière)

Classify as "unknown" ONLY if:
- It is clearly a different, identifiable document type (ID card, birth certificate, receipt, contract, ordinary photo, etc.)
- It is a blank page or a non-document image (e.g. a photo of a person, a wall, a random object)
- There is genuinely NO discernible land-certificate characteristic anywhere in the image (no pink/reddish tone, no bilingual layout, no stamps, no dotted underlines)

Do NOT classify as "unknown" just because the image is blurry, dark, tilted, or hard to read. If you can still make out ANY land-certificate characteristics — a pink/reddish paper tone, bilingual French/English layout, official stamps or seals, dotted underlines for handwritten values — classify it as "land_title" with reduced confidence and set documentCondition to "poor". A human verifier reviews every extracted field regardless of confidence (this system never auto-approves), so it is always better to attempt extraction on a poor-quality land certificate than to reject it outright.

Return ONLY this JSON object:
{
  "documentType": "land_title" | "unknown",
  "confidence": <number 0.0 to 1.0>,
  "language": "french" | "english" | "bilingual" | "unknown",
  "documentCondition": "good" | "fair" | "poor",
  "reasoning": "<one sentence: what you saw that led to this classification>"
}

Rules:
- Be strict about DOCUMENT TYPE (pink paper + land title structure), but lenient about IMAGE QUALITY. Poor lighting/focus/angle should lower confidence and set documentCondition:"poor" — it should NOT by itself force "unknown".
- confidence 0.9-1.0: unmistakably a land certificate, clearly legible
- confidence 0.6-0.89: likely a land certificate but some features unclear or image quality is reduced
- confidence 0.3-0.59: hard to read, but visible cues (pink tone, layout, stamps) suggest it is probably a land certificate — still classify as "land_title", documentCondition "poor"
- confidence below 0.3: no discernible land-certificate characteristics at all, or clearly a different kind of document — classify as "unknown"
- Return ONLY valid JSON. No explanation, no markdown, no code block.`;

const LAND_TITLE_JSON_SHAPE = `{
  "titleNumber": { "value": "string or null", "confidence": 0.0-1.0 },
  "registryCity": { "value": "string or null", "confidence": 0.0-1.0 },
  "landRegister": { "value": "string or null", "confidence": 0.0-1.0 },
  "volumeNumber": { "value": "string or null", "confidence": 0.0-1.0 },
  "folioNumber": { "value": "string or null", "confidence": 0.0-1.0 },
  "copyNumber": { "value": "string or null", "confidence": 0.0-1.0 },
  "depositDate": { "value": "date string exactly as written or null", "confidence": 0.0-1.0 },
  "applicationDate": { "value": "date string exactly as written or null", "confidence": 0.0-1.0 },
  "referenceFileNumber": { "value": "string or null", "confidence": 0.0-1.0 },
  "visaDate": { "value": "date string exactly as written or null", "confidence": 0.0-1.0 },
  "parcelNumber": { "value": "string or null", "confidence": 0.0-1.0 },
  "plotNumber": { "value": "string or null", "confidence": 0.0-1.0 },
  "division": { "value": "string or null", "confidence": 0.0-1.0 },
  "arrondissement": { "value": "string or null", "confidence": 0.0-1.0 },
  "region": { "value": "string or null", "confidence": 0.0-1.0 },
  "place": { "value": "string or null", "confidence": 0.0-1.0 },
  "landType": { "value": "state|national|communal or null", "confidence": 0.0-1.0 },
  "ownerName": { "value": "string or null", "confidence": 0.0-1.0 },
  "ownerNIN": { "value": "string or null", "confidence": 0.0-1.0 },
  "ownerBirthDate": { "value": "date string exactly as written or null", "confidence": 0.0-1.0 },
  "birthPlace": { "value": "string or null", "confidence": 0.0-1.0 },
  "ownerProfession": { "value": "string or null", "confidence": 0.0-1.0 },
  "ownerAddress": { "value": "string or null", "confidence": 0.0-1.0 },
  "ownerCivilStatus": { "value": "string or null", "confidence": 0.0-1.0 },
  "surfaceArea": { "value": "number or null", "confidence": 0.0-1.0 },
  "estimatedValue": { "value": "string or null", "confidence": 0.0-1.0 },
  "locationDescription": { "value": "string or null", "confidence": 0.0-1.0 },
  "natureOfProperty": { "value": "string or null", "confidence": 0.0-1.0 },
  "northBoundary": { "value": "string or null", "confidence": 0.0-1.0 },
  "southBoundary": { "value": "string or null", "confidence": 0.0-1.0 },
  "eastBoundary": { "value": "string or null", "confidence": 0.0-1.0 },
  "westBoundary": { "value": "string or null", "confidence": 0.0-1.0 },
  "northLength": { "value": "string or null", "confidence": 0.0-1.0 },
  "southLength": { "value": "string or null", "confidence": 0.0-1.0 },
  "eastLength": { "value": "string or null", "confidence": 0.0-1.0 },
  "westLength": { "value": "string or null", "confidence": 0.0-1.0 },
  "landUseClassification": { "value": "residential|commercial|agricultural|mixed or null", "confidence": 0.0-1.0 },
  "registrationDate": { "value": "date string exactly as written or null", "confidence": 0.0-1.0 },
  "dateEstablished": { "value": "date string exactly as written or null", "confidence": 0.0-1.0 },
  "dateDelivered": { "value": "date string exactly as written or null", "confidence": 0.0-1.0 },
  "occupiedSince": { "value": "date string exactly as written or null", "confidence": 0.0-1.0 },
  "legalBasis": { "value": "string or null", "confidence": 0.0-1.0 },
  "ministerialDecreeReference": { "value": "string or null", "confidence": 0.0-1.0 },
  "technicalFileReference": { "value": "string or null", "confidence": 0.0-1.0 },
  "stampDutyReference": { "value": "string or null", "confidence": 0.0-1.0 },
  "surveyPlanNumber": { "value": "string or null", "confidence": 0.0-1.0 },
  "surveyorName": { "value": "string or null", "confidence": 0.0-1.0 },
  "surveyDate": { "value": "date string exactly as written or null", "confidence": 0.0-1.0 },
  "abstractText": { "value": "string or null", "confidence": 0.0-1.0 },
  "regionalBulletin": { "value": "string or null", "confidence": 0.0-1.0 },
  "signedAt": { "value": "string or null", "confidence": 0.0-1.0 },
  "registrarTitle": { "value": "string or null", "confidence": 0.0-1.0 },
  "sectionNumber": { "value": "string or null", "confidence": 0.0-1.0 },
  "scale": { "value": "string or null", "confidence": 0.0-1.0 },
  "administrator": { "value": "string or null", "confidence": 0.0-1.0 },
  "abstractNumber": { "value": "string or null", "confidence": 0.0-1.0 },
  "deedReference": { "value": "string or null", "confidence": 0.0-1.0 },
  "gpsLat": { "value": "number or null", "confidence": 0.0-1.0 },
  "gpsLng": { "value": "number or null", "confidence": 0.0-1.0 }
}`;

const LAND_TITLE_PROMPT = `You are a specialized OCR and Handwritten Text Recognition (HTR) model for official Cameroonian land title documents (Titres Fonciers / Land Certificates).

These documents are printed on PINK paper with bilingual (French/English) pre-printed labels. Registry officers fill in values by hand, typewriter, or rubber stamp.

EXTRACTION RULES — follow strictly:
1. Read ONLY the handwritten, typed, or stamped values next to each label. NEVER copy the pre-printed label text itself.
2. Preserve every character exactly: spelling, capitalisation, accents, punctuation, leading zeros.
3. For any field that is blank, crossed out, or illegible → set value to null and confidence to 0.
4. NEVER guess, infer, or hallucinate a value. If you cannot read it clearly, set null.
5. Dates: preserve exactly as written (e.g. "15 Mars 2010", "15/03/2010", "March 15 2010").
6. Numbers: return exact digits with all leading zeros (e.g. "00423", not "423").
7. Names: copy exactly including all accents and capitalisation.
8. Confidence: 1.0 = clearly legible, 0.7 = mostly legible with minor uncertainty, 0.4 = partially illegible, 0.0 = blank or cannot read.

WHERE TO FIND EACH FIELD ON THE DOCUMENT:
- titleNumber → next to "Titre Foncier N°" or "Land Certificate No." (usually top of cover page)
- registryCity → city name near the registry office header (e.g. "Yaoundé", "Douala")
- landRegister → "Registre Foncier" or "Land Register" label
- volumeNumber → "Volume N°" or "Vol."
- folioNumber → "Folio N°"
- copyNumber → "Copie N°" or "Copy No."
- depositDate → "Date de Dépôt" or "Deposit Date"
- applicationDate → "Date de la Demande" or "Application Date"
- referenceFileNumber → "N° du Dossier" or "File Reference No."
- visaDate → "Date du Visa" or "Visa Date" (stamped date)
- parcelNumber → "N° de la Parcelle" or "Parcel No."
- plotNumber → "N° du Lot" or "Plot No." (often on site plan page)
- division → "Département" or "Division"
- arrondissement → "Arrondissement"
- region → "Région" or "Region"
- place → "Lieu-dit" or "Place/Locality"
- landType → type of land domain: map "Domaine de l'Etat"→"state", "Domaine National"→"national", "Communautaire"→"communal"
- ownerName → "Nom du Propriétaire" or "Owner's Name" — full name exactly as written
- ownerNIN → "NIN" or national ID number next to owner details
- ownerBirthDate → "Date de Naissance" or "Date of Birth"
- birthPlace → "Lieu de Naissance" or "Place of Birth"
- ownerProfession → "Profession"
- ownerAddress → "Adresse" or "Address"
- ownerCivilStatus → "Situation de Famille" or "Civil Status" (e.g. "Marié(e)", "Célibataire")
- surfaceArea → "Superficie" or "Area" — digits only, strip "m²", "ha", "m2"
- estimatedValue → "Valeur" or "Value" — include currency if written (e.g. "2 500 000 FCFA")
- locationDescription → "Désignation" or descriptive location paragraph
- natureOfProperty → "Nature de la Propriété" or property type description
- northBoundary → boundary description after "Nord" or "North"
- southBoundary → boundary description after "Sud" or "South"
- eastBoundary → boundary description after "Est" or "East"
- westBoundary → boundary description after "Ouest" or "West"
- northLength, southLength, eastLength, westLength → dimension values (metres) next to each boundary
- landUseClassification → map to: "residential" | "commercial" | "agricultural" | "mixed" based on described use
- registrationDate → "Date d'Enregistrement" or "Registration Date"
- dateEstablished → "Date d'Etablissement" or "Date Established"
- dateDelivered → "Date de Délivrance" or "Date Delivered"
- occupiedSince → "Occupé depuis" or "Occupied since"
- legalBasis → legal text or decree reference establishing the title
- ministerialDecreeReference → "Arrêté Ministériel N°" or ministerial decree number
- technicalFileReference → "Dossier Technique N°" or technical file number
- stampDutyReference → "Enregistrement et Timbre" or stamp duty number and date
- surveyPlanNumber → "Plan de Bornage N°" or "Survey Plan No." (cadastral plan)
- surveyorName → name of the surveyor (Géomètre)
- surveyDate → date of survey / bornage
- abstractText → copy the COMPLETE paragraph in the "Bordereau Analytique / Abstract of the Certificate" box verbatim, word for word
- regionalBulletin → "Bulletin Régional" publication reference
- signedAt → city where signed (e.g. "Fait à Yaoundé")
- registrarTitle → title/signature of the registrar (e.g. "Le Conservateur Foncier")
- sectionNumber → "Section N°" if present
- scale → scale on site plan (e.g. "1/2000", "1/500")
- administrator → name of signing administrator
- abstractNumber → transfer entry number in abstract section
- deedReference → "Acte de Conveyance" or deed reference if a transfer occurred
- gpsLat, gpsLng → GPS decimal coordinates if printed or stamped

Return EXACTLY this JSON structure (no other text, no markdown):
${LAND_TITLE_JSON_SHAPE}`;

const LAND_TITLE_MULTIPAGE_PROMPT = `You are a specialized OCR and Handwritten Text Recognition (HTR) model for official Cameroonian land title documents (Titres Fonciers / Land Certificates).

You are receiving MULTIPLE IMAGES that are pages of ONE land certificate file. Treat all pages together as a single document. Combine information across pages into ONE final extracted record. If the same field appears on multiple pages, use the most legible and complete version.

EXTRACTION RULES — follow strictly:
1. Read ONLY handwritten, typed, or stamped values. NEVER copy pre-printed label text.
2. Preserve every character exactly: spelling, capitalisation, accents, punctuation, leading zeros.
3. Blank, crossed-out, or illegible fields → value: null, confidence: 0.
4. NEVER guess or hallucinate. If unclear, set null.
5. Dates: preserve exactly as written.
6. Numbers: exact digits with all leading zeros.
7. Confidence: 1.0 = clearly legible, 0.7 = mostly legible, 0.4 = partially illegible, 0.0 = blank.

PAGE-BY-PAGE GUIDE — where to find fields:
- COVER (pink): titleNumber, registryCity, landRegister, volumeNumber, folioNumber, copyNumber, depositDate, applicationDate, referenceFileNumber, visaDate, stampDutyReference
- BORDEREAU ANALYTIQUE / ABSTRACT PAGE: ownerName, ownerNIN, ownerBirthDate, birthPlace, ownerProfession, ownerAddress, ownerCivilStatus, parcelNumber, landType, surfaceArea, estimatedValue, surveyPlanNumber, surveyorName, surveyDate, northBoundary, southBoundary, eastBoundary, westBoundary, northLength, southLength, eastLength, westLength, legalBasis, ministerialDecreeReference, technicalFileReference, abstractText (copy the full narrative paragraph verbatim)
- PREMIER FEUILLET / PROPERTY DESCRIPTION: locationDescription, natureOfProperty, dateEstablished, dateDelivered, registrationDate, occupiedSince, registrarTitle, signedAt, administrator
- SITE PLAN PAGE: plotNumber, division, arrondissement, region, place, scale, landUseClassification, gpsLat, gpsLng
- BACK / TRANSFER PAGE: abstractNumber, deedReference, regionalBulletin, sectionNumber

Special rules:
- surfaceArea: digits only, strip "m²", "ha", "m2"
- landType: "Domaine de l'Etat"→"state", "Domaine National"→"national", "Communautaire"→"communal"
- abstractText: copy the COMPLETE box paragraph word-for-word, no truncation
- gpsLat, gpsLng: decimal numbers only or null

Return EXACTLY this JSON structure (no other text, no markdown):
${LAND_TITLE_JSON_SHAPE}`;

const PROMPTS = {
  land_title: LAND_TITLE_PROMPT,
};

// ── Helper: flatten { field: { value, confidence } } → { field: value } ────────
const flattenExtracted = (data) => {
  const values = {};
  const confidences = {};
  for (const [key, obj] of Object.entries(data)) {
    if (obj && typeof obj === 'object' && 'value' in obj && 'confidence' in obj) {
      values[key] = obj.value;
      confidences[key] = obj.confidence;
    } else {
      values[key] = obj; // fallback for unexpected format
      confidences[key] = null;
    }
  }
  const filledFields = Object.values(confidences).filter((c) => c !== null && c > 0).length;
  const totalFields = Object.keys(confidences).length;
  const overallConfidence = totalFields > 0
    ? Object.values(confidences).reduce((sum, c) => sum + (c ?? 0), 0) / totalFields
    : 0;
  return { values, confidences, overallConfidence: Math.round(overallConfidence * 100) / 100, filledFields, totalFields };
};

// ─────────────────────────────────────────────────────────────────────────────
// PUBLIC API
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Classify the document type from an image before extraction.
 *
 * @param {string}   base64Image   - Base64-encoded image
 * @param {string}   mimeType      - e.g. 'image/jpeg'
 * @param {Array}    fewShotExamples - Optional array of
 *   { imageUrl, base64, mimeType, documentType, qualityScore }
 *   fetched from the TrainingExample collection.
 * @returns {{ documentType, confidence, language, documentCondition, reasoning }}
 */
const classifyDocument = async (base64Image, mimeType, fewShotExamples = []) => {
  return withModelFallback(async (model) => {
    const parts = [];

    // Inject few-shot classifier examples
    if (fewShotExamples.length > 0) {
      parts.push({ text: 'Here are example documents with their correct classifications:\n' });
      fewShotExamples.forEach((ex, i) => {
        parts.push({ text: `Example ${i + 1} (${ex.documentType}):` });
        parts.push({ inlineData: { data: ex.base64, mimeType: ex.mimeType || 'image/jpeg' } });
        parts.push({
          text: `Correct classification: ${JSON.stringify({
            documentType: ex.documentType,
            confidence: 1.0,
          })}\n`,
        });
      });
      parts.push({ text: '\nNow classify this document:\n' });
      parts.push(CLASSIFIER_PROMPT);
    } else {
      parts.push(CLASSIFIER_PROMPT);
    }

    parts.push({ inlineData: { data: base64Image, mimeType } });

    const result = await model.generateContent(parts);
    return parseJSON(result.response.text());
  });
};

/**
 * Run HTR on a base64-encoded image using Gemini 1.5 Flash.
 *
 * @param {string}   base64Image     - Base64-encoded image
 * @param {string}   mimeType        - e.g. 'image/jpeg'
 * @param {string}   documentType    - 'land_title'
 * @param {Array}    fewShotExamples - Optional array of
 *   { base64, mimeType, correctFields }
 *   These are prepended as labeled examples to improve extraction accuracy.
 * @returns {{ values, confidences, overallConfidence, filledFields, totalFields }}
 */
// ── responseSchema for structured output ─────────────────────────────────────
const FIELD_SCHEMA = { type: 'OBJECT', properties: { value: { type: 'STRING', nullable: true }, confidence: { type: 'NUMBER' } }, required: ['value', 'confidence'] };

const LAND_TITLE_RESPONSE_SCHEMA = {
  type: 'OBJECT',
  properties: Object.fromEntries(
    [
      'titleNumber', 'registryCity', 'landRegister', 'volumeNumber', 'folioNumber', 'copyNumber',
      'depositDate', 'applicationDate', 'referenceFileNumber', 'visaDate', 'parcelNumber', 'plotNumber',
      'division', 'arrondissement', 'region', 'place', 'landType', 'ownerName', 'ownerNIN',
      'ownerBirthDate', 'birthPlace', 'ownerProfession', 'ownerAddress', 'ownerCivilStatus',
      'surfaceArea', 'estimatedValue', 'locationDescription', 'natureOfProperty',
      'northBoundary', 'southBoundary', 'eastBoundary', 'westBoundary',
      'northLength', 'southLength', 'eastLength', 'westLength', 'landUseClassification',
      'registrationDate', 'dateEstablished', 'dateDelivered', 'occupiedSince', 'legalBasis',
      'ministerialDecreeReference', 'technicalFileReference', 'stampDutyReference',
      'surveyPlanNumber', 'surveyorName', 'surveyDate', 'abstractText', 'regionalBulletin',
      'signedAt', 'registrarTitle', 'sectionNumber', 'scale', 'administrator',
      'abstractNumber', 'deedReference', 'gpsLat', 'gpsLng',
    ].map((field) => [field, FIELD_SCHEMA])
  ),
};

const runHTR = async (base64Image, mimeType, documentType, fewShotExamples = []) => {
  const prompt = PROMPTS[documentType];
  if (!prompt) throw new Error(`Unknown document type: ${documentType}`);

  const rawParsed = await withModelFallback(async (model) => {
    const parts = [];

    // Inject few-shot HTR examples
    if (fewShotExamples.length > 0) {
      parts.push({
        text: `Here are ${fewShotExamples.length} verified ${documentType.replace('_', ' ')} document(s) with their correct extracted fields:\n`,
      });
      fewShotExamples.forEach((ex, i) => {
        // Build confidence-1.0 wrapper for training fields
        const expectedOutput = {};
        for (const [k, v] of Object.entries(ex.correctFields || {})) {
          expectedOutput[k] = { value: v ?? null, confidence: v !== null ? 1.0 : 0.0 };
        }
        parts.push({ text: `\nExample ${i + 1}:` });
        parts.push({ inlineData: { data: ex.base64, mimeType: ex.mimeType || 'image/jpeg' } });
        parts.push({ text: `Correct output:\n${JSON.stringify(expectedOutput, null, 2)}\n` });
      });
      parts.push({ text: '\nNow extract from this document using the same format:\n' });
      parts.push({ text: prompt });
    } else {
      parts.push({ text: prompt });
    }

    parts.push({ inlineData: { data: base64Image, mimeType } });

    // Use responseSchema for deterministic structured output
    try {
      const result = await model.generateContent({
        contents: [{ role: 'user', parts }],
        generationConfig: {
          responseMimeType: 'application/json',
          responseSchema: LAND_TITLE_RESPONSE_SCHEMA,
        },
      });
      return JSON.parse(result.response.text());
    } catch (schemaErr) {
      // Fallback to prompt-based extraction if responseSchema is unsupported
      if (isSchemaError(schemaErr)) {
        console.warn('responseSchema not supported by this model, falling back to prompt-based extraction');
        const result = await model.generateContent(parts);
        return parseJSON(result.response.text());
      }
      throw schemaErr;
    }
  });

  return flattenExtracted(rawParsed);
};

const runMultiPageHTR = async (pages, documentType, fewShotExamples = []) => {
  if (documentType !== 'land_title') {
    throw new Error(`Multi-page HTR is only supported for land_title documents.`);
  }

  const rawParsed = await withModelFallback(async (model) => {
    const parts = [];

    if (fewShotExamples.length > 0) {
      parts.push({
        text: `Here are ${fewShotExamples.length} verified land title document(s) with their correct extracted fields:\n`,
      });
      fewShotExamples.forEach((ex, i) => {
        const expectedOutput = {};
        for (const [k, v] of Object.entries(ex.correctFields || {})) {
          expectedOutput[k] = { value: v ?? null, confidence: v !== null ? 1.0 : 0.0 };
        }
        parts.push({ text: `\nExample ${i + 1}:` });
        parts.push({ inlineData: { data: ex.base64, mimeType: ex.mimeType || 'image/jpeg' } });
        parts.push({ text: `Correct output:\n${JSON.stringify(expectedOutput, null, 2)}\n` });
      });
      parts.push({ text: '\nNow extract from this multi-page land certificate using the same format:\n' });
    }

    parts.push({ text: LAND_TITLE_MULTIPAGE_PROMPT });
    pages.forEach((page, index) => {
      parts.push({ text: `\nPage ${index + 1}:` });
      parts.push({ inlineData: { data: page.base64, mimeType: page.mimeType } });
    });

    // Use responseSchema for deterministic structured output
    try {
      const result = await model.generateContent({
        contents: [{ role: 'user', parts }],
        generationConfig: {
          responseMimeType: 'application/json',
          responseSchema: LAND_TITLE_RESPONSE_SCHEMA,
        },
      });
      return JSON.parse(result.response.text());
    } catch (schemaErr) {
      if (isSchemaError(schemaErr)) {
        console.warn('responseSchema not supported by this model, falling back to prompt-based extraction');
        const result = await model.generateContent(parts);
        return parseJSON(result.response.text());
      }
      throw schemaErr;
    }
  });

  return flattenExtracted(rawParsed);
};

module.exports = { classifyDocument, runHTR, runMultiPageHTR };

