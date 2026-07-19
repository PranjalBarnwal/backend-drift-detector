/**
 * Offline unit test for the Stage 3 orchestrator's core logic.
 *
 * Tests the pure methods (_validateRisks, _selectPrimary, _auditDependencyRisk,
 * _computeRiskStatus, _latestDriftPerEntity) WITHOUT touching MongoDB or OpenAI.
 *
 * Run: node scripts/test-stage3-orchestrator.js
 */

require('dotenv').config();
const assert = require('assert');
const Stage3RiskAssessment = require('../src/stages/stage3-risk-assessment');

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

const stage = new Stage3RiskAssessment();
const driftIds = new Set(['d1', 'd2']);

console.log('🧪 Testing Stage 3 Orchestrator Logic (offline)...\n');

// ---------------------------------------------------------------------------
// _validateRisks
// ---------------------------------------------------------------------------
console.log('1️⃣ Risk validation\n');

check('discards risk with unknown riskType', () => {
  const out = stage._validateRisks(
    [{ riskType: 'made_up', severity: 'high', confidence: 0.9, supportingDriftIds: ['d1'] }],
    driftIds
  );
  assert.strictEqual(out.length, 0);
});

check('discards risk that cites no existing drift', () => {
  const out = stage._validateRisks(
    [{ riskType: 'delivery_delay', severity: 'high', confidence: 0.9, supportingDriftIds: ['nope'] }],
    driftIds
  );
  assert.strictEqual(out.length, 0);
});

check('discards risk with no citation at all', () => {
  const out = stage._validateRisks(
    [{ riskType: 'delivery_delay', severity: 'high', confidence: 0.9 }],
    driftIds
  );
  assert.strictEqual(out.length, 0);
});

check('discards low-confidence risk below floor', () => {
  const out = stage._validateRisks(
    [{ riskType: 'quality', severity: 'medium', confidence: 0.2, supportingDriftIds: ['d1'] }],
    driftIds
  );
  assert.strictEqual(out.length, 0);
});

check('keeps a valid risk and filters citations to existing drifts', () => {
  const out = stage._validateRisks(
    [{ riskType: 'dependency_block', severity: 'high', confidence: 0.9,
       supportingDriftIds: ['d1', 'ghost'], deliveryImpact: 'x', reasoning: 'y' }],
    driftIds
  );
  assert.strictEqual(out.length, 1);
  assert.deepStrictEqual(out[0].supportingDriftIds, ['d1']);
  assert.strictEqual(out[0].isPrimary, false); // set later by _selectPrimary
});

check('coerces invalid severity to low and clamps confidence', () => {
  const out = stage._validateRisks(
    [{ riskType: 'scope', severity: 'catastrophic', confidence: 5, supportingDriftIds: ['d1'] }],
    driftIds
  );
  assert.strictEqual(out[0].severity, 'low');
  assert.strictEqual(out[0].confidence, 1);
});

// ---------------------------------------------------------------------------
// _selectPrimary
// ---------------------------------------------------------------------------
console.log('\n2️⃣ Primary selection\n');

check('picks highest severity as primary', () => {
  const out = stage._selectPrimary([
    { riskType: 'quality', severity: 'low', confidence: 0.9 },
    { riskType: 'delivery_delay', severity: 'high', confidence: 0.6 },
  ]);
  const primary = out.find(r => r.isPrimary);
  assert.strictEqual(primary.riskType, 'delivery_delay');
  assert.strictEqual(out.filter(r => r.isPrimary).length, 1);
});

check('breaks severity tie by confidence', () => {
  const out = stage._selectPrimary([
    { riskType: 'quality', severity: 'high', confidence: 0.7 },
    { riskType: 'capacity', severity: 'high', confidence: 0.95 },
  ]);
  assert.strictEqual(out.find(r => r.isPrimary).riskType, 'capacity');
});

check('breaks severity+confidence tie by riskType rank (dependency_block wins)', () => {
  const out = stage._selectPrimary([
    { riskType: 'scope', severity: 'high', confidence: 0.8 },
    { riskType: 'dependency_block', severity: 'high', confidence: 0.8 },
  ]);
  assert.strictEqual(out.find(r => r.isPrimary).riskType, 'dependency_block');
});

