const mongoose = require('mongoose');

const sprintSchema = new mongoose.Schema({
  sprintId: {
    type: String,
    required: true,
    unique: true,
    index: true,
  },
  name: {
    type: String,
    required: true,
  },
  goal: {
    type: String,
    required: true,
  },
  startDate: {
    type: Date,
    required: true,
  },
  endDate: {
    type: Date,
    required: true,
  },
  
  // Multi-repo configuration
  repos: [{
    owner: { type: String, required: true },
    repo: { type: String, required: true },
    milestoneName: { type: String, required: true },
    role: { type: String, required: true }, // backend, frontend, devops, etc.
    _id: false,
  }],
  
  // Team members
  teamMembers: [{
    githubUsername: { type: String, required: true },
    role: String,
    _id: false,
  }],
  
  // Team standards (customizable thresholds)
  teamStandards: {
    reviewProcess: {
      maxReviewWaitTime: { type: Number, default: 24 },
      maxReviewWaitTimeUnit: { type: String, default: 'hours' },
      requiredApprovals: { type: Number, default: 1 },
      customGuidance: String,
    },
    progressExpectations: {
      maxTimeInProgress: { type: Number, default: 5 },
      maxTimeInProgressUnit: { type: String, default: 'days' },
      staleWorkThreshold: {
        issueOpenNoPR: { type: Number, default: 5 },
        prDraftNoProgress: { type: Number, default: 3 },
      },
    },
    cicdExpectations: {
      maxFailureDuration: { type: Number, default: 24 },
      maxFailureDurationUnit: { type: String, default: 'hours' },
    },
    blockerProtocol: {
      blockerKeywords: { 
        type: [String], 
        default: ['blocked', 'blocker', 'waiting for'] 
      },
      maxBlockerDuration: { type: Number, default: 48 },
      maxBlockerDurationUnit: { type: String, default: 'hours' },
    },
  },
  
  // Metadata
  createdAt: {
    type: Date,
    default: Date.now,
  },
  updatedAt: {
    type: Date,
    default: Date.now,
  },
  lastCollectionRun: Date,
  status: {
    type: String,
    enum: ['active', 'completed', 'archived'],
    default: 'active',
  },
});

// Update timestamp on save
sprintSchema.pre('save', function(next) {
  this.updatedAt = new Date();
  next();
});

// Virtual: Full repo names
sprintSchema.virtual('repoFullNames').get(function() {
  return this.repos.map(r => `${r.owner}/${r.repo}`);
});

// Instance method: Get repo by full name
sprintSchema.methods.getRepoConfig = function(owner, repo) {
  return this.repos.find(r => r.owner === owner && r.repo === repo);
};

// Instance method: Check if sprint is active
sprintSchema.methods.isActive = function() {
  const now = new Date();
  return now >= this.startDate && now <= this.endDate;
};

module.exports = mongoose.model('Sprint', sprintSchema);
