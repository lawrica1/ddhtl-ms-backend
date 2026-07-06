const mongoose = require('mongoose');

const workflowTaskSchema = new mongoose.Schema(
  {
    // The land title this survey task relates to
    titleId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'LandTitleDeclaration',
      required: true,
      index: true,
    },

    // Doc 2: Application Form for Surveys — task type enum
    taskType: {
      type: String,
      enum: ['partitioning', 'total_transfer', 'reestablishment', 'site_plan', 'block_plan', 'demarcation'],
      required: [true, 'Task type is required'],
      index: true,
    },

    status: {
      type: String,
      enum: ['pending', 'in_progress', 'completed', 'cancelled'],
      default: 'pending',
      index: true,
    },

    requestedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },

    assignedTo: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },

    // Area to be partitioned (for partitioning tasks)
    areaToPartition: {
      type: Number,
      default: null,
    },

    // Uploaded layout plan / site plan
    layoutPlanUrl: {
      type: String,
      default: null,
    },

    // Survey report PDF once completed
    surveyReportUrl: {
      type: String,
      default: null,
    },

    // Survey report data: boundary coordinates from the Procès-Verbal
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

    // Complaint recorded during survey (Doc 5)
    complaintStatus: {
      type: String,
      enum: ['none', 'error_discovered', 'contestation_raised'],
      default: 'none',
    },

    complaintNotes: {
      type: String,
      trim: true,
      default: null,
    },

    // Surveyor details
    surveyorName: { type: String, trim: true, default: null },
    surveyDate: { type: Date, default: null },
    completedDate: { type: Date, default: null },

    notes: {
      type: String,
      trim: true,
      default: null,
    },
  },
  { timestamps: true }
);

workflowTaskSchema.index({ titleId: 1, status: 1 });
workflowTaskSchema.index({ assignedTo: 1, status: 1 });

module.exports = mongoose.model('WorkflowTask', workflowTaskSchema);
