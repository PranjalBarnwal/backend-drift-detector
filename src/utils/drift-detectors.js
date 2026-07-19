const logger = require('./logger');

/**
 * Deterministic Drift Detectors
 * Threshold-based checks that don't require LLM analysis
 * These are fast, predictable, and cost-free drift detection methods
 */

/**
 * Detect review delay drift
 * PR has been waiting for review longer than team standards allow
 */
function detectReviewDelay(entity, teamStandards) {
  // Only applicable to pull requests
  if (entity.entityType !== 'pull_request') {
    return null;
  }

  // Skip if already merged or closed
  if (entity.state === 'closed' || entity.prDetails?.merged) {
    return null;
  }

  // Skip if not ready for review (draft)
  if (entity.prDetails?.draft) {
    return null;
  }

  // Check if review is pending
  const reviewState = entity.prDetails?.reviewState;
  if (reviewState !== 'pending') {
    return null;
  }

  // Get threshold from team standards
  const maxWaitTime = teamStandards?.reviewProcess?.maxReviewWaitTime || 24;
  const unit = teamStandards?.reviewProcess?.maxReviewWaitTimeUnit || 'hours';

  // Calculate wait time
  const ageInHours = (entity.activity?.ageInDays || 0) * 24;
  const thresholdInHours = unit === 'days' ? maxWaitTime * 24 : maxWaitTime;

  if (ageInHours <= thresholdInHours) {
    return null;
  }

  // Calculate severity
  const excessHours = ageInHours - thresholdInHours;
  let severity = 'low';
  
  if (excessHours >= thresholdInHours * 2) {
    severity = 'high'; // 3x over threshold
  } else if (excessHours >= thresholdInHours) {
    severity = 'medium'; // 2x over threshold
  }

  return {
    driftType: 'review_delay',
    severity,
    confidence: 1.0, // Deterministic = 100% confidence
    reasoning: `PR waiting ${Math.floor(ageInHours)} hours for review, exceeding ${thresholdInHours}h threshold by ${Math.floor(excessHours)}h`,
    metrics: {
      reviewWaitTime: Math.floor(ageInHours),
      threshold: thresholdInHours,
      excessTime: Math.floor(excessHours),
    },
    crossRepoImpact: false,
    affectedRepos: [],
    evidence: [
      {
        type: 'current_state',
        source: 'state_field',
        field: 'prDetails.reviewState',
        text: reviewState,
        timestamp: new Date(),
      },
    ],
  };
}

/**
 * Detect stale work drift
 * Issue or PR has had no activity for longer than acceptable
 */
function detectStaleWork(entity, teamStandards) {
  // Skip closed items
  if (entity.state === 'closed') {
    return null;
  }

  // Skip merged PRs
  if (entity.entityType === 'pull_request' && entity.prDetails?.merged) {
    return null;
  }

  const staleDays = entity.activity?.staleSinceDays || 0;

  // Get thresholds based on entity type and state
  let thresholdDays;
  let thresholdLabel;

  if (entity.entityType === 'issue') {
    thresholdDays = teamStandards?.progressExpectations?.staleWorkThreshold?.issueOpenNoPR || 5;
    thresholdLabel = 'issue open with no PR';
  } else if (entity.entityType === 'pull_request') {
    if (entity.prDetails?.draft) {
      thresholdDays = teamStandards?.progressExpectations?.staleWorkThreshold?.prDraftNoProgress || 3;
      thresholdLabel = 'draft PR with no progress';
    } else {
      thresholdDays = teamStandards?.progressExpectations?.maxTimeInProgress || 5;
      thresholdLabel = 'PR with no activity';
    }
  }

  if (staleDays <= thresholdDays) {
    return null;
  }

  // Calculate severity
  const excessDays = staleDays - thresholdDays;
  let severity = 'low';
  
  if (excessDays >= thresholdDays * 2) {
    severity = 'high'; // 3x stale
  } else if (excessDays >= thresholdDays) {
    severity = 'medium'; // 2x stale
  }

  return {
    driftType: 'stale_work',
    severity,
    confidence: 1.0,
    reasoning: `${entity.entityType} stale for ${staleDays} days (${thresholdLabel} threshold: ${thresholdDays} days)`,
    metrics: {
      daysSinceLastActivity: staleDays,
      threshold: thresholdDays,
      excessDays,
    },
    crossRepoImpact: false,
    affectedRepos: [],
    evidence: [
      {
        type: 'current_state',
        source: 'state_field',
        field: 'activity.staleSinceDays',
        text: `${staleDays} days`,
        timestamp: new Date(),
      },
    ],
  };
}

