const mongoose = require('mongoose');

/**
 * Sprint Health Report (Stage 5)
 *
 * The final deliverable: a concise, TPM-ready snapshot that COMMUNICATES the
 * engineering intelligence produced by Stages 2-4. Stage 5 performs NO new
 * analysis — every fact here is copied verbatim from stored drift/risk/rec
 * outputs; only `narrative` (executive summary + outlook) is LLM-authored.
 *
 * The report is stored fully ASSEMBLED so serving is a pure read + combine:
 * no recompute, and no repeat LLM call (the narrative is persisted). A future
 * frontend (Stage 6) will render this same document.
 *
 * `sourceRefs` preserve full traceability back to the exact SprintDrift,
 * SprintRisk, and Recommendation records the report was built from.
 *
 * Idempotent per executionId (re-running overwrites the current execution).
 */
const reportSchema = new mongoose.Schema({
  // Unique identifier
  reportId: {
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

  // Overall delivery health — copied from SprintRisk.overallRiskLevel (the
  // report's lens is delivery risk). Never recomputed here.
  overallHealth: {
    type: String,
    required: true,
    enum: ['healthy', 'at_risk', 'critical', 'unknown'],
    default: 'unknown',
  },

  // If SprintDrift.overallHealth disagrees with the risk level, surface it —
  // but do NOT recompute or reconcile the value (no new analysis in Stage 5).
  healthReconciliation: {
    riskLevel: String,
    driftHealth: String,
    note: String,
  },

  // The ONLY LLM-authored content — persisted so serving never re-calls the LLM.
  narrative: {
    executiveSummary: String,
    overallOutlook: String,
  },

  // Deterministically-assembled sections, copied from stored Stage 2/3/4 output.
  sections: {
    // Key engineering changes — from SprintDrift.patterns
    keyChanges: [{
      description: String,
      severity: String,
      status: String, // new | continuing | resolved | escalated
      affectedRepos: [String],
      _id: false,
    }],

    // Top delivery risks — from SprintRisk.prioritizedRisks (source of truth)
    topRisks: [{
      priority: String, // P1 | P2 | P3
      riskType: String,
      description: String,
      rationale: String,
      inferred: Boolean,
      _id: false,
    }],

    // Recommended actions — from Stage 4 recommendations (generic, traceable)
    recommendedActions: [{
      priority: String,
      urgency: String,
      title: String,
      action: String,
      expectedImpact: String,
      suggestedCriteria: [String],
      recommendationId: String,
      inferred: Boolean,
      _id: false,
    }],

    // Day-over-day — from existing status fields (new/continuing/resolved/escalated)
    changesSinceLast: [{
      kind: String,      // pattern | risk
      change: String,    // new | continuing | resolved | escalated
      description: String,
      _id: false,
    }],
  },

  // Deterministic summary statistics (never trusted to the LLM)
  stats: {
    totalDrifts: { type: Number, default: 0 },
    totalRisks: { type: Number, default: 0 },
    totalRecommendations: { type: Number, default: 0 },
    p1Count: { type: Number, default: 0 },
    inferredCount: { type: Number, default: 0 },
  },

  // Sprint metadata snapshot (for display without re-joining)
  sprintContext: {
    sprintName: String,
    sprintGoal: String,
    startDate: Date,
    endDate: Date,
    daysElapsed: Number,
    daysRemaining: Number,
    percentComplete: Number,
    repos: [String],
    teamSize: Number,
  },

  // Traceability: the exact upstream records this report was assembled from.
  sourceRefs: {
    sprintDriftId: String,
    sprintRiskId: String,
    recommendationExecutionId: String,
    recommendationIds: {
      type: [String],
      default: [],
    },
  },

  // LLM analysis metadata (narrative generation only)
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

  // Reference to previous execution's report (for trend / day-over-day linkage)
  previousReportId: {
    type: String,
    index: true,
  },
});

// Indexes for efficient queries
reportSchema.index({ sprintId: 1, executionId: 1 });
reportSchema.index({ sprintId: 1, generatedAt: -1 });

// Virtual: is the sprint in a state that needs attention?
reportSchema.virtual('needsAttention').get(function() {
  return this.overallHealth === 'at_risk' || this.overallHealth === 'critical';
});

// Static: latest report for a sprint (used for existence checks + previous linkage)
reportSchema.statics.getLatest = async function(sprintId) {
  return this.findOne({ sprintId }).sort({ generatedAt: -1 });
};

// Static: report history for a sprint (audit trail of sprint health over time)
reportSchema.statics.getHistory = async function(sprintId, limit = 10) {
  return this.find({ sprintId })
    .sort({ generatedAt: -1 })
    .limit(limit);
};

module.exports = mongoose.model('Report', reportSchema);
