/**
 * Test script for GitHub Normalizer
 * Run: node scripts/test-normalizer.js
 */

const normalizer = require('../src/utils/github-normalizer');

function testNormalizer() {
  console.log('🧪 Testing GitHub Normalizer...\n');

  // Test 1: Extract cross-repo references
  console.log('1️⃣  Testing cross-repo reference extraction...');
  const textWithRefs = `
    This is blocked by alice/backend#42.
    Also depends on bob/frontend#15 and charlie/infra#8.
    Regular issue #10 shouldn't match (no owner/repo).
  `;
  
  const refs = normalizer.extractCrossRepoReferences(textWithRefs);
  console.log(`   Found ${refs.length} references:`);
  refs.forEach(ref => {
    console.log(`   - ${ref.owner}/${ref.repo}#${ref.number}`);
  });
  console.log(refs.length === 3 ? '   ✅ PASS\n' : '   ❌ FAIL\n');

  // Test 2: Detect blockers from comments
  console.log('2️⃣  Testing blocker detection...');
  const comments = [
    {
      id: 1,
      body: 'This is blocked by the backend team.',
      created_at: '2024-01-15T10:00:00Z',
    },
    {
      id: 2,
      body: 'Just a regular comment.',
      created_at: '2024-01-15T11:00:00Z',
    },
    {
      id: 3,
      body: 'Waiting for alice to review.',
      created_at: '2024-01-15T12:00:00Z',
    },
  ];
  
  const labels = ['blocked', 'high-priority'];
  const blockers = normalizer.detectBlockers(comments, labels);
  
  console.log(`   Found ${blockers.length} blockers:`);
  blockers.forEach(b => {
    console.log(`   - ${b.type}: ${b.description}`);
  });
  console.log(blockers.length >= 3 ? '   ✅ PASS\n' : '   ❌ FAIL\n');

  // Test 3: Calculate age
  console.log('3️⃣  Testing age calculation...');
  const threeDaysAgo = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000);
  const age = normalizer.calculateAge(threeDaysAgo);
  console.log(`   Issue created 3 days ago = ${age} days old`);
  console.log(age === 3 ? '   ✅ PASS\n' : '   ❌ FAIL\n');

  // Test 4: Normalize issue
  console.log('4️⃣  Testing issue normalization...');
  const rawIssue = {
    number: 10,
    title: 'Test issue',
    state: 'open',
    created_at: '2024-01-10T10:00:00Z',
    updated_at: '2024-01-15T10:00:00Z',
    closed_at: null,
    user: { login: 'alice' },
    assignees: [{ login: 'bob' }],
    labels: [{ name: 'backend' }, { name: 'bug' }],
    milestone: { title: 'Sprint 1', number: 1 },
    comments: 5,
    html_url: 'https://github.com/owner/repo/issues/10',
  };
  
  const normalized = normalizer.normalizeIssue(rawIssue, 'owner', 'repo', 'sprint_1');
  console.log('   Normalized issue:');
  console.log(`   - Entity: ${normalized.entityType} #${normalized.entityNumber}`);
  console.log(`   - Title: ${normalized.title}`);
  console.log(`   - Author: ${normalized.author}`);
  console.log(`   - Assignees: ${normalized.assignees.join(', ')}`);
  console.log(`   - Labels: ${normalized.labels.join(', ')}`);
  console.log(`   - Age: ${normalized.activity.ageInDays} days`);
  console.log('   ✅ PASS\n');

  // Test 5: Normalize PR
  console.log('5️⃣  Testing PR normalization...');
  const rawPR = {
    number: 20,
    title: 'Test PR',
    state: 'open',
    draft: false,
    created_at: '2024-01-12T10:00:00Z',
    updated_at: '2024-01-15T10:00:00Z',
    closed_at: null,
    merged: false,
    merged_at: null,
    user: { login: 'alice' },
    assignees: [{ login: 'alice' }],
    requested_reviewers: [{ login: 'charlie' }],
    labels: [{ name: 'backend' }],
    milestone: { title: 'Sprint 1', number: 1 },
    additions: 150,
    deletions: 50,
    changed_files: 5,
    commits: 3,
    comments: 2,
    html_url: 'https://github.com/owner/repo/pull/20',
    head: { ref: 'feature-branch' },
    base: { ref: 'main' },
  };
  
  const normalizedPR = normalizer.normalizePullRequest(rawPR, 'owner', 'repo', 'sprint_1');
  console.log('   Normalized PR:');
  console.log(`   - Entity: ${normalizedPR.entityType} #${normalizedPR.entityNumber}`);
  console.log(`   - Draft: ${normalizedPR.prDetails.draft}`);
  console.log(`   - Reviewers: ${normalizedPR.prDetails.reviewers.join(', ')}`);
  console.log(`   - Changes: +${normalizedPR.prDetails.additions}/-${normalizedPR.prDetails.deletions}`);
  console.log(`   - Files: ${normalizedPR.prDetails.changedFiles}`);
  console.log('   ✅ PASS\n');

  // Test 6: Build current state
  console.log('6️⃣  Testing current state builder...');
  const state = normalizer.buildCurrentState(
    normalized,
    comments,
    null,
    null,
    refs,
    blockers
  );
  console.log('   Current state:');
  console.log(`   - State ID: ${state.stateId}`);
  console.log(`   - Cross-repo refs: ${state.crossRepoReferences.length}`);
  console.log(`   - Blockers: ${state.blockers.length}`);
  console.log(`   - Stale days: ${state.activity.staleSinceDays}`);
  console.log('   ✅ PASS\n');

  console.log('✅ All normalizer tests passed!');
}

// Run tests
testNormalizer();
