const mongoose = require('mongoose');

/**
 * TrainingExample stores labeled document images with their verified correct
 * field values. These are used in three ways:
 *   1. Few-shot prompting — included in Gemini requests to improve accuracy
 *   2. Fine-tuning export — exported as JSONL for Vertex AI Gemini fine-tuning
 *   3. Accuracy benchmarking — compare new extractions against ground truth
 */
const trainingExampleSchema = new mongoose.Schema(
  {
    // Document category
    documentType: {
      type: String,
      enum: ['land_title'],
      required: true,
      index: true,
    },

    // Cloudinary URL of the document image
    imageUrl: {
      type: String,
      required: true,
    },

    // Original MIME type of the uploaded image
    mimeType: {
      type: String,
      default: 'image/jpeg',
    },

    // Ground truth: the correct field values for this document.
    // For land_title: { titleNumber, parcelNumber, ownerName, ... }
    // Raw archivist uploads start with {} and are labeled later by an admin during verification.
    correctFields: {
      type: mongoose.Schema.Types.Mixed,
      default: {},
    },

    // Admin-verified: only verified examples are used for few-shot prompting
    verified: {
      type: Boolean,
      default: false,
      index: true,
    },

    // Document language — helps with prompt selection in future
    language: {
      type: String,
      enum: ['french', 'english', 'bilingual', 'unknown'],
      default: 'unknown',
    },

    // Document physical condition — used for diversity in training set
    documentCondition: {
      type: String,
      enum: ['good', 'fair', 'poor'],
      default: 'good',
    },

    // Optional notes for this example (e.g. "hand-smudged date field")
    notes: {
      type: String,
      maxlength: 500,
    },

    // Quality score (0–1): how clean and representative this example is.
    // Admin-set. Higher = preferred for few-shot selection.
    qualityScore: {
      type: Number,
      min: 0,
      max: 1,
      default: 0.8,
    },

    // Whether to include this example in classifier training (vs HTR only)
    useForClassifier: {
      type: Boolean,
      default: true,
    },

    // How many times this example has been used in few-shot requests
    usageCount: {
      type: Number,
      default: 0,
    },

    // Who added this example
    addedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },

    // Soft expiry: unverified examples expire after 90 days to prevent unbounded growth.
    // Verified examples can be kept indefinitely (set expiresAt to null to pin them).
    expiresAt: {
      type: Date,
      default: () => new Date(Date.now() + 90 * 24 * 60 * 60 * 1000), // 90 days
    },
  },
  {
    timestamps: true,
    collection: 'training_examples',
  }
);

// Compound index for fast few-shot lookups
trainingExampleSchema.index({ documentType: 1, verified: 1, qualityScore: -1 });

// TTL index: MongoDB auto-deletes unverified examples after expiresAt
// Verified examples have expiresAt cleared on verification, so they are never deleted
trainingExampleSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0, sparse: true });

module.exports = mongoose.model('TrainingExample', trainingExampleSchema);
