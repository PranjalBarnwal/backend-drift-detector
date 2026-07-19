const logger = require('./logger');

/**
 * GitHub Data Normalizer
 * Converts raw GitHub API responses to normalized formats
 */

/**
 * Normalize GitHub issue to common format
 */
function normalizeIssue(rawIssue, repoOwner, repoName, sprintId) {
  return {
    repoOwner,
    repoName,
    entityType: 'issue',
    entityNumber: rawIssue.number,
    
    title: rawIssue.title,
    state: rawIssue.state,
    state_reason: rawIssue.state_reason, // 'completed', 'not_planned', 'reopened', null
    createdAt: new Date(rawIssue.created_at),
    updatedAt: new Date(rawIssue.updated_at),
    closedAt: rawIssue.closed_at ? new Date(rawIssue.closed_at) : null,
    
    author: rawIssue.user?.login,
    author_association: rawIssue.author_association, // 'MEMBER', 'CONTRIBUTOR', etc.
    assignees: (rawIssue.assignees || []).map(a => a.login),
    labels: (rawIssue.labels || []).map(l => l.name),
    
    milestone: rawIssue.milestone ? {
      title: rawIssue.milestone.title,
      number: rawIssue.milestone.number,
    } : null,
    
    githubUrl: rawIssue.html_url,
    
    activity: {
      commentCount: rawIssue.comments || 0,
      lastActivityAt: new Date(rawIssue.updated_at),
      ageInDays: calculateAge(rawIssue.created_at),
    },
  };
}

/**
 * Normalize GitHub pull request to common format
 */
function normalizePullRequest(rawPR, repoOwner, repoName, sprintId) {
  return {
    repoOwner,
    repoName,
    entityType: 'pull_request',
    entityNumber: rawPR.number,
    
    title: rawPR.title,
    state: rawPR.state,
    createdAt: new Date(rawPR.created_at),
    updatedAt: new Date(rawPR.updated_at),
    closedAt: rawPR.closed_at ? new Date(rawPR.closed_at) : null,
    
    author: rawPR.user?.login,
    author_association: rawPR.author_association, // 'MEMBER', 'CONTRIBUTOR', etc.
    assignees: (rawPR.assignees || []).map(a => a.login),
    labels: (rawPR.labels || []).map(l => l.name),
    
    milestone: rawPR.milestone ? {
      title: rawPR.milestone.title,
      number: rawPR.milestone.number,
    } : null,
    
    prDetails: {
      draft: rawPR.draft || false,
      mergeable: rawPR.mergeable,
      mergeable_state: rawPR.mergeable_state, // 'clean', 'dirty', 'unstable', 'unknown'
      merged: rawPR.merged || false,
      mergedAt: rawPR.merged_at ? new Date(rawPR.merged_at) : null,
      mergedBy: rawPR.merged_by?.login,
      reviewers: (rawPR.requested_reviewers || []).map(r => r.login),
      reviewComments: rawPR.review_comments || 0, // Code review comments
      additions: rawPR.additions || 0,
      deletions: rawPR.deletions || 0,
      changedFiles: rawPR.changed_files || 0,
      commits: rawPR.commits || 0,
      headRef: rawPR.head?.ref,
      baseRef: rawPR.base?.ref,
    },
    
    githubUrl: rawPR.html_url,
    
    activity: {
      commentCount: rawPR.comments || 0,
      lastActivityAt: new Date(rawPR.updated_at),
      ageInDays: calculateAge(rawPR.created_at),
    },
  };
}

/**
 * Determine PR review state from reviews
 */
function getPRReviewState(reviews) {
  if (!reviews || reviews.length === 0) {
    return 'pending';
  }

  // Get latest review per reviewer
  const latestReviews = {};
  reviews.forEach(review => {
    const reviewer = review.user?.login;
    if (reviewer) {
      if (!latestReviews[reviewer] || 
          new Date(review.submitted_at) > new Date(latestReviews[reviewer].submitted_at)) {
        latestReviews[reviewer] = review;
      }
    }
  });

  // Check states
  const states = Object.values(latestReviews).map(r => r.state);
  
  if (states.includes('CHANGES_REQUESTED')) {
    return 'changes_requested';
  }
  if (states.includes('APPROVED')) {
    return 'approved';
  }
  if (states.some(s => s === 'COMMENTED' || s === 'REVIEW_REQUIRED')) {
    return 'pending';
  }
  
  return 'pending';
}

/**
 * Extract cross-repo references from text
 * Matches patterns like: owner/repo#123
 */
function extractCrossRepoReferences(text) {
  if (!text) return [];

  const references = [];
  
  // Pattern: owner/repo#number
  const pattern = /([a-zA-Z0-9_-]+)\/([a-zA-Z0-9_-]+)#(\d+)/g;
  let match;

  while ((match = pattern.exec(text)) !== null) {
    references.push({
      owner: match[1],
      repo: match[2],
      number: parseInt(match[3]),
      type: 'unknown', // Will be determined later if needed
    });
  }

  return references;
}

/**
 * Detect blockers from comments and labels
 */
