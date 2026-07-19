const mongoose = require('mongoose');

/**
 * Actionable Recommendation (Stage 4)
 *
 * Transforms prioritized delivery risks (Stage 3) into GENERIC, actionable
 * recommendations for the TPM: what to do and why, without naming people.
 *
 * Recommendations are sprint-level but each references the specific entity(ies)
 * that justify it and carries full traceability:
 *   recommendation → addressesRiskIds (issue_risks) → supportingDriftIds (issue_drifts)
 *   → evidence → normalized_events → raw data
 *
 * `inferred: true` marks a recommendation the LLM produced without citing any
 * valid risk — kept (not dropped) but flagged, mirroring Stage 3's grounding.
 *
 * Idempotent per executionId (re-running overwrites the current execution).
 */
const recommendationSchema = new mongoose.Schema({
  // Unique identifier
  recommendationId: {
    type: String,
    required: true,
    unique: true,
    index: true,
  },

  // Sprint context
  sprintId: {
    type: String,
    required: true,
    index: true,
  },
  executionId: {
    type: String,
    required: true,
  },

  // What kind of action. The action TEXT stays generic; these labels are for
  // grouping/display only.
  type: {
    type: String,
    required: true,
    enum: [
      'expedite_review',
      'reassign_review',
      'assign_work',
      'unblock_dependency',
      'schedule_coordination',
      'escalate_blocker',
      'investigate_ci',
      'descope_work',
      'expedite_merge',
      'monitor',
    ],
  },

  // Short headline (≤80 chars) + the generic, role/skill-based action.
  title: {
    type: String,
    required: true,
  },
  action: {
    type: String,
    required: true,
  },

  // Priority inherited from the highest-priority risk this rec addresses.
  priority: {
    type: String,
    required: true,
    enum: ['P1', 'P2', 'P3'],
  },
  urgency: {
    type: String,
    required: true,
    enum: ['immediate', 'soon', 'monitor'],
    default: 'soon',
  },

  // What improves if the TPM acts on this.
  expectedImpact: {
    type: String,
    required: true,
  },

  // The role/skill profile of who should act — NO names.
  // e.g. ["reviewer with frontend/auth expertise"]
  suggestedCriteria: {
    type: [String],
    default: [],
  },

  // Why this action, broken out for auditability.
  reasoning: {
    type: String,
    required: true,
  },
  rationale: {
    whyThisAction: String,
    whySkills: String,
    whyUrgent: String,
  },

  // Entities this recommendation is about — for reference/context in the report.
  targetEntities: [{
    repo: String,
    type: { type: String },
    number: Number,
    title: String,
    githubUrl: String,
    _id: false,
  }],

  // Traceability: the issue_risks this rec addresses...
  addressesRiskIds: {
    type: [String],
    default: [],
  },
  // ...and the drifts rolled up from those risks (full backtrack, one hop).
  supportingDriftIds: {
    type: [String],
    default: [],
  },

  confidence: {
    type: Number,
    required: true,
    min: 0,
    max: 1,
    default: 0.5,
  },
  confidenceReasoning: String,

  // Grounding flag: true when no valid risk was cited (kept but flagged).
  inferred: {
    type: Boolean,
    default: false,
  },

  // LLM analysis metadata
  llmMetadata: {
    model: String,
    tokensUsed: Number,
    latencyMs: Number,
    error: String,
  },

  // Generation timestamp
  generatedAt: {
    type: Date,
    default: Date.now,
    index: true,
  },
});

// Indexes for efficient queries
recommendationSchema.index({ sprintId: 1, executionId: 1 });
recommendationSchema.index({ sprintId: 1, priority: 1 });
recommendationSchema.index({ sprintId: 1, generatedAt: -1 });
recommendationSchema.index({ type: 1 });

// Virtual: is this an urgent, act-now recommendation?
recommendationSchema.virtual('isUrgent').get(function() {
  return this.urgency === 'immediate';
});

// Static: get recommendations for a sprint with optional filters.
recommendationSchema.statics.getForSprint = async function(sprintId, filters = {}) {
  const query = { sprintId };

  if (filters.priority) query.priority = filters.priority;
  if (filters.urgency) query.urgency = filters.urgency;
  if (filters.type) query.type = filters.type;

  // Priority order P1 < P2 < P3 via a collation-free sort: store maps to strings,
  // so sort on priority ascending then generatedAt descending.
  return this.find(query).sort({ priority: 1, generatedAt: -1 });
};

// Static: get the most recent recommendation for a sprint (for existence checks).
recommendationSchema.statics.getLatest = async function(sprintId) {
  return this.findOne({ sprintId }).sort({ generatedAt: -1 });
};

module.exports = mongoose.model('Recommendation', recommendationSchema);
