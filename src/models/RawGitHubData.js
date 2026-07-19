const mongoose = require('mongoose');

/**
 * Stores raw GitHub API responses for traceability and debugging
 * Allows re-normalization without re-fetching from GitHub
 */
const rawGitHubDataSchema = new mongoose.Schema({
  sprintId: {
    type: String,
    required: true,
    index: true,
  },
  executionId: {
    type: String,
    required: true,
    index: true,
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
  
  // Data type
  dataType: {
    type: String,
    required: true,
    enum: ['issue', 'pull_request', 'comment', 'timeline', 'milestone'],
  },
  
  // GitHub entity ID
  githubId: {
    type: Number,
    required: true,
  },
  
  // Raw GitHub response (stored as-is)
  rawData: {
    type: mongoose.Schema.Types.Mixed,
    required: true,
  },
  
  // Metadata
  fetchedAt: {
    type: Date,
    default: Date.now,
  },
  apiEndpoint: String,
  eTag: String, // For efficient re-fetching
});

// Compound index for efficient queries
rawGitHubDataSchema.index({ sprintId: 1, repoOwner: 1, repoName: 1, dataType: 1 });
rawGitHubDataSchema.index({ executionId: 1, dataType: 1 });
rawGitHubDataSchema.index({ githubId: 1, dataType: 1 });

module.exports = mongoose.model('RawGitHubData', rawGitHubDataSchema);
