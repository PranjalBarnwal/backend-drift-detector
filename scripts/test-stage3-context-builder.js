/**
 * Offline unit test for RiskContextBuilder pure logic (Phase 3.2).
 *
 * Tests computeSprintProgress without DB/network. The DB-backed assembly
 * (getEntityState/getComments/getPreviousRisk) is covered by the Stage 3
 * integration test.
 *
 * Run: node scripts/test-stage3-context-builder.js
 */

require('dotenv').config();
const assert = require('assert');
const RiskContextBuilder = require('../src/utils/risk-context-builder');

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

const builder = new RiskContextBuilder();

console.log('🧪 Testing RiskContextBuilder logic (offline)...\n');

check('computeSprintProgress returns nulls when dates missing', () => {
  const p = builder.computeSprintProgress({});
  assert.strictEqual(p.daysElapsed, null);
  assert.strictEqual(p.daysRemaining, null);
  assert.strictEqual(p.percentComplete, null);
});

check('computeSprintProgress: mid-sprint is ~50%', () => {
  const now = Date.now();
  const day = 1000 * 60 * 60 * 24;
  const p = builder.computeSprintProgress({
    startDate: new Date(now - 5 * day),
    endDate: new Date(now + 5 * day),
  });
  assert.ok(p.percentComplete >= 40 && p.percentComplete <= 60, `got ${p.percentComplete}`);
  assert.ok(p.daysRemaining >= 4 && p.daysRemaining <= 6, `got ${p.daysRemaining}`);
});

check('computeSprintProgress clamps percent to 0..100 when overdue', () => {
  const now = Date.now();
  const day = 1000 * 60 * 60 * 24;
  const p = builder.computeSprintProgress({
    startDate: new Date(now - 20 * day),
    endDate: new Date(now - 5 * day),
  });
  assert.strictEqual(p.percentComplete, 100);
  assert.strictEqual(p.daysRemaining, 0);
});

check('computeSprintProgress: not-yet-started sprint has 0 elapsed', () => {
  const now = Date.now();
  const day = 1000 * 60 * 60 * 24;
  const p = builder.computeSprintProgress({
    startDate: new Date(now + 2 * day),
    endDate: new Date(now + 12 * day),
  });
  assert.strictEqual(p.daysElapsed, 0);
  assert.strictEqual(p.percentComplete, 0);
});

check('computeSprintProgress tolerates invalid dates', () => {
  const p = builder.computeSprintProgress({ startDate: 'nonsense', endDate: 'also-bad' });
  assert.strictEqual(p.percentComplete, null);
});

// Regression: real Stage 2 sub-drifts have NO driftId. The context builder must
// synthesize a stable, unique id per sub-drift so citations are verifiable.
check('_withDriftIds synthesizes stable ids for id-less sub-drifts', () => {
  const out = builder._withDriftIds(
    [{ driftType: 'blocked' }, { driftType: 'stale_work' }],
    'doc_abc'
  );
  assert.strictEqual(out[0].driftId, 'doc_abc::blocked');
  assert.strictEqual(out[1].driftId, 'doc_abc::stale_work');
});

check('_withDriftIds disambiguates duplicate drift types', () => {
  const out = builder._withDriftIds(
    [{ driftType: 'blocked' }, { driftType: 'blocked' }],
    'doc_abc'
  );
  assert.strictEqual(out[0].driftId, 'doc_abc::blocked');
  assert.strictEqual(out[1].driftId, 'doc_abc::blocked#2');
  assert.notStrictEqual(out[0].driftId, out[1].driftId);
});

check('_withDriftIds preserves an existing driftId if present', () => {
  const out = builder._withDriftIds([{ driftType: 'blocked', driftId: 'real_id' }], 'doc_abc');
  assert.strictEqual(out[0].driftId, 'real_id');
});

console.log(`\n${'='.repeat(50)}`);
console.log(`Passed: ${passed}  Failed: ${failed}`);
console.log('='.repeat(50));
process.exit(failed > 0 ? 1 : 0);
