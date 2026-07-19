const mongoose = require('mongoose');

/**
 * Sprint-Level Drift Aggregation
 * Aggregated patterns and cross-repo issues across the entire sprint
 * Updated daily with comparison to previous day's sprint drift
 */
const sprintDriftSchema = new mongoose.Schema({
  // Unique identifier
  sprintDriftId: {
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
  
  // Detected patterns across the sprint
  patterns: [{
    patternType: {
      type: String,
      required: true,
      // Common patterns TPMs look for
      enum: [
        'review_bottleneck',
        'dependency_blocking',
        'ci_instability',
        'scope_creep',
        'team_capacity_issue',
        'coordination_failure',
        'stale_work_accumulation',
        'high_wip',
        'delivery_at_risk',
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
    
    // NEW: Track if pattern is new, continuing, resolved, or escalated
    patternStatus: {
      type: String,
      required: true,
      enum: ['new', 'continuing', 'resolved', 'escalated'],
      default: 'new',
    },
    
    // How many entities affected
    affectedCount: Number,
    
    // Which repos are affected
    affectedRepos: [String],
    
    // Trend comparison with yesterday
    trend: String,
    
    // Confidence in pattern detection
    confidence: {
      type: Number,
      min: 0,
      max: 1,
    },
    
    _id: false,
  }],
  
  // Cross-repository coordination issues
  crossRepoIssues: [{
    description: {
      type: String,
      required: true,
    },
    
    affectedRepos: {
      type: [String],
      required: true,
    },
    
    severity: {
      type: String,
      required: true,
      enum: ['high', 'medium', 'low'],
    },
    
    // NEW: Track status
    status: {
      type: String,
      required: true,
      enum: ['new', 'continuing', 'resolved', 'escalated'],
      default: 'new',
    },
    
    // Affected entities
    blockedEntities: [{
      repo: { type: String },
      type: { type: String },
      number: { type: Number },
      _id: false,
    }],
    
    _id: false,
  }],
  
  // Overall sprint health assessment
  overallHealth: {
    type: String,
    required: true,
    enum: ['healthy', 'at_risk', 'critical', 'unknown'],
    default: 'unknown',
  },
  
  // Summary statistics
  summary: {
    totalIssueDrifts: {
      type: Number,
      default: 0,
    },
    totalDrifts: {
      type: Number,
      default: 0,
    },
    driftsByType: {
      type: Map,
      of: Number,
      default: {},
    },
    driftsBySeverity: {
      high: { type: Number, default: 0 },
      medium: { type: Number, default: 0 },
      low: { type: Number, default: 0 },
    },
    driftsByStatus: {
      new: { type: Number, default: 0 },
      continuing: { type: Number, default: 0 },
      resolved: { type: Number, default: 0 },
      escalated: { type: Number, default: 0 },
    },
    driftsByRepo: {
      type: Map,
      of: Number,
      default: {},
    },
    crossRepoImpactCount: {
      type: Number,
      default: 0,
    },
  },
  
  // Sprint context (for reference)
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
  
  // Entities with drift
  affectedEntities: [{
    repo: { type: String },
    type: { type: String },
    number: { type: Number },
    title: { type: String },
    severity: { type: String },
    _id: false,
  }],
  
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
  
  // Reference to previous day's sprint drift (for comparison)
  previousSprintDriftId: {
    type: String,
    index: true,
  },
});

// Indexes for efficient queries
sprintDriftSchema.index({ sprintId: 1, detectedAt: -1 });
sprintDriftSchema.index({ overallHealth: 1 });
sprintDriftSchema.index({ 'patterns.patternType': 1 });
sprintDriftSchema.index({ 'patterns.severity': 1 });
sprintDriftSchema.index({ 'patterns.patternStatus': 1 });

// Virtual: Is sprint at risk?
sprintDriftSchema.virtual('isAtRisk').get(function() {
  return this.overallHealth === 'at_risk' || this.overallHealth === 'critical';
});

// Virtual: Has critical patterns?
sprintDriftSchema.virtual('hasCriticalPatterns').get(function() {
  return this.patterns.some(p => p.severity === 'high');
});

// Instance method: Get patterns by type
sprintDriftSchema.methods.getPatternsByType = function(patternType) {
  return this.patterns.filter(p => p.patternType === patternType);
};

// Instance method: Get patterns by severity
sprintDriftSchema.methods.getPatternsBySeverity = function(severity) {
  return this.patterns.filter(p => p.severity === severity);
};

// Instance method: Get patterns by status
sprintDriftSchema.methods.getPatternsByStatus = function(status) {
  return this.patterns.filter(p => p.patternStatus === status);
};

// Instance method: Get new patterns (not present yesterday)
sprintDriftSchema.methods.getNewPatterns = function() {
  return this.patterns.filter(p => p.patternStatus === 'new');
};

// Instance method: Get escalated patterns (worse than yesterday)
sprintDriftSchema.methods.getEscalatedPatterns = function() {
  return this.patterns.filter(p => p.patternStatus === 'escalated');
};

// Instance method: Get cross-repo issues by severity
sprintDriftSchema.methods.getCrossRepoIssuesBySeverity = function(severity) {
  return this.crossRepoIssues.filter(i => i.severity === severity);
};

// Static method: Get latest sprint drift
sprintDriftSchema.statics.getLatest = async function(sprintId) {
  return this.findOne({ sprintId }).sort({ detectedAt: -1 });
};

// Static method: Get sprint drift history
sprintDriftSchema.statics.getHistory = async function(sprintId, limit = 10) {
  return this.find({ sprintId })
    .sort({ detectedAt: -1 })
    .limit(limit);
};

// Static method: Compare with previous day
sprintDriftSchema.statics.compareWithPrevious = async function(currentSprintDriftId) {
  const current = await this.findOne({ sprintDriftId: currentSprintDriftId });
  if (!current || !current.previousSprintDriftId) {
    return null;
  }
  
  const previous = await this.findOne({ sprintDriftId: current.previousSprintDriftId });
  if (!previous) {
    return null;
  }
  
  return {
    current,
    previous,
    comparison: {
      healthChange: {
        from: previous.overallHealth,
        to: current.overallHealth,
        improved: this._healthScore(current.overallHealth) > this._healthScore(previous.overallHealth),
        worsened: this._healthScore(current.overallHealth) < this._healthScore(previous.overallHealth),
      },
      patternChanges: {
        new: current.patterns.filter(p => p.patternStatus === 'new').length,
        resolved: current.patterns.filter(p => p.patternStatus === 'resolved').length,
        escalated: current.patterns.filter(p => p.patternStatus === 'escalated').length,
        continuing: current.patterns.filter(p => p.patternStatus === 'continuing').length,
      },
      driftChanges: {
        previousTotal: previous.summary.totalDrifts,
        currentTotal: current.summary.totalDrifts,
        change: current.summary.totalDrifts - previous.summary.totalDrifts,
        percentChange: previous.summary.totalDrifts > 0
          ? ((current.summary.totalDrifts - previous.summary.totalDrifts) / previous.summary.totalDrifts * 100).toFixed(1)
          : 'N/A',
      },
    },
  };
};

// Helper: Convert health to numeric score for comparison
sprintDriftSchema.statics._healthScore = function(health) {
  const scores = { healthy: 3, at_risk: 2, critical: 1, unknown: 0 };
  return scores[health] || 0;
};

module.exports = mongoose.model('SprintDrift', sprintDriftSchema);