function detectBlockers(comments, labels, blockerKeywords) {
  // Default keywords if not provided
  const keywords = blockerKeywords || [
    'blocked',
    'blocker',
    'waiting for',
    'waiting on',
    'blocked by',
    'depends on',
  ];

  // Resolution keywords: a later comment containing any of these cancels the
  // blockers raised by earlier comments. Without this, an old "blocked by..."
  // comment lives forever and no amount of "resolved" follow-up clears it.
  const resolutionKeywords = [
    'unblocked',
    'unblock',
    'no longer blocked',
    'no longer blocking',
    'resolved',
    'is resolved',
    'blocker resolved',
    'blocker cleared',
    'cleared',
  ];

  // Label-based blockers are current-state (a label is present now or it isn't),
  // so they're not subject to comment-based resolution.
  const labelBlockers = [];
  if (labels) {
    const blockerLabels = labels.filter(label =>
      keywords.some(keyword => label.toLowerCase().includes(keyword))
    );

    blockerLabels.forEach(label => {
      labelBlockers.push({
        type: 'explicit',
        description: `Labeled as: ${label}`,
        detectedAt: new Date(),
        source: 'label',
      });
    });
  }

  // Comment-based blockers are a timeline: walk comments oldest→newest and
  // track only the blockers that are still active. A resolution comment clears
  // the ones raised before it.
  let activeCommentBlockers = [];
  if (comments && Array.isArray(comments)) {
    const ordered = [...comments].sort(
      (a, b) => new Date(a.created_at) - new Date(b.created_at)
    );

    ordered.forEach(comment => {
      const body = comment.body?.toLowerCase() || '';

      // A resolution signal cancels everything raised before this comment.
      const mentionsResolution = resolutionKeywords.some(kw => body.includes(kw));
      if (mentionsResolution) {
        activeCommentBlockers = [];
        return; // don't also treat the resolving comment as a new blocker
      }

      const mentionsBlocker = keywords.some(keyword =>
        body.includes(keyword.toLowerCase())
      );

      if (mentionsBlocker) {
        const sentences = comment.body.split(/[.!?]\s/);
        const blockerSentence = sentences.find(s =>
          keywords.some(kw => s.toLowerCase().includes(kw.toLowerCase()))
        );

        activeCommentBlockers.push({
          type: 'explicit',
          description: blockerSentence?.trim() || 'Blocker mentioned in comment',
          detectedAt: new Date(comment.created_at),
          source: `comment_${comment.id}`,
        });
      }
    });
  }

  return [...labelBlockers, ...activeCommentBlockers];
}

/**
 * Calculate age in days
 */
function calculateAge(createdDate) {
  const now = new Date();
  const created = new Date(createdDate);
  const diffMs = now - created;
  const diffDays = Math.ceil(diffMs / (1000 * 60 * 60 * 24));
  return diffDays;
}

/**
 * Calculate stale days (time since last activity)
 */
function calculateStaleDays(lastActivityDate) {
  const now = new Date();
  const lastActivity = new Date(lastActivityDate);
  const diffMs = now - lastActivity;
  const diffDays = Math.ceil(diffMs / (1000 * 60 * 60 * 24));
  return diffDays;
}

/**
 * Build current state from normalized data
 */
function buildCurrentState(normalizedData, comments, reviews, ciStatus, crossRepoRefs, blockers) {
  const state = {
    ...normalizedData,
    
    // Add cross-repo references
    crossRepoReferences: crossRepoRefs || [],
    
    // Add blockers
    blockers: blockers || [],
    
    // Update activity metrics
    activity: {
      ...normalizedData.activity,
      lastCommentAt: comments && comments.length > 0 
        ? new Date(Math.max(...comments.map(c => new Date(c.created_at))))
        : null,
      staleSinceDays: calculateStaleDays(normalizedData.updatedAt),
    },
    
    // Add stateId for unique identification
    stateId: `${normalizedData.repoOwner}_${normalizedData.repoName}_${normalizedData.entityType}_${normalizedData.entityNumber}`,
    
    // Snapshot timestamp
    snapshotAt: new Date(),
  };

  // Add PR-specific data
  if (normalizedData.entityType === 'pull_request' && normalizedData.prDetails) {
    state.prDetails = {
      ...normalizedData.prDetails,
      reviewState: reviews ? getPRReviewState(reviews) : 'pending',
      ciStatus: ciStatus?.state || 'none',
      ciLastRun: ciStatus?.updated_at ? new Date(ciStatus.updated_at) : null,
    };
  }

  return state;
}

/**
 * Create normalized event from raw GitHub data
 */
function createNormalizedEvent(eventType, rawData, repoOwner, repoName, entityType, entityNumber, sprintId, executionId) {
  return {
    eventId: `${sprintId}_${repoOwner}_${repoName}_${entityType}_${entityNumber}_${eventType}_${Date.now()}`,
    eventType,
    sprintId,
    executionId,
    repoOwner,
    repoName,
    entityType,
    entityNumber,
    timestamp: new Date(rawData.created_at || rawData.updated_at || Date.now()),
    actor: rawData.user?.login || rawData.actor?.login,
    eventData: {
      // Store relevant event-specific data
      state: rawData.state,
      action: rawData.action,
      body: rawData.body,
      ...extractRelevantFields(rawData),
    },
    crossRepoReferences: extractCrossRepoReferences(rawData.body || ''),
    processedAt: new Date(),
  };
}

/**
 * Extract relevant fields from raw data based on event type
 */
function extractRelevantFields(rawData) {
  const relevant = {};
  
  // Common fields
  if (rawData.label) relevant.label = rawData.label.name;
  if (rawData.assignee) relevant.assignee = rawData.assignee.login;
  if (rawData.assignees) relevant.assignees = rawData.assignees.map(a => a.login);
  if (rawData.milestone) relevant.milestone = rawData.milestone.title;
  if (rawData.review) relevant.reviewState = rawData.review.state;
  
  return relevant;
}

module.exports = {
  normalizeIssue,
  normalizePullRequest,
  getPRReviewState,
  extractCrossRepoReferences,
  detectBlockers,
  calculateAge,
  calculateStaleDays,
  buildCurrentState,
  createNormalizedEvent,
};