/**
 * Detect unassigned work drift
 * Work item is in progress but has no assignees
 */
function detectUnassignedWork(entity, teamStandards) {
  // Skip closed items
  if (entity.state === 'closed') {
    return null;
  }

  // Skip merged PRs
  if (entity.entityType === 'pull_request' && entity.prDetails?.merged) {
    return null;
  }

  // Check if assignees exist
  if (entity.assignees && entity.assignees.length > 0) {
    return null;
  }

  // Check age - only flag if item has been open for a while
  const ageInDays = entity.activity?.ageInDays || 0;
  const minAgeForConcern = 1; // Flag after 1 day

  if (ageInDays < minAgeForConcern) {
    return null;
  }

  // Calculate severity based on age
  let severity = 'low';
  
  if (ageInDays >= 7) {
    severity = 'high'; // Unassigned for a week+
  } else if (ageInDays >= 3) {
    severity = 'medium'; // Unassigned for 3+ days
  }

  return {
    driftType: 'unassigned_work',
    severity,
    confidence: 1.0,
    reasoning: `${entity.entityType} open for ${ageInDays} days with no assignees`,
    metrics: {
      daysInState: ageInDays,
    },
    crossRepoImpact: false,
    affectedRepos: [],
    evidence: [
      {
        type: 'current_state',
        source: 'state_field',
        field: 'assignees',
        text: 'empty',
        timestamp: new Date(),
      },
    ],
  };
}

/**
 * Detect CI failure drift
 * PR has failing CI checks
 */
function detectCIFailure(entity, teamStandards) {
  // Only applicable to pull requests
  if (entity.entityType !== 'pull_request') {
    return null;
  }

  // Skip closed or merged PRs
  if (entity.state === 'closed' || entity.prDetails?.merged) {
    return null;
  }

  // Check CI status
  const ciStatus = entity.prDetails?.ciStatus;
  if (ciStatus !== 'failure') {
    return null;
  }

  // Get threshold
  const maxFailureDuration = teamStandards?.cicdExpectations?.maxFailureDuration || 24;
  const unit = teamStandards?.cicdExpectations?.maxFailureDurationUnit || 'hours';

  // Calculate failure duration (use staleSinceDays as proxy since we don't track CI failure time separately)
  const staleDays = entity.activity?.staleSinceDays || 0;
  const failureDurationHours = staleDays * 24;
  const thresholdInHours = unit === 'days' ? maxFailureDuration * 24 : maxFailureDuration;

  // Calculate severity
  let severity = 'high'; // CI failures are always serious
  
  if (failureDurationHours > thresholdInHours * 2) {
    severity = 'high'; // Long-running failure
  } else if (failureDurationHours > thresholdInHours) {
    severity = 'high'; // Exceeding threshold
  } else {
    severity = 'medium'; // Recent failure
  }

  return {
    driftType: 'ci_failure',
    severity,
    confidence: 1.0,
    reasoning: `CI checks failing for approximately ${staleDays} days (threshold: ${thresholdInHours}h)`,
    metrics: {
      ciFailureDuration: failureDurationHours,
      threshold: thresholdInHours,
    },
    crossRepoImpact: false,
    affectedRepos: [],
    evidence: [
      {
        type: 'current_state',
        source: 'state_field',
        field: 'prDetails.ciStatus',
        text: ciStatus,
        timestamp: entity.prDetails?.ciLastRun || new Date(),
      },
    ],
  };
}

