const mongoose = require('mongoose');

/**
 * Normalized event representation across all GitHub entities
 * Common schema for issues, PRs, comments, reviews, etc.
 */
const normalizedEventSchema = new mongoose.Schema({
  sprintId: {
    type: String,
    required: true,
    index: true,
  },
  executionId: {
    type: String,
    required: true,
  },
  
  // Event identification
  eventId: {
    type: String,
    required: true,
    unique: true,
  },
  eventType: {
    type: String,
    required: true,
    enum: [
      'issue_created',
      'issue_updated',
      'issue_closed',
      'issue_reopened',
      'issue_assigned',
      'issue_labeled',
      'pr_created',
      'pr_updated',
      'pr_review_requested',
      'pr_reviewed',
      'pr_approved',
      'pr_changes_requested',
      'pr_merged',
      'pr_closed',
      'comment_created',
      'comment_updated',
      'ci_run',
      'cross_repo_reference',
    ],
  },
  
  // Source repository
  repoOwner: {
    type: String,
    required: true,
  },
  repoName: {
    type: String,
    required: true,
  },
  
  // Entity reference
  entityType: {
    type: String,
    required: true,
    enum: ['issue', 'pull_request'],
  },
  entityNumber: {
    type: Number,
    required: true,
  },
  
  // Event details
  timestamp: {
    type: Date,
    required: true,
  },
  actor: String, // GitHub username
  
  // Event-specific data
  eventData: mongoose.Schema.Types.Mixed,
  
  // Cross-repo references detected
  crossRepoReferences: [{
    owner: String,
    repo: String,
    // Wrap as { type: String } — a bare `type: String` is read by Mongoose as
    // this array element's SchemaType and collapses it to [String].
    type: { type: String }, // 'issue' | 'pull_request'
    number: Number,
    _id: false,
  }],
  
  // Metadata
  processedAt: {
    type: Date,
    default: Date.now,
  },
});

// Indexes for efficient queries
normalizedEventSchema.index({ sprintId: 1, timestamp: -1 });
normalizedEventSchema.index({ sprintId: 1, repoOwner: 1, repoName: 1, entityNumber: 1 });
normalizedEventSchema.index({ eventType: 1, timestamp: -1 });
normalizedEventSchema.index({ 'crossRepoReferences.owner': 1, 'crossRepoReferences.repo': 1 });

module.exports = mongoose.model('NormalizedEvent', normalizedEventSchema);
