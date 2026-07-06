const mongoose = require('mongoose');
const { encrypt, decrypt } = require('../utils/encryption');

const landTitleSchema = new mongoose.Schema(
  {
    titleNumber: {
      type: String,
      required: [true, 'Title number is required'],
      unique: true,
      trim: true,
      index: true,
    },
    parcelNumber: {
      type: String,
      unique: true,
      sparse: true, // allows multiple records with no parcel number (some land has no partitioning)
      trim: true,
      default: null,
      index: true,
    },
    folioNumber: {
      type: String,
      trim: true,
      index: true,
      default: null,
    },
    division: {
      type: String,
      trim: true,
      index: true,
      default: null,
    },
    landType: {
      type: String,
      enum: ['state', 'national', 'communal'],
      required: [true, 'Land type is required'],
      default: 'communal',
      index: true,
    },
    ownerName: {
      type: String,
      required: [true, 'Owner name is required'],
      trim: true,
    },
    // AES-256 encrypted — stored as encrypted string, exposed via virtual
    ownerNIN: {
      type: String,
      required: [true, 'Owner NIN is required'],
    },
    ownerBirthDate: {
      type: Date,
      default: null,
    },
    surfaceArea: {
      type: Number,
      required: [true, 'Surface area is required'],
      min: [0, 'Surface area must be positive'],
    },
    locationDescription: {
      type: String,
      required: [true, 'Location description is required'],
      trim: true,
    },
    arrondissement: {
      type: String,
      required: [true, 'Arrondissement is required'],
      trim: true,
    },
    region: {
      type: String,
      required: [true, 'Region is required'],
      trim: true,
    },
    // Stored encrypted
    gpsLat: { type: String, default: null },
    gpsLng: { type: String, default: null },
    landUseClassification: {
      type: String,
      enum: ['residential', 'commercial', 'agricultural', 'mixed'],
      required: [true, 'Land use classification is required'],
    },
    registrationDate: {
      type: Date,
      required: [true, 'Registration date is required'],
      index: true,
    },
    dateEstablished: {
      type: Date,
      default: null,
    },
    dateDelivered: {
      type: Date,
      default: null,
    },
    currentStatus: {
      type: String,
      enum: ['pending_application', 'active', 'surveyed', 'disputed', 'under_investigation', 'frozen', 'cancelled', 'rejected'],
      default: 'active',
      index: true,
    },
    acquisitionMode: {
      type: String,
      enum: ['direct_application', 'total_alienation', 'partial_alienation'],
      default: 'direct_application',
      index: true,
    },
    ministerialDecreeReference: {
      type: String,
      trim: true,
      default: null,
    },
    technicalFileReference: {
      type: String,
      trim: true,
      default: null,
    },
    stampDutyReference: {
      type: String,
      trim: true,
      default: null,
    },
    parentCertificateId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'LandTitleDeclaration',
      default: null,
      index: true,
    },
    cancellationReference: {
      type: String,
      trim: true,
      default: null,
    },
    cancellationDate: {
      type: Date,
      default: null,
    },
    // Owner identity — alternate ID used when NIN is not on the paper document
    alternateId: { type: String, trim: true, default: null },
    ownerNationality: { type: String, trim: true, default: null },

    // Doc 1 — Application for Land Certificate biographical fields
    fatherName: { type: String, trim: true, default: null },
    motherName: { type: String, trim: true, default: null },
    birthPlace: { type: String, trim: true, default: null },
    occupation: { type: String, trim: true, default: null },
    domicile: { type: String, trim: true, default: null },
    ownerAddress: { type: String, trim: true, default: null },
    maritalStatus: { type: String, trim: true, default: null },
    matrimonialSystem: { type: String, trim: true, default: null },
    existingDevelopments: { type: String, trim: true, default: null },
    investmentValueExisting: { type: Number, default: null },
    investmentValueProposed: { type: Number, default: null },
    otherPersonsOnLand: { type: String, enum: ['YES', 'NO', null], default: null },
    equalRights: { type: String, enum: ['YES', 'NO', null], default: null },
    jointOwners: { type: [String], default: [] },

    // Boundary narrative (Doc 1) and structured coordinates (Doc 3/4)
    boundaryDescription: { type: String, trim: true, default: null },
    boundaryCoordinates: {
      type: [
        {
          fromBeacon: { type: String, trim: true },
          bearing: { type: Number },
          distance: { type: Number },
          toBeacon: { type: String, trim: true },
          x: { type: Number },
          y: { type: Number },
          remarks: { type: String, trim: true, default: null },
        },
      ],
      default: [],
    },

    // Supporting documents
    layoutPlanUrl: { type: String, default: null },
    areaToPartition: { type: Number, default: null },

    imageUrl: { type: String, default: null },
    pdfUrl: { type: String, default: null },
    htrValidated: { type: Boolean, default: false },
    rawHtrOutput: { type: Object, default: null },
    rejectionReason: { type: String, trim: true, default: null },
    rejectedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    rejectedAt: { type: Date, default: null },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    lastModifiedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
  },
  {
    timestamps: true,
    toJSON: { virtuals: true },
    toObject: { virtuals: true },
  }
);

// ── Full-text search index ─────────────────────────────────────────────────────
landTitleSchema.index({
  ownerName: 'text',
  locationDescription: 'text',
  arrondissement: 'text',
  division: 'text',
  folioNumber: 'text',
});

// ── Pre-save: normalise and encrypt sensitive fields ──────────────────────────
landTitleSchema.pre('save', function (next) {
  // Coerce empty strings to null so they are never stored or encrypted
  if (this.gpsLat === '') this.gpsLat = null;
  if (this.gpsLng === '') this.gpsLng = null;

  if (this.isModified('ownerNIN') && this.ownerNIN && !this.ownerNIN.includes(':')) {
    this.ownerNIN = encrypt(this.ownerNIN);
  }
  if (this.isModified('gpsLat') && this.gpsLat !== null && !String(this.gpsLat).includes(':')) {
    this.gpsLat = encrypt(String(this.gpsLat));
  }
  if (this.isModified('gpsLng') && this.gpsLng !== null && !String(this.gpsLng).includes(':')) {
    this.gpsLng = encrypt(String(this.gpsLng));
  }
  next();
});

// ── Instance method: decrypt and return plain object ──────────────────────────
landTitleSchema.methods.toDecryptedObject = function () {
  const obj = this.toObject();
  const id = obj._id;
  try {
    if (obj.ownerNIN) obj.ownerNIN = decrypt(obj.ownerNIN);
  } catch (err) {
    console.error(`[decrypt] ownerNIN failed for land title ${id}: ${err.message}`);
    obj.ownerNIN = null;
  }
  try {
    if (obj.gpsLat) obj.gpsLat = parseFloat(decrypt(obj.gpsLat));
  } catch (err) {
    console.error(`[decrypt] gpsLat failed for land title ${id}: ${err.message}`);
    obj.gpsLat = null;
  }
  try {
    if (obj.gpsLng) obj.gpsLng = parseFloat(decrypt(obj.gpsLng));
  } catch (err) {
    console.error(`[decrypt] gpsLng failed for land title ${id}: ${err.message}`);
    obj.gpsLng = null;
  }
  return obj;
};

module.exports = mongoose.model('LandTitleDeclaration', landTitleSchema);
