const mongoose = require('mongoose');

/**
 * HTRFeedback stores corrections made by users after HTR extraction.
 * Each record captures what the model extracted vs. what the user actually saved.
 * This data can be used to:
 *   - Measure model accuracy per field over time
 *   - Build fine-tuning datasets for future model improvements
 *   - Identify which document types / conditions cause the most errors
 */
const htrFeedbackSchema = new mongoose.Schema(
  {
    // Reference to the user who validated the document
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },

    // Type of document processed
    documentType: {
      type: String,
      enum: ['land_title'],
      required: true,
      index: true,
    },

    // Cloudinary URL of the original scanned image
    imageUrl: {
      type: String,
      required: true,
    },

    // Classification result from classifyDocument()
    classification: {
      detectedType: String,       // what Gemini thought the document was
      classifierConfidence: Number, // 0-1
      language: String,
      documentCondition: String,
      reasoning: String,
      wasCorrect: Boolean,        // did the user confirm it was the right type?
    },

    // Overall extraction confidence reported by the model
    overallConfidence: {
      type: Number,
      min: 0,
      max: 1,
    },

    // Per-field feedback: array of { field, modelValue, userValue, confidenceScore, wasCorrect }
    fieldCorrections: [
      {
        field: { type: String, required: true },
        modelValue: mongoose.Schema.Types.Mixed,   // what Gemini extracted
        userValue: mongoose.Schema.Types.Mixed,    // what the user saved
        confidenceScore: { type: Number, min: 0, max: 1 },
        wasCorrect: { type: Boolean },             // true if modelValue === userValue
        // Character Error Rate: edit distance(modelValue, userValue) / len(userValue).
        // null when userValue was empty (nothing to measure against).
        cer: { type: Number, min: 0, max: 1, default: null },
      },
    ],

    // Aggregate accuracy for this document
    totalFields: { type: Number },
    correctFields: { type: Number },
    accuracyRate: { type: Number, min: 0, max: 1 }, // correctFields / totalFields
    // Corpus-level Character Error Rate across all fields, weighted by
    // reference (userValue) length — the metric the dissertation reports (Table 4.4).
    characterErrorRate: { type: Number, min: 0, max: 1, default: null },

    // ID of the saved record (after user confirms)
    savedDocumentId: { type: mongoose.Schema.Types.ObjectId },

    // Time between HTR completion and user save (ms) — quality indicator
    reviewDurationMs: { type: Number },
  },
  {
    timestamps: true,
    collection: 'htr_feedback',
  }
);

// Indexes for analytics queries
htrFeedbackSchema.index({ documentType: 1, createdAt: -1 });
htrFeedbackSchema.index({ accuracyRate: 1 });
htrFeedbackSchema.index({ characterErrorRate: 1 });
htrFeedbackSchema.index({ 'classification.documentCondition': 1 });

module.exports = mongoose.model('HTRFeedback', htrFeedbackSchema);
