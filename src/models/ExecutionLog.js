const mongoose = require('mongoose');

/**
 * Execution logs for tracking pipeline runs, errors, and performance
 */
const executionLogSchema = new mongoose.Schema({
  executionId: {
    type: String,
    required: true,
    index: true,
  },
  sprintId: {
    type: String,
    required: true,
    index: true,
  },
  
  // Stage information
  stage: {
    type: String,
    required: true,
    enum: [
      'stage1_collection',
      'stage2_drift_detection',
      'stage3_risk_assessment',
      'stage4_recommendations',
      'stage5_report_generation',
      'full_pipeline',
    ],
  },
  phase: String, // Specific phase within stage
  
  // Execution status
  status: {
    type: String,
    required: true,
    enum: ['started', 'success', 'failed', 'warning'],
  },
  
  // Timing
  startTime: Date,
  endTime: Date,
  durationMs: Number,
  
  // Retry information
  attempts: {
    type: Number,
    default: 1,
  },
  
  // Error details (if failed)
  error: String,
  errorDetails: mongoose.Schema.Types.Mixed,
  
  // Metrics
  metrics: {
    itemsProcessed: Number,
    llmCalls: Number,
    totalTokens: Number,
    apiCalls: Number,
  },
  
  // Additional context
  metadata: mongoose.Schema.Types.Mixed,
  
  // Timestamp
  timestamp: {
    type: Date,
    default: Date.now,
  },
});

// Indexes for querying
executionLogSchema.index({ executionId: 1, timestamp: -1 });
executionLogSchema.index({ sprintId: 1, stage: 1, timestamp: -1 });
executionLogSchema.index({ status: 1, timestamp: -1 });

module.exports = mongoose.model('ExecutionLog', executionLogSchema);
