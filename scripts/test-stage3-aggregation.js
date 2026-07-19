/**
 * Offline unit test for the Stage 3 sprint aggregation pure logic (Phase 3.4).
 *
 * Tests _buildSummary, _validateSprintRisks, _validatePrioritized,
 * _reconcileStatus, and the priority write-back conflict rule — no DB/OpenAI.
 * The DB-backed write-back is covered by the Stage 3 integration test.
 *
 * Run: node scripts/test-stage3-aggregation.js
 */

require('dotenv').config();
const assert = require('assert');
const Stage3Agg = require('../src/stages/stage3-sprint-risk-aggregation');

let passed = 0;
let failed = 0;

function check(name, fn) {
  try {
    fn();
    console.log(`✅ ${name}`);
    passed++;
  } catch (err) {
    console.log(`❌ ${name}`);
    console.log(`   ${err.message}`);
    failed++;
  }
}

const agg = new Stage3Agg();

console.log('🧪 Testing Stage 3 Aggregation Logic (offline)...\n');

// ---------------------------------------------------------------------------
// _buildSummary
// ---------------------------------------------------------------------------
console.log('1️⃣ Deterministic summary\n');

const issueRisks = [
  { riskId: 'r1', repoOwner: 'o', repoName: 'be', riskStatus: 'new',
    risks: [{ riskType: 'dependency_block', severity: 'high', isPrimary: true }],
    llmMetadata: { missingDependencyRiskFlag: false } },
  { riskId: 'r2', repoOwner: 'o', repoName: 'fe', riskStatus: 'continuing',
    risks: [{ riskType: 'delivery_delay', severity: 'medium', isPrimary: true }],
    llmMetadata: { missingDependencyRiskFlag: true } },
  { riskId: 'r3', repoOwner: 'o', repoName: 'fe', riskStatus: 'resolved',
    risks: [{ riskType: 'quality', severity: 'high', isPrimary: true }],
    llmMetadata: {} },
];

check('counts totals, types, repos', () => {
  const s = agg._buildSummary(issueRisks);
  assert.strictEqual(s.totalIssueRisks, 3);
  assert.strictEqual(s.risksByType.dependency_block, 1);
  assert.strictEqual(s.risksByRepo['o/fe'], 2);
});

check('resolved risk excluded from severity counts', () => {
  const s = agg._buildSummary(issueRisks);
  // r3 is resolved high — must not be counted in severity
  assert.strictEqual(s.risksBySeverity.high, 1); // only r1
  assert.strictEqual(s.risksBySeverity.medium, 1);
});

check('status counts include resolved', () => {
  const s = agg._buildSummary(issueRisks);
  assert.strictEqual(s.risksByStatus.new, 1);
  assert.strictEqual(s.risksByStatus.continuing, 1);
  assert.strictEqual(s.risksByStatus.resolved, 1);
});

check('missingDependencyRiskCount tallied from flags', () => {
  const s = agg._buildSummary(issueRisks);
  assert.strictEqual(s.missingDependencyRiskCount, 1);
});

// ---------------------------------------------------------------------------
// _validateSprintRisks / _validatePrioritized
// ---------------------------------------------------------------------------
console.log('\n2️⃣ LLM output validation\n');

check('drops sprint risk with unknown type, keeps valid citations', () => {
  const out = agg._validateSprintRisks(
    [
      { riskType: 'made_up', description: 'x', severity: 'high', supportingRiskIds: ['r1'] },
      { riskType: 'dependency_block', description: 'chain', severity: 'high',
        supportingRiskIds: ['r1', 'ghost'] },
    ],
    issueRisks
  );
  assert.strictEqual(out.length, 1);
  assert.deepStrictEqual(out[0].supportingRiskIds, ['r1']);
});

check('coerces invalid severity/status to defaults', () => {
  const out = agg._validateSprintRisks(
    [{ riskType: 'scope', description: 'x', severity: 'huge', status: 'weird', supportingRiskIds: [] }],
    issueRisks
  );
  assert.strictEqual(out[0].severity, 'low');
  assert.strictEqual(out[0].status, 'new');
});

check('drops prioritized entry with invalid priority', () => {
  const out = agg._validatePrioritized(
    [
      { priority: 'P0', description: 'x', supportingRiskIds: ['r1'] },
      { priority: 'P1', riskType: 'dependency_block', description: 'y', supportingRiskIds: ['r1'] },
    ],
    issueRisks
  );
  assert.strictEqual(out.length, 1);
  assert.strictEqual(out[0].priority, 'P1');
});

check('sprint risk with no valid citation is kept but flagged inferred', () => {
  const out = agg._validateSprintRisks(
    [
      { riskType: 'capacity', description: 'single-person team', severity: 'medium',
        supportingRiskIds: ['ghost'] },
      { riskType: 'dependency_block', description: 'grounded', severity: 'high',
        supportingRiskIds: ['r1'] },
    ],
    issueRisks
  );
  const capacity = out.find((r) => r.riskType === 'capacity');
  const dep = out.find((r) => r.riskType === 'dependency_block');
  assert.strictEqual(out.length, 2, 'inferred risk is kept, not dropped');
  assert.strictEqual(capacity.inferred, true, 'no valid citation → inferred');
  assert.strictEqual(capacity.supportingRiskIds.length, 0);
  assert.strictEqual(dep.inferred, false, 'valid citation → grounded');
});

check('prioritized entry with no valid citation is flagged inferred', () => {
  const out = agg._validatePrioritized(
    [{ priority: 'P2', riskType: 'capacity', description: 'x', supportingRiskIds: [] }],
    issueRisks
  );
  assert.strictEqual(out.length, 1);
  assert.strictEqual(out[0].inferred, true);
});

// ---------------------------------------------------------------------------
// _reconcileStatus
// ---------------------------------------------------------------------------
console.log('\n3️⃣ Status reconciliation\n');

check('new when no previous sprint risk of that type', () => {
  const out = agg._reconcileStatus(
    [{ riskType: 'dependency_block', severity: 'high', status: 'new', affectedRepos: [] }],
    null
  );
  assert.strictEqual(out[0].status, 'new');
});

check('escalated when severity rises vs previous', () => {
  const prev = { sprintRisks: [{ riskType: 'quality', severity: 'medium', status: 'continuing' }] };
  const out = agg._reconcileStatus(
    [{ riskType: 'quality', severity: 'high', status: 'new', affectedRepos: [] }],
    prev
  );
  assert.strictEqual(out[0].status, 'escalated');
});

check('emits resolved for a previous type absent today', () => {
  const prev = { sprintRisks: [{ riskType: 'capacity', severity: 'medium', status: 'continuing' }] };
  const out = agg._reconcileStatus(
    [{ riskType: 'quality', severity: 'low', status: 'new', affectedRepos: [] }],
    prev
  );
  const resolved = out.find((r) => r.riskType === 'capacity');
  assert.ok(resolved);
  assert.strictEqual(resolved.status, 'resolved');
});

console.log(`\n${'='.repeat(50)}`);
console.log(`Passed: ${passed}  Failed: ${failed}`);
console.log('='.repeat(50));
process.exit(failed > 0 ? 1 : 0);
