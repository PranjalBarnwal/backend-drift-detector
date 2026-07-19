/**
 * Offline unit test for the Stage 2.5 sprint-aggregation pure logic.
 * No MongoDB or OpenAI required.
 *
 * Run: node scripts/test-sprint-aggregation.js
 */

require('dotenv').config();
const assert = require('assert');
const Stage2SprintAggregation = require('../src/stages/stage2-sprint-aggregation');

let passed = 0;
let failed = 0;
function check(name, fn) {
  try { fn(); console.log(`✅ ${name}`); passed++; }
  catch (err) { console.log(`❌ ${name}\n   ${err.message}`); failed++; }
}

const agg = new Stage2SprintAggregation();

console.log('🧪 Testing Sprint Aggregation Logic (offline)...\n');

// Sample issue-level drifts
const issueDrifts = [
  {
    repoOwner: 'org', repoName: 'api', entityType: 'issue', entityNumber: 1,
    entityTitle: 'A', overallSeverity: 'high',
    drifts: [
      { driftType: 'blocked', severity: 'high', driftStatus: 'new', crossRepoImpact: true },
      { driftType: 'stale_work', severity: 'low', driftStatus: 'continuing' },
    ],
  },
  {
    repoOwner: 'org', repoName: 'web', entityType: 'pull_request', entityNumber: 2,
    entityTitle: 'B', overallSeverity: 'medium',
    drifts: [
      { driftType: 'review_delay', severity: 'medium', driftStatus: 'new' },
    ],
  },
];

console.log('1️⃣ Deterministic summary\n');

check('counts total drifts across entities', () => {
  const s = agg._computeSummary(issueDrifts);
  assert.strictEqual(s.totalIssueDrifts, 2);
  assert.strictEqual(s.totalDrifts, 3);
});

check('groups by severity / status / type / repo', () => {
  const s = agg._computeSummary(issueDrifts);
  assert.strictEqual(s.driftsBySeverity.high, 1);
  assert.strictEqual(s.driftsBySeverity.medium, 1);
  assert.strictEqual(s.driftsBySeverity.low, 1);
  assert.strictEqual(s.driftsByStatus.new, 2);
  assert.strictEqual(s.driftsByStatus.continuing, 1);
  assert.strictEqual(s.driftsByType.blocked, 1);
  assert.strictEqual(s.driftsByRepo['org/api'], 2);
  assert.strictEqual(s.crossRepoImpactCount, 1);
});

console.log('\n2️⃣ Heuristic health\n');

check('no drifts => healthy', () => {
  assert.strictEqual(agg._heuristicHealth({ totalDrifts: 0, driftsBySeverity: { high: 0, medium: 0, low: 0 } }), 'healthy');
});
check('one high => at_risk', () => {
  assert.strictEqual(agg._heuristicHealth({ totalDrifts: 1, driftsBySeverity: { high: 1, medium: 0, low: 0 } }), 'at_risk');
});
check('three highs => critical', () => {
  assert.strictEqual(agg._heuristicHealth({ totalDrifts: 3, driftsBySeverity: { high: 3, medium: 0, low: 0 } }), 'critical');
});

console.log('\n3️⃣ Pattern status reconciliation\n');

check('no previous => new', () => {
  const out = agg._reconcilePatternStatus(
    [{ patternType: 'review_bottleneck', description: 'x', severity: 'high' }],
    null
  );
  assert.strictEqual(out[0].patternStatus, 'new');
});

check('same type, higher severity => escalated', () => {
  const prev = { patterns: [{ patternType: 'review_bottleneck', description: 'x', severity: 'low' }] };
  const out = agg._reconcilePatternStatus(
    [{ patternType: 'review_bottleneck', description: 'x', severity: 'high' }],
    prev
  );
  assert.strictEqual(out[0].patternStatus, 'escalated');
});

check('same type, same severity => continuing', () => {
  const prev = { patterns: [{ patternType: 'review_bottleneck', description: 'x', severity: 'high' }] };
  const out = agg._reconcilePatternStatus(
    [{ patternType: 'review_bottleneck', description: 'x', severity: 'high' }],
    prev
  );
  assert.strictEqual(out[0].patternStatus, 'continuing');
});

check('pattern gone today => emitted as resolved', () => {
  const prev = { patterns: [{ patternType: 'ci_instability', description: 'flaky', severity: 'medium' }] };
  const out = agg._reconcilePatternStatus([], prev);
  assert.strictEqual(out.length, 1);
  assert.strictEqual(out[0].patternStatus, 'resolved');
  assert.strictEqual(out[0].patternType, 'ci_instability');
});

check('discards pattern with unknown patternType', () => {
  const out = agg._reconcilePatternStatus(
    [{ patternType: 'made_up_pattern', description: 'x', severity: 'high' }],
    null
  );
  assert.strictEqual(out.length, 0);
});

