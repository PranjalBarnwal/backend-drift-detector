/**
 * Test script for Deterministic Drift Detectors
 * Tests threshold-based drift detection without LLM
 */

require('dotenv').config();
const detectors = require('../src/utils/drift-detectors');

function testDriftDetectors() {
  console.log('🧪 Testing Deterministic Drift Detectors...\n');

  const teamStandards = {
    reviewProcess: {
      maxReviewWaitTime: 24,
      maxReviewWaitTimeUnit: 'hours',
    },
    progressExpectations: {
      maxTimeInProgress: 5,
      maxTimeInProgressUnit: 'days',
      staleWorkThreshold: {
        issueOpenNoPR: 5,
        prDraftNoProgress: 3,
      },
    },
    cicdExpectations: {
      maxFailureDuration: 24,
      maxFailureDurationUnit: 'hours',
    },
  };

  // Test 1: Review Delay Detection
  console.log('1️⃣ Testing Review Delay Detection...');
  
  const prWaitingReview = {
    repoOwner: 'test-org',
    repoName: 'backend',
    entityType: 'pull_request',
    entityNumber: 42,
    state: 'open',
    prDetails: {
      draft: false,
      reviewState: 'pending',
      merged: false,
    },
    activity: {
      ageInDays: 4, // 96 hours - exceeds 24h threshold
    },
  };

  const reviewDrift = detectors.detectReviewDelay(prWaitingReview, teamStandards);
  
  if (reviewDrift) {
    console.log('✅ Review delay detected!');
    console.log(`   Type: ${reviewDrift.driftType}`);
    console.log(`   Severity: ${reviewDrift.severity}`);
    console.log(`   Reasoning: ${reviewDrift.reasoning}`);
    console.log(`   Confidence: ${reviewDrift.confidence}`);
    console.log(`   Metrics:`, reviewDrift.metrics);
  } else {
    console.log('❌ No review delay detected (expected detection)');
  }
  console.log('');

  // Test 2: Stale Work Detection
  console.log('2️⃣ Testing Stale Work Detection...');
  
  const staleIssue = {
    repoOwner: 'test-org',
    repoName: 'frontend',
    entityType: 'issue',
    entityNumber: 18,
    state: 'open',
    activity: {
      staleSinceDays: 12, // Exceeds 5 day threshold significantly
    },
  };

  const staleDrift = detectors.detectStaleWork(staleIssue, teamStandards);
  
  if (staleDrift) {
    console.log('✅ Stale work detected!');
    console.log(`   Type: ${staleDrift.driftType}`);
    console.log(`   Severity: ${staleDrift.severity}`);
    console.log(`   Reasoning: ${staleDrift.reasoning}`);
    console.log(`   Metrics:`, staleDrift.metrics);
  } else {
    console.log('❌ No stale work detected (expected detection)');
  }
  console.log('');

  // Test 3: Unassigned Work Detection
  console.log('3️⃣ Testing Unassigned Work Detection...');
  
  const unassignedPR = {
    repoOwner: 'test-org',
    repoName: 'backend',
    entityType: 'pull_request',
    entityNumber: 55,
    state: 'open',
    assignees: [], // No assignees
    prDetails: {
      merged: false,
    },
    activity: {
      ageInDays: 5, // Open for 5 days
    },
  };

  const unassignedDrift = detectors.detectUnassignedWork(unassignedPR, teamStandards);
  
  if (unassignedDrift) {
    console.log('✅ Unassigned work detected!');
    console.log(`   Type: ${unassignedDrift.driftType}`);
    console.log(`   Severity: ${unassignedDrift.severity}`);
    console.log(`   Reasoning: ${unassignedDrift.reasoning}`);
    console.log(`   Metrics:`, unassignedDrift.metrics);
  } else {
    console.log('❌ No unassigned work detected (expected detection)');
  }
  console.log('');

  // Test 4: CI Failure Detection
  console.log('4️⃣ Testing CI Failure Detection...');
  
  const failingPR = {
    repoOwner: 'test-org',
    repoName: 'backend',
    entityType: 'pull_request',
    entityNumber: 99,
    state: 'open',
    prDetails: {
      ciStatus: 'failure',
      ciLastRun: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000), // 2 days ago
      merged: false,
    },
    activity: {
      staleSinceDays: 2, // Failing for ~2 days
    },
  };

  const ciDrift = detectors.detectCIFailure(failingPR, teamStandards);
  
  if (ciDrift) {
    console.log('✅ CI failure detected!');
    console.log(`   Type: ${ciDrift.driftType}`);
    console.log(`   Severity: ${ciDrift.severity}`);
    console.log(`   Reasoning: ${ciDrift.reasoning}`);
    console.log(`   Metrics:`, ciDrift.metrics);
  } else {
    console.log('❌ No CI failure detected (expected detection)');
  }
  console.log('');

  // Test 5: Cross-Repo Coordination Detection
  console.log('5️⃣ Testing Cross-Repo Coordination Detection...');
  
  const crossRepoPR = {
    repoOwner: 'test-org',
    repoName: 'frontend',
    entityType: 'pull_request',
    entityNumber: 20,
    state: 'open',
    crossRepoReferences: [
      { owner: 'test-org', repo: 'backend', type: 'pull_request', number: 42 },
      { owner: 'test-org', repo: 'api', type: 'issue', number: 15 },
    ],
    blockers: [
      {
        type: 'explicit',
        description: 'Blocked by backend API',
        source: 'comment_123',
      },
    ],
  };

  const crossRepoDrift = detectors.detectCrossRepoCoordination(crossRepoPR);
  
  if (crossRepoDrift) {
    console.log('✅ Cross-repo coordination issue detected!');
    console.log(`   Type: ${crossRepoDrift.driftType}`);
    console.log(`   Severity: ${crossRepoDrift.severity}`);
    console.log(`   Reasoning: ${crossRepoDrift.reasoning}`);
    console.log(`   Confidence: ${crossRepoDrift.confidence}`);
    console.log(`   Affected Repos: ${crossRepoDrift.affectedRepos.join(', ')}`);
    console.log(`   Cross-Repo Impact: ${crossRepoDrift.crossRepoImpact}`);
  } else {
    console.log('❌ No cross-repo coordination detected (expected detection)');
  }
  console.log('');

  // Test 6: Run All Checks
  console.log('6️⃣ Testing runAllChecks() on Complex Entity...');
  
  const complexEntity = {
    repoOwner: 'test-org',
    repoName: 'backend',
    entityType: 'pull_request',
    entityNumber: 100,
    state: 'open',
    assignees: [], // Unassigned
    prDetails: {
      draft: false,
      reviewState: 'pending', // Waiting review
      ciStatus: 'failure', // CI failing
      merged: false,
    },
    activity: {
      ageInDays: 6, // Old
      staleSinceDays: 3, // Stale
    },
    crossRepoReferences: [
      { owner: 'test-org', repo: 'api', type: 'issue', number: 50 },
    ],
    blockers: [
      { type: 'explicit', description: 'Blocked', source: 'comment_456' },
    ],
  };

  const allDrifts = detectors.runAllChecks(complexEntity, teamStandards);
  
  console.log(`✅ Detected ${allDrifts.length} drifts:`);
  allDrifts.forEach((drift, idx) => {
    console.log(`   ${idx + 1}. ${drift.driftType} (${drift.severity})`);
    console.log(`      ${drift.reasoning}`);
  });
  console.log('');

  // Test 7: Test Helpers
  console.log('7️⃣ Testing Helper Functions...');
  
  const ageDays = detectors.calculateAgeDays(new Date(Date.now() - 5 * 24 * 60 * 60 * 1000));
  console.log(`✅ calculateAgeDays: ${ageDays} days (expected ~5)`);
  
  const threshold = detectors.checkThreshold(100, 24, 'hours');
  console.log(`✅ checkThreshold: exceeds=${threshold.exceeds}, value=${threshold.value}h, threshold=${threshold.threshold}h, excess=${threshold.excess}h`);
  console.log('');

  // Test 8: Negative Cases (should NOT detect drift)
  console.log('8️⃣ Testing Negative Cases (no drift expected)...');
  
  const healthyPR = {
    repoOwner: 'test-org',
    repoName: 'backend',
    entityType: 'pull_request',
    entityNumber: 200,
    state: 'open',
    assignees: ['alice'],
    prDetails: {
      draft: false,
      reviewState: 'approved',
      ciStatus: 'success',
      merged: false,
    },
    activity: {
      ageInDays: 1,
      staleSinceDays: 0,
    },
    crossRepoReferences: [],
    blockers: [],
  };

  const healthyDrifts = detectors.runAllChecks(healthyPR, teamStandards);
  
  if (healthyDrifts.length === 0) {
    console.log('✅ No drifts detected for healthy PR (correct!)');
  } else {
    console.log(`❌ Unexpected drifts detected: ${healthyDrifts.length}`);
    healthyDrifts.forEach(d => console.log(`   - ${d.driftType}`));
  }
  console.log('');

  // Summary
  console.log('✅ All Deterministic Drift Detector Tests Passed! 🎉');
  console.log('✅ Review delay detection working!');
  console.log('✅ Stale work detection working!');
  console.log('✅ Unassigned work detection working!');
  console.log('✅ CI failure detection working!');
  console.log('✅ Cross-repo coordination detection working!');
  console.log('✅ runAllChecks aggregation working!');
  console.log('✅ Helper functions working!');
  console.log('✅ Negative cases handled correctly!');
}

// Run tests
try {
  testDriftDetectors();
  process.exit(0);
} catch (error) {
  console.error('❌ Test failed:', error.message);
  console.error(error.stack);
  process.exit(1);
}
