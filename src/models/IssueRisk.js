const mongoose = require('mongoose');

/**
 * Issue/PR Delivery Risk Assessment (Stage 3)
 *
 * Transforms the engineering drifts detected in Stage 2 into DELIVERY risks:
 * "what happens to sprint completion if this stays unchanged?"
 *
 * One IssueRisk record per drifted entity. Because multiple drifts on one entity
 * compound, an entity can carry several risks — held in `risks[]`, with exactly
 * one marked `isPrimary` (the risk that most threatens sprint completion). The
 * primary drives the entity-level rollups (`primaryRiskType`, `entitySeverity`).
 *
 * Updated daily with day-over-day status comparison (tracks the primary risk).
 */
const issueRiskSchema = new mongoose.Schema({
  // Unique identifier
  riskId: {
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

  // Entity reference (mirrors IssueDrift)
  repoOwner: {
    type: String,
    required: true,
  },
  repoName: {
    type: String,
    required: true,
  },
  entityType: {
    type: String,
    required: true,
    enum: ['issue', 'pull_request'],
  },
  entityNumber: {
    type: Number,
    required: true,
  },
  entityTitle: String,

  // Delivery risks for this entity (they compound — evaluated holistically)
  risks: [{
    riskType: {
      type: String,
      required: true,
      // 5 orthogonal risk types. Chosen small/non-overlapping because nothing
      // downstream routes on riskType (Stage 4/5 key on priority +
      // supportingRiskIds); the enum is for grouping/display.
      enum: [
        'delivery_delay',
        'dependency_block',
        'capacity',
        'quality',
        'scope',
      ],
    },

    severity: {
      type: String,
      required: true,
      enum: ['high', 'medium', 'low'],
    },

    confidence: {
      type: Number,
      required: true,
      min: 0,
      max: 1,
    },

    // What happens to sprint delivery if this remains unchanged
    deliveryImpact: {
      type: String,
      required: true,
    },

    // Why this drift(s) constitutes a delivery risk
    reasoning: {
      type: String,
      required: true,
    },

    // Traceability back to the Stage 2 drifts that justify this risk.
    // Each risk MUST cite at least one supporting drift.
    supportingDriftIds: {
      type: [String],
      default: [],
    },

    // Blast radius
    affectedEntities: [{
      repo: { type: String },
      type: { type: String },
      number: { type: Number },
      _id: false,
    }],
    affectedRepos: [String],

    // Exactly one risk per entity has isPrimary = true: the risk that most
    // threatens sprint completion. Enforced deterministically in the pipeline.
    isPrimary: {
      type: Boolean,
      default: false,
    },

    _id: false,
  }],

  // Denormalized from the isPrimary risk (fast query / grouping / rollups)
  primaryRiskType: {
    type: String,
    enum: [
      'delivery_delay',
      'dependency_block',
      'capacity',
      'quality',
      'scope',
      null,
    ],
    default: null,
  },
  // = primary risk's severity; drives sprint-level rollups. 'none' when no
  // active (non-resolved) risk exists.
  entitySeverity: {
    type: String,
    enum: ['high', 'medium', 'low', 'none'],
    default: 'none',
  },

  // Day-over-day status of this entity's risk (tracks the primary risk)
  riskStatus: {
    type: String,
    required: true,
    enum: ['new', 'continuing', 'resolved', 'escalated'],
    default: 'new',
  },

  // Priority — DENORMALIZED copy. sprint_risks.prioritizedRisks[] is the source
  // of truth; this is written back during sprint aggregation (Phase 3.4).
  priority: {
    type: String,
    enum: ['P1', 'P2', 'P3', null],
    default: null,
  },

  // Detection timestamp
  detectedAt: {
    type: Date,
    default: Date.now,
    index: true,
  },

  // LLM analysis metadata. `missingDependencyRiskFlag` is set by the pure-LLM
  // audit: true when the entity had a blocked/cross-repo drift but the LLM
  // produced no dependency_block risk (flag only — nothing is fabricated).
  llmMetadata: {
    model: String,
    tokensUsed: Number,
    latencyMs: Number,
    error: String,
    missingDependencyRiskFlag: { type: Boolean, default: false },
  },

  // Reference to previous execution's risk for this entity (for comparison)
  previousRiskId: {
    type: String,
    index: true,
  },
});

// Indexes for efficient queries
issueRiskSchema.index({ sprintId: 1, detectedAt: -1 });
issueRiskSchema.index({ sprintId: 1, entitySeverity: 1 });
issueRiskSchema.index({ sprintId: 1, priority: 1 });
issueRiskSchema.index({ primaryRiskType: 1 });
issueRiskSchema.index({ 'risks.riskType': 1 });
issueRiskSchema.index({ riskStatus: 1 });
issueRiskSchema.index({ entityType: 1, entityNumber: 1 });

// Virtual: Full repo name
issueRiskSchema.virtual('repoFullName').get(function() {
  return `${this.repoOwner}/${this.repoName}`;
});

// Virtual: Entity identifier
issueRiskSchema.virtual('entityIdentifier').get(function() {
  return `${this.repoOwner}/${this.repoName}#${this.entityNumber}`;
});

// Pre-save: derive primaryRiskType + entitySeverity from the primary risk.
// 'resolved' risks are excluded from the severity rollup — a resolved risk must
// not raise the alarm level (same rule as IssueDrift.overallSeverity).
issueRiskSchema.pre('save', function(next) {
  const primary = (this.risks || []).find(r => r.isPrimary);

  if (primary) {
    this.primaryRiskType = primary.riskType;
    this.entitySeverity = this.riskStatus === 'resolved' ? 'none' : primary.severity;
  } else {
    this.primaryRiskType = null;
    this.entitySeverity = 'none';
  }

  next();
});

// Instance method: Get the primary risk
issueRiskSchema.methods.getPrimaryRisk = function() {
  return (this.risks || []).find(r => r.isPrimary) || null;
};

// Instance method: Get risks by type
issueRiskSchema.methods.getRisksByType = function(riskType) {
  return this.risks.filter(r => r.riskType === riskType);
};

// Static method: Get latest risk for an entity (mirrors IssueDrift.getLatestForEntity)
issueRiskSchema.statics.getLatestForEntity = async function(sprintId, repoOwner, repoName, entityType, entityNumber) {
  return this.findOne({
    sprintId,
    repoOwner,
    repoName,
    entityType,
    entityNumber,
  }).sort({ detectedAt: -1 });
};

// Static method: Get all risks for a sprint (with optional filters)
issueRiskSchema.statics.getForSprint = async function(sprintId, filters = {}) {
  const query = { sprintId };

  if (filters.severity) {
    query.entitySeverity = filters.severity;
  }

  if (filters.riskType) {
    query['risks.riskType'] = filters.riskType;
  }

  if (filters.riskStatus) {
    query.riskStatus = filters.riskStatus;
  }

  if (filters.priority) {
    query.priority = filters.priority;
  }

  if (filters.repo) {
    const [owner, name] = filters.repo.split('/');
    query.repoOwner = owner;
    query.repoName = name;
  }

  return this.find(query).sort({ entitySeverity: -1, detectedAt: -1 });
};

module.exports = mongoose.model('IssueRisk', issueRiskSchema);