check('exactly one primary even when LLM pre-marked several', () => {
  const out = stage._selectPrimary([
    { riskType: 'scope', severity: 'medium', confidence: 0.8, isPrimary: true },
    { riskType: 'quality', severity: 'medium', confidence: 0.8, isPrimary: true },
  ]);
  assert.strictEqual(out.filter(r => r.isPrimary).length, 1);
});

check('empty risks → empty array', () => {
  assert.deepStrictEqual(stage._selectPrimary([]), []);
});

// ---------------------------------------------------------------------------
// _auditDependencyRisk
// ---------------------------------------------------------------------------
console.log('\n3️⃣ Dependency audit (flag-only)\n');

check('flags when blocked drift has no dependency_block risk', () => {
  const flag = stage._auditDependencyRisk(
    [{ driftType: 'blocked', driftStatus: 'continuing' }],
    [{ riskType: 'delivery_delay' }]
  );
  assert.strictEqual(flag, true);
});

check('no flag when dependency_block risk is present', () => {
  const flag = stage._auditDependencyRisk(
    [{ driftType: 'blocked', driftStatus: 'continuing' }],
    [{ riskType: 'dependency_block' }]
  );
  assert.strictEqual(flag, false);
});

check('no flag when there is no dependency-type drift', () => {
  const flag = stage._auditDependencyRisk(
    [{ driftType: 'stale_work', driftStatus: 'new' }],
    [{ riskType: 'delivery_delay' }]
  );
  assert.strictEqual(flag, false);
});

check('resolved dependency drift does not trigger the audit', () => {
  const flag = stage._auditDependencyRisk(
    [{ driftType: 'cross_repo_coordination_issue', driftStatus: 'resolved' }],
    [{ riskType: 'quality' }]
  );
  assert.strictEqual(flag, false);
});

// ---------------------------------------------------------------------------
// _computeRiskStatus
// ---------------------------------------------------------------------------
console.log('\n4️⃣ Status reconciliation\n');

check('new when no previous risk', () => {
  const status = stage._computeRiskStatus(
    [{ riskType: 'quality', severity: 'medium', isPrimary: true }],
    null
  );
  assert.strictEqual(status, 'new');
});

check('continuing when primary severity unchanged', () => {
  const status = stage._computeRiskStatus(
    [{ riskType: 'quality', severity: 'medium', isPrimary: true }],
    { risks: [{ riskType: 'quality', severity: 'medium', isPrimary: true }] }
  );
  assert.strictEqual(status, 'continuing');
});

check('escalated when primary severity rises', () => {
  const status = stage._computeRiskStatus(
    [{ riskType: 'quality', severity: 'high', isPrimary: true }],
    { risks: [{ riskType: 'quality', severity: 'medium', isPrimary: true }] }
  );
  assert.strictEqual(status, 'escalated');
});

check('resolved when no risk today but risk existed yesterday', () => {
  const status = stage._computeRiskStatus(
    [],
    { risks: [{ riskType: 'quality', severity: 'medium', isPrimary: true }] }
  );
  assert.strictEqual(status, 'resolved');
});

check('new when no risk today and none yesterday', () => {
  assert.strictEqual(stage._computeRiskStatus([], { risks: [] }), 'new');
});

// ---------------------------------------------------------------------------
// _latestDriftPerEntity
// ---------------------------------------------------------------------------
console.log('\n5️⃣ Latest-drift-per-entity dedup\n');

check('keeps only the first (most recent) drift per entity key', () => {
  const drifts = [
    { repoOwner: 'o', repoName: 'r', entityType: 'issue', entityNumber: 1, tag: 'today' },
    { repoOwner: 'o', repoName: 'r', entityType: 'issue', entityNumber: 1, tag: 'yesterday' },
    { repoOwner: 'o', repoName: 'r', entityType: 'issue', entityNumber: 2, tag: 'today' },
  ];
  const out = stage._latestDriftPerEntity(drifts);
  assert.strictEqual(out.length, 2);
  assert.strictEqual(out.find(d => d.entityNumber === 1).tag, 'today');
});

console.log(`\n${'='.repeat(50)}`);
console.log(`Passed: ${passed}  Failed: ${failed}`);
console.log('='.repeat(50));
process.exit(failed > 0 ? 1 : 0);
