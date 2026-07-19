const mongoose = require('mongoose');

/**
 * Current state of all entities (issues, PRs) in the sprint
 * Updated on each collection run - represents "now"
 */
const currentStateSchema = new mongoose.Schema({
  sprintId: {
    type: String,
    required: true,
    index: true,
  },
  executionId: {
    type: String,
    required: true,
  },
  
  // Entity identification
  stateId: {
    type: String,
    required: true,
    unique: true,
  },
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
  
  // Basic info
  title: String,
  state: {
    type: String,
    enum: ['open', 'closed'],
  },
  state_reason: String, // 'completed', 'not_planned', 'reopened', null
  createdAt: Date,
  updatedAt: Date,
  closedAt: Date,
  
  // Author
  author: String,
  author_association: String, // 'MEMBER', 'CONTRIBUTOR', 'FIRST_TIME_CONTRIBUTOR', etc.
  
  // Assignees
  assignees: [String],
  
  // Labels
  labels: [String],
  
  // Milestone
  milestone: {
    title: String,
    number: Number,
  },
  
  // PR-specific fields
  prDetails: {
    draft: Boolean,
    mergeable: Boolean,
    mergeable_state: String, // 'clean', 'dirty', 'unstable', 'unknown'
    merged: Boolean,
    mergedAt: Date,
    mergedBy: String,
    reviewers: [String],
    reviewState: String, // 'pending', 'approved', 'changes_requested'
    reviewComments: Number, // Code review comment count
    additions: Number,
    deletions: Number,
    changedFiles: Number,
    commits: Number,
    ciStatus: String, // 'success', 'failure', 'pending', 'none'
    ciLastRun: Date,
    headRef: String,
    baseRef: String,
  },
  
  // Activity metrics
  activity: {
    commentCount: Number,
    lastCommentAt: Date,
    lastActivityAt: Date,
    ageInDays: Number,
    staleSinceDays: Number,
  },
  
  // Cross-repo references
  crossRepoReferences: [{
    owner: String,
    repo: String,
    // Wrap as { type: String } so Mongoose treats this as a real subdocument
    // field named "type" — a bare `type: String` here is read as the element's
    // own SchemaType and collapses the array to [String].
    type: { type: String }, // 'issue' | 'pull_request'
    number: Number,
    _id: false,
  }],

  // Blocker detection
  blockers: [{
    // Same `type` keyword trap as above — must be wrapped, or `blockers`
    // silently becomes an array of strings and every save CastErrors.
    type: { type: String }, // 'explicit', 'implicit', 'ci_failure', 'cross_repo'
    description: String,
    detectedAt: Date,
    source: String, // comment ID or 'ci_status'
    _id: false,
  }],
  
  // GitHub URLs
  githubUrl: String,
  
  // Snapshot timestamp
  snapshotAt: {
    type: Date,
    default: Date.now,
  },
});

// Indexes
currentStateSchema.index({ sprintId: 1, repoOwner: 1, repoName: 1 });
currentStateSchema.index({ sprintId: 1, entityType: 1, state: 1 });
currentStateSchema.index({ stateId: 1 });

// Virtual: Full repo name
currentStateSchema.virtual('repoFullName').get(function() {
  return `${this.repoOwner}/${this.repoName}`;
});

// Instance method: Calculate age
currentStateSchema.methods.calculateAge = function() {
  const now = new Date();
  const created = new Date(this.createdAt);
  this.activity.ageInDays = Math.ceil((now - created) / (1000 * 60 * 60 * 24));
};

module.exports = mongoose.model('CurrentState', currentStateSchema);
