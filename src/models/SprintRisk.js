const mongoose = require('mongoose');

/**
 * Sprint-Level Delivery Risk (Stage 3)
 *
 * Aggregates the per-entity IssueRisk records into sprint-wide delivery risks,
 * then prioritizes them (P1/P2/P3) and names the single #1 threat to delivery.
 *
 * `prioritizedRisks[]` is the SOURCE OF TRUTH for P1/P2/P3 — the priority field
 * on each IssueRisk is a denormalized copy written back during aggregation.
 *
 * Updated daily with comparison to the previous execution's SprintRisk.
 */
const sprintRiskSchema = new mongoose.Schema({
  // Unique identifier
  sprintRiskId: {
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

  // Sprint-wide delivery risks that emerge from aggregating ticket risks
  sprintRisks: [{
    riskType: {
      type: String,
      required: true,
      enum: [
        'delivery_delay',
        'dependency_block',
        'capacity',
        'quality',
        'scope',
      ],
    },

    description: {
      type: String,
      required: true,
    },

    severity: {
      type: String,
      required: true,
      enum: ['high', 'medium', 'low'],
    },

    // Day-over-day status vs the previous SprintRisk
    status: {
      type: String,
      required: true,
      enum: ['new', 'continuing', 'resolved', 'escalated'],
      default: 'new',
    },

    // Which repos this sprint-wide risk touches
    affectedRepos: [String],

    // Traceability: the IssueRisk records that roll up into this sprint risk
    supportingRiskIds: {
      type: [String],
      default: [],
    },

    // Flag-only grounding: true when the LLM surfaced this sprint-wide risk with
    // NO supporting issue-level evidence (emergent/inferred). Kept, not dropped,
    // but marked so reports can distinguish it from evidence-backed risks.
    inferred: {
      type: Boolean,
      default: false,
    },

    _id: false,
  }],

  // Ordered prioritization — THE SOURCE OF TRUTH for P1/P2/P3.
  prioritizedRisks: [{
    priority: {
      type: String,
      required: true,
      enum: ['P1', 'P2', 'P3'],
    },
    riskType: {
      type: String,
      enum: [
        'delivery_delay',
        'dependency_block',
        'capacity',
        'quality',
        'scope',
      ],
    },
    description: String,
    rationale: String,
    // Which IssueRisk records this prioritized entry covers (for write-back)
    supportingRiskIds: {
      type: [String],
      default: [],
    },
    // Flag-only grounding: true when this prioritized risk has no supporting
    // issue-level evidence (inferred at sprint scope).
    inferred: {
      type: Boolean,
      default: false,
    },
    _id: false,
  }],

  // The single #1 threat to sprint delivery
  topThreat: {
    riskType: String,
    description: String,
    severity: String,
    rationale: String,
  },

  // Overall delivery risk level. Derived from non-resolved sprint risks —
  // a resolved risk must not inflate the level (see pre-save hook).
  overallRiskLevel: {
    type: String,
    required: true,
    enum: ['healthy', 'at_risk', 'critical', 'unknown'],
    default: 'unknown',
  },

  // Deterministic summary statistics (never trusted to the LLM)
  summary: {
    totalIssueRisks: {
      type: Number,
      default: 0,
    },
    risksByType: {
      type: Map,
      of: Number,
      default: {},
    },
    risksBySeverity: {
      high: { type: Number, default: 0 },
      medium: { type: Number, default: 0 },
      low: { type: Number, default: 0 },
    },
    risksByStatus: {
      new: { type: Number, default: 0 },
      continuing: { type: Number, default: 0 },
      resolved: { type: Number, default: 0 },
      escalated: { type: Number, default: 0 },
    },
    risksByRepo: {
      type: Map,
      of: Number,
      default: {},
    },
    // How many IssueRisks flagged a dropped dependency signal (pure-LLM audit)
    missingDependencyRiskCount: {
      type: Number,
      default: 0,
    },
    // How many sprint-wide risks were kept but had NO issue-level evidence
    // (inferred/emergent). Flag-only grounding — surfaced, not dropped.
    inferredRiskCount: {
      type: Number,
      default: 0,
    },
  },

  // Sprint context (for reference / display)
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

  // Detection timestamp
  detectedAt: {
    type: Date,
    default: Date.now,
    index: true,
  },

  // LLM analysis metadata
  llmMetadata: {
    model: String,
    tokensUsed: Number,
    latencyMs: Number,
    error: String,
  },

  // Reference to previous execution's sprint risk (for comparison)
  previousSprintRiskId: {
    type: String,
    index: true,
  },
});

// Indexes for efficient queries
sprintRiskSchema.index({ sprintId: 1, detectedAt: -1 });
sprintRiskSchema.index({ sprintId: 1, overallRiskLevel: 1 });
sprintRiskSchema.index({ 'sprintRisks.riskType': 1 });
sprintRiskSchema.index({ 'sprintRisks.severity': 1 });

// Numeric rank for severity → risk-level derivation
const SEVERITY_RANK = { high: 3, medium: 2, low: 1 };

// Pre-save: derive overallRiskLevel from NON-RESOLVED sprint risks.
// high → critical, medium → at_risk, low/none → healthy. Resolved risks are
// excluded so recovery is not counted against the sprint.
sprintRiskSchema.pre('save', function(next) {
  const active = (this.sprintRisks || []).filter(r => r.status !== 'resolved');

  if (active.length === 0) {
    this.overallRiskLevel = 'healthy';
  } else {
    const maxRank = Math.max(...active.map(r => SEVERITY_RANK[r.severity] || 0));
    if (maxRank >= 3) {
      this.overallRiskLevel = 'critical';
    } else if (maxRank === 2) {
      this.overallRiskLevel = 'at_risk';
    } else {
      this.overallRiskLevel = 'healthy';
    }
  }

  next();
});

// Virtual: Is sprint delivery at risk?
sprintRiskSchema.virtual('isAtRisk').get(function() {
  return this.overallRiskLevel === 'at_risk' || this.overallRiskLevel === 'critical';
});

// Instance method: Get prioritized risks at a given priority
sprintRiskSchema.methods.getRisksByPriority = function(priority) {
  return this.prioritizedRisks.filter(r => r.priority === priority);
};

// Static method: Get latest sprint risk
sprintRiskSchema.statics.getLatest = async function(sprintId) {
  return this.findOne({ sprintId }).sort({ detectedAt: -1 });
};

// Static method: Get sprint risk history
sprintRiskSchema.statics.getHistory = async function(sprintId, limit = 10) {
  return this.find({ sprintId })
    .sort({ detectedAt: -1 })
    .limit(limit);
};

module.exports = mongoose.model('SprintRisk', sprintRiskSchema);