/**
 * Detect cross-repo coordination issues
 * Entity references other repos (already detected blockers or cross-repo refs)
 */
function detectCrossRepoCoordination(entity) {
  // Check if entity already has cross-repo references
  const crossRepoRefs = entity.crossRepoReferences || [];
  
  if (crossRepoRefs.length === 0) {
    return null;
  }

  // Check if there are explicit blockers
  const hasBlockers = entity.blockers && entity.blockers.length > 0;

  // Only flag as drift if combined with other signals
  if (!hasBlockers && entity.state === 'closed') {
    return null; // Closed and no blockers = resolved
  }

  // Extract affected repos
  const affectedRepos = [...new Set(crossRepoRefs.map(ref => `${ref.owner}/${ref.repo}`))];

  // Calculate severity
  let severity = 'low';
  
  if (hasBlockers) {
    severity = 'high'; // Has explicit blockers + cross-repo deps
  } else if (affectedRepos.length >= 3) {
    severity = 'medium'; // Multiple repos involved
  }

  return {
    driftType: 'cross_repo_coordination_issue',
    severity,
    confidence: 0.85, // High but not 100% - might be informational
    reasoning: `References ${affectedRepos.length} external repo(s)${hasBlockers ? ' with explicit blockers' : ''}`,
    metrics: {
      crossRepoRefCount: crossRepoRefs.length,
      affectedRepoCount: affectedRepos.length,
    },
    crossRepoImpact: true,
    affectedRepos,
    evidence: [
      {
        type: 'current_state',
        source: 'state_field',
        field: 'crossRepoReferences',
        text: `References: ${affectedRepos.join(', ')}`,
        timestamp: new Date(),
      },
    ],
  };
}

/**
 * Run all deterministic checks on an entity
 * Returns array of detected drifts
 */
function runAllChecks(entity, teamStandards) {
  const drifts = [];

  try {
    // Run each check
    const reviewDelay = detectReviewDelay(entity, teamStandards);
    if (reviewDelay) drifts.push(reviewDelay);

    const staleWork = detectStaleWork(entity, teamStandards);
    if (staleWork) drifts.push(staleWork);

    const unassignedWork = detectUnassignedWork(entity, teamStandards);
    if (unassignedWork) drifts.push(unassignedWork);

    const ciFailure = detectCIFailure(entity, teamStandards);
    if (ciFailure) drifts.push(ciFailure);

    const crossRepoIssue = detectCrossRepoCoordination(entity);
    if (crossRepoIssue) drifts.push(crossRepoIssue);

    logger.debug(`[DriftDetectors] Ran all checks on ${entity.repoOwner}/${entity.repoName}#${entity.entityNumber}: ${drifts.length} drifts detected`);

  } catch (error) {
    logger.error(`[DriftDetectors] Error running checks:`, error.message);
  }

  return drifts;
}

/**
 * Helper: Calculate age in days
 */
function calculateAgeDays(date) {
  const now = new Date();
  const created = new Date(date);
  const diffMs = now - created;
  const diffDays = Math.ceil(diffMs / (1000 * 60 * 60 * 24));
  return diffDays;
}

/**
 * Helper: Check if value exceeds threshold
 */
function checkThreshold(value, threshold, unit = 'hours') {
  const normalizedValue = unit === 'days' ? value * 24 : value;
  const normalizedThreshold = unit === 'days' ? threshold * 24 : threshold;
  
  return {
    exceeds: normalizedValue > normalizedThreshold,
    value: normalizedValue,
    threshold: normalizedThreshold,
    excess: Math.max(0, normalizedValue - normalizedThreshold),
  };
}

module.exports = {
  detectReviewDelay,
  detectStaleWork,
  detectUnassignedWork,
  detectCIFailure,
  detectCrossRepoCoordination,
  runAllChecks,
  calculateAgeDays,
  checkThreshold,
};