console.log('\n4️⃣ Cross-repo reconciliation\n');

check('keys by sorted repo set, new when unseen', () => {
  const out = agg._reconcileCrossRepoStatus(
    [{ description: 'x', affectedRepos: ['org/web', 'org/api'], severity: 'high' }],
    null
  );
  assert.strictEqual(out[0].status, 'new');
});

check('same repo set => continuing regardless of order', () => {
  const prev = { crossRepoIssues: [{ description: 'x', affectedRepos: ['org/api', 'org/web'], severity: 'high' }] };
  const out = agg._reconcileCrossRepoStatus(
    [{ description: 'x', affectedRepos: ['org/web', 'org/api'], severity: 'high' }],
    prev
  );
  assert.strictEqual(out[0].status, 'continuing');
});

check('drops cross-repo issue with no affectedRepos', () => {
  const out = agg._reconcileCrossRepoStatus(
    [{ description: 'x', affectedRepos: [], severity: 'high' }],
    null
  );
  assert.strictEqual(out.length, 0);
});

console.log('\n5️⃣ Deterministic cross-repo backbone (Option A)\n');

const crossRepoDrifts = [
  {
    repoOwner: 'org', repoName: 'web', entityType: 'issue', entityNumber: 10,
    drifts: [{ driftType: 'blocked', severity: 'high', crossRepoImpact: true, affectedRepos: ['org/api', 'org/web'] }],
  },
  {
    repoOwner: 'org', repoName: 'mobile', entityType: 'issue', entityNumber: 11,
    drifts: [{ driftType: 'blocked', severity: 'medium', crossRepoImpact: true, affectedRepos: ['org/web', 'org/api'] }],
  },
  {
    repoOwner: 'org', repoName: 'api', entityType: 'pull_request', entityNumber: 12,
    drifts: [{ driftType: 'stale_work', severity: 'low', crossRepoImpact: false }],
  },
];

check('groups cross-repo drifts by repo set, ignores non-flagged', () => {
  const out = agg._buildDeterministicCrossRepo(crossRepoDrifts);
  assert.strictEqual(out.length, 1); // #10 and #11 share the same repo set
});

check('takes max severity across contributing drifts', () => {
  const out = agg._buildDeterministicCrossRepo(crossRepoDrifts);
  assert.strictEqual(out[0].severity, 'high'); // high(#10) > medium(#11)
});

check('collects blockedEntities from every contributing entity', () => {
  const out = agg._buildDeterministicCrossRepo(crossRepoDrifts);
  const nums = out[0].blockedEntities.map((b) => b.number).sort();
  assert.deepStrictEqual(nums, [10, 11]);
});

check('falls back to own repo when affectedRepos empty', () => {
  const out = agg._buildDeterministicCrossRepo([
    { repoOwner: 'org', repoName: 'solo', entityType: 'issue', entityNumber: 1,
      drifts: [{ driftType: 'blocked', severity: 'high', crossRepoImpact: true, affectedRepos: [] }] },
  ]);
  assert.deepStrictEqual(out[0].affectedRepos, ['org/solo']);
});

console.log('\n6️⃣ Cross-repo merge (A backbone + B narrative)\n');

check('LLM enriches description for a matching repo set', () => {
  const det = [{ description: 'auto', affectedRepos: ['org/api', 'org/web'], severity: 'medium', blockedEntities: [] }];
  const llm = [{ description: 'frontend blocked on payments API', affectedRepos: ['org/web', 'org/api'], severity: 'high', status: 'new', blockedEntities: [] }];
  const out = agg._mergeCrossRepo(det, llm);
  assert.strictEqual(out.length, 1);
  assert.strictEqual(out[0].description, 'frontend blocked on payments API'); // LLM narrative adopted
  assert.strictEqual(out[0].severity, 'high'); // worst severity kept
});

check('deterministic entry survives even if LLM misses it', () => {
  const det = [{ description: 'auto', affectedRepos: ['org/api', 'org/web'], severity: 'high', blockedEntities: [] }];
  const out = agg._mergeCrossRepo(det, []); // LLM found nothing
  assert.strictEqual(out.length, 1);
  assert.strictEqual(out[0].severity, 'high');
});

check('LLM-only repo set is appended', () => {
  const det = [{ description: 'auto', affectedRepos: ['org/api', 'org/web'], severity: 'high', blockedEntities: [] }];
  const llm = [{ description: 'new coordination issue', affectedRepos: ['org/infra', 'org/data'], severity: 'medium', status: 'new', blockedEntities: [] }];
  const out = agg._mergeCrossRepo(det, llm);
  assert.strictEqual(out.length, 2);
});

console.log(`\n${'='.repeat(50)}`);
console.log(`Passed: ${passed}  Failed: ${failed}`);
console.log('='.repeat(50));
process.exit(failed > 0 ? 1 : 0);
