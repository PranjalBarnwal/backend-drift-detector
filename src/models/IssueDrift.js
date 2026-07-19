const mongoose = require('mongoose');

/**
 * Issue/PR Drift Detection
 * Stores detected drifts for individual issues and pull requests
 * Updated daily with comparison to previous day's drift
 */
const issueDriftSchema = new mongoose.Schema({
  // Unique identifier
  driftId: {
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
  
  // Entity reference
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
  
  // Detected drifts for this entity
  drifts: [{
    driftType: {
      type: String,
      required: true,
      enum: [
        'review_delay',
        'stale_work',
        'blocked',
        'cross_repo_coordination_issue',
        'unassigned_work',
        'ci_failure',
      ],
    },
    
    severity: {
      type: String,
      required: true,
      enum: ['high', 'medium', 'low'],
    },
    
    // NEW: Track if drift is new, continuing, resolved, or escalated
    driftStatus: {
      type: String,
      required: true,
      enum: ['new', 'continuing', 'resolved', 'escalated'],
      default: 'new',
    },
    
    confidence: {
      type: Number,
      required: true,
      min: 0,
      max: 1,
    },
    
    reasoning: {
      type: String,
      required: true,
    },
    
    // Deterministic metrics (if applicable)
    metrics: {
      daysInState: Number,
      daysSinceLastActivity: Number,
      reviewWaitTime: Number,
      blockerDuration: Number,
      ciFailureDuration: Number,
    },
    
    // Cross-repo impact
    crossRepoImpact: {
      type: Boolean,
      default: false,
    },
    affectedRepos: [String],
    blockedEntities: [{
      repo: String,
      type: String,
      number: Number,
      _id: false,
    }],
    
    // Evidence supporting this drift
    evidence: [{
      type: {
        type: String,
        enum: ['current_state', 'comment', 'timeline_event'],
      },
      source: String, // 'state_field' | 'comment_id' | 'event_id'
      text: String,
      author: String,
      timestamp: Date,
      githubUrl: String,
      field: String, // For state evidence (e.g., 'prDetails.ciStatus')
      _id: false,
    }],
    
    _id: false,
  }],
  
  // Overall severity (highest severity among all drifts)
  overallSeverity: {
    type: String,
    enum: ['high', 'medium', 'low', 'none'],
    default: 'none',
  },
  
  // Detection timestamp
  detectedAt: {
    type: Date,
    default: Date.now,
    index: true,
  },
  
  // LLM analysis metadata
  llmAnalysis: {
    model: String,
    tokensUsed: Number,
    latencyMs: Number,
    error: String,
  },
  
  // Reference to previous day's drift (for comparison)
  previousDriftId: {
    type: String,
    index: true,
  },
});

// Indexes for efficient queries
issueDriftSchema.index({ sprintId: 1, detectedAt: -1 });
issueDriftSchema.index({ sprintId: 1, repoOwner: 1, repoName: 1 });
issueDriftSchema.index({ sprintId: 1, overallSeverity: 1 });
issueDriftSchema.index({ 'drifts.driftType': 1 });
issueDriftSchema.index({ 'drifts.severity': 1 });
issueDriftSchema.index({ 'drifts.driftStatus': 1 });
issueDriftSchema.index({ entityType: 1, entityNumber: 1 });

// Virtual: Full repo name
issueDriftSchema.virtual('repoFullName').get(function() {
  return `${this.repoOwner}/${this.repoName}`;
});

// Virtual: Entity identifier
issueDriftSchema.virtual('entityIdentifier').get(function() {
  return `${this.repoOwner}/${this.repoName}#${this.entityNumber}`;
});

// Pre-save middleware: Calculate overall severity
// NOTE: 'resolved' drifts (problems present yesterday but fixed today) are
// excluded from the rollup — a resolved issue must not raise the alarm level.
issueDriftSchema.pre('save', function(next) {
  const activeDrifts = (this.drifts || []).filter(d => d.driftStatus !== 'resolved');

  if (activeDrifts.length > 0) {
    // Priority: high > medium > low
    const severities = activeDrifts.map(d => d.severity);

    if (severities.includes('high')) {
      this.overallSeverity = 'high';
    } else if (severities.includes('medium')) {
      this.overallSeverity = 'medium';
    } else {
      this.overallSeverity = 'low';
    }
  } else {
    // No active drifts — either no drifts at all, or only resolved ones
    this.overallSeverity = 'none';
  }

  next();
});

// Instance method: Get drifts by type
issueDriftSchema.methods.getDriftsByType = function(driftType) {
  return this.drifts.filter(d => d.driftType === driftType);
};

// Instance method: Get drifts by severity
issueDriftSchema.methods.getDriftsBySeverity = function(severity) {
  return this.drifts.filter(d => d.severity === severity);
};

// Instance method: Get drifts by status
issueDriftSchema.methods.getDriftsByStatus = function(status) {
  return this.drifts.filter(d => d.driftStatus === status);
};

// Instance method: Check if entity has cross-repo impact
issueDriftSchema.methods.hasCrossRepoImpact = function() {
  return this.drifts.some(d => d.crossRepoImpact === true);
};

// Static method: Get latest drift for an entity
issueDriftSchema.statics.getLatestForEntity = async function(sprintId, repoOwner, repoName, entityType, entityNumber) {
  return this.findOne({
    sprintId,
    repoOwner,
    repoName,
    entityType,
    entityNumber,
  }).sort({ detectedAt: -1 });
};

// Static method: Get all drifts for a sprint
issueDriftSchema.statics.getForSprint = async function(sprintId, filters = {}) {
  const query = { sprintId };
  
  if (filters.severity) {
    query.overallSeverity = filters.severity;
  }
  
  if (filters.driftType) {
    query['drifts.driftType'] = filters.driftType;
  }
  
  if (filters.driftStatus) {
    query['drifts.driftStatus'] = filters.driftStatus;
  }
  
  if (filters.repo) {
    const [owner, name] = filters.repo.split('/');
    query.repoOwner = owner;
    query.repoName = name;
  }
  
  return this.find(query).sort({ overallSeverity: -1, detectedAt: -1 });
};

// Static method: Get drift statistics for a sprint
issueDriftSchema.statics.getSprintStatistics = async function(sprintId) {
  const drifts = await this.find({ sprintId });
  
  const stats = {
    totalEntities: drifts.length,
    totalDrifts: 0,
    bySeverity: { high: 0, medium: 0, low: 0 },
    byType: {},
    byStatus: { new: 0, continuing: 0, resolved: 0, escalated: 0 },
    byRepo: {},
    crossRepoImpactCount: 0,
  };
  
  drifts.forEach(drift => {
    drift.drifts.forEach(d => {
      stats.totalDrifts++;
      
      // Count by severity
      stats.bySeverity[d.severity]++;
      
      // Count by type
      stats.byType[d.driftType] = (stats.byType[d.driftType] || 0) + 1;
      
      // Count by status
      stats.byStatus[d.driftStatus]++;
      
      // Count cross-repo impact
      if (d.crossRepoImpact) {
        stats.crossRepoImpactCount++;
      }
    });
    
    // Count by repo
    const repo = `${drift.repoOwner}/${drift.repoName}`;
    stats.byRepo[repo] = (stats.byRepo[repo] || 0) + drift.drifts.length;
  });
  
  return stats;
};

module.exports = mongoose.model('IssueDrift', issueDriftSchema);
