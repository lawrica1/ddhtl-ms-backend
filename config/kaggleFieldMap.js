/**
 * kaggleFieldMap.js
 * ─────────────────────────────────────────────────────────────────────────────
 * Edit this file to match the column names in YOUR Kaggle CSV file.
 *
 * HOW TO USE:
 *   1. Download a dataset from Kaggle that contains document images + a CSV.
 *   2. Open the CSV and look at the column header row.
 *   3. Map each of your CSV column names to the standard DDHTL-MS field names
 *      below.  Leave the value as null for any field not present in your CSV.
 *
 * EXAMPLE:
 *   If your CSV has a column called "cert_no" that corresponds to the
 *   certificateNumber field, write:  certificateNumber: 'cert_no'
 *
 * Field values are trimmed automatically.
 * Fields mapped to null are simply left empty (the example is still imported).
 * ─────────────────────────────────────────────────────────────────────────────
 */

module.exports = {

  // ── Which column tells us the document type? ──────────────────────────────
  // Set to null if ALL rows in the CSV are the same type (use --type flag instead)
  documentTypeColumn: 'document_type',

  // How to interpret the documentType values in the CSV:
  documentTypeValues: {
    land_title: ['land_title', 'land title', 'titre foncier', 'land', 'lt'],
  },

  // ── Which column holds the image filename? ────────────────────────────────
  // The script will look for this filename inside the --images folder.
  imageFilenameColumn: 'filename',

  // ── Optional metadata columns ─────────────────────────────────────────────
  languageColumn:          'language',          // 'french' | 'english' | 'bilingual' | 'unknown'
  documentConditionColumn: 'condition',         // 'good' | 'fair' | 'poor'
  qualityScoreColumn:      'quality_score',     // 0.0 – 1.0
  notesColumn:             'notes',

  // ── Land Title field → CSV column mapping ────────────────────────────────
  landTitle: {
    titleNumber:          'title_number',
    parcelNumber:         'parcel_number',
    ownerName:            'owner_name',
    ownerNIN:             'owner_nin',
    surfaceArea:          'surface_area',         // Plain number (m²)
    locationDescription:  'location_description',
    arrondissement:       'arrondissement',
    region:               'region',
    gpsLat:               'gps_lat',              // Decimal degrees
    gpsLng:               'gps_lng',
    landUseClassification:'land_use_classification', // residential|commercial|agricultural|mixed
    registrationDate:     'registration_date',    // YYYY-MM-DD
  },
};
