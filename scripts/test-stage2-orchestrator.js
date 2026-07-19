/**
 * Offline unit test for the Stage 2 orchestrator's core logic.
 *
 * Tests the pure methods (_validateLLMDrifts, _mergeDrifts, _computeDriftStatus)
 * WITHOUT touching MongoDB or OpenAI. Safe to run anywhere.
 *
 * Run: node scripts/test-stage2-orchestrator.js
 */

require('dotenv').config();
const assert = require('assert');
const Stage2DriftDetection = require('../src/stages/stage2-drift-detection');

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

const stage = new Stage2DriftDetection();

console.log('🧪 Testing Stage 2 Orchestrator Logic (offline)...\n');

// ---------------------------------------------------------------------------
// _validateLLMDrifts
// ---------------------------------------------------------------------------
console.log('1️⃣ Evidence validation\n');

const comments = [
  { id: 'evt_1', user: { login: 'alice' }, body: 'Blocked by backend API', created_at: new Date() },
  { id: 'evt_2', user: { login: 'bob' }, body: 'Still waiting', created_at: new Date() },
];

check('discards drift with unknown driftType', () => {
  const out = stage._validateLLMDrifts(
    [{ driftType: 'made_up_type', severity: 'high', confidence: 0.9 }],
    comments
  );
  assert.strictEqual(out.length, 0);
});

check('discards "blocked" when there are no comments', () => {
  const out = stage._validateLLMDrifts(
    [{ driftType: 'blocked', severity: 'high', confidence: 0.9 }],
    []
  );
  assert.strictEqual(out.length, 0);
});

check('maps "C1" label to the first comment as evidence', () => {
  const out = stage._validateLLMDrifts(
    [{ driftType: 'blocked', severity: 'high', confidence: 0.9, evidenceCommentIds: ['C1'] }],
    comments
  );
  assert.strictEqual(out.length, 1);
  assert.strictEqual(out[0].evidence.length, 1);
  assert.strictEqual(out[0].evidence[0].author, 'alice');
  assert.strictEqual(out[0].evidence[0].type, 'comment');
});

check('maps "C2" label to the second comment', () => {
  const out = stage._validateLLMDrifts(
    [{ driftType: 'blocked', severity: 'high', confidence: 0.9, evidenceCommentIds: ['C2'] }],
    comments
  );
  assert.strictEqual(out[0].evidence[0].author, 'bob');
});

check('maps a bare 1-based index to the right comment', () => {
  const out = stage._validateLLMDrifts(
    [{ driftType: 'blocked', severity: 'high', confidence: 0.9, evidenceCommentIds: [1] }],
    comments
  );
  assert.strictEqual(out[0].evidence[0].author, 'alice');
});

check('drops evidence for comment labels out of range', () => {
  const out = stage._validateLLMDrifts(
    [{ driftType: 'blocked', severity: 'low', confidence: 0.7, evidenceCommentIds: ['C99'] }],
    comments
  );
  assert.strictEqual(out.length, 1);
  assert.strictEqual(out[0].evidence.length, 0);
});

check('discards LLM drift below the confidence floor', () => {
  const out = stage._validateLLMDrifts(
    [{ driftType: 'review_delay', severity: 'low', confidence: 0.45 }],
    comments
  );
  assert.strictEqual(out.length, 0);
});

check('clamps out-of-range / missing confidence', () => {
  const out = stage._validateLLMDrifts(
    [{ driftType: 'stale_work', severity: 'low', confidence: 5 }],
    comments
  );
  assert.strictEqual(out[0].confidence, 1);
});

check('sets crossRepoImpact when affectedRepos present', () => {
  const out = stage._validateLLMDrifts(
    [{ driftType: 'cross_repo_coordination_issue', severity: 'medium', confidence: 0.8, affectedRepos: ['org/api'] }],
    comments
  );
  assert.strictEqual(out[0].crossRepoImpact, true);
  assert.deepStrictEqual(out[0].affectedRepos, ['org/api']);
});

// ---------------------------------------------------------------------------
// _mergeDrifts
// ---------------------------------------------------------------------------
console.log('\n2️⃣ Merge (deterministic wins on conflict)\n');

check('deterministic drift beats LLM drift of same type', () => {
  const deterministic = [{ driftType: 'review_delay', severity: 'high', confidence: 1.0, reasoning: 'det' }];
  const llm = [{ driftType: 'review_delay', severity: 'low', confidence: 0.6, reasoning: 'llm' }];
  const merged = stage._mergeDrifts(deterministic, llm);
  assert.strictEqual(merged.length, 1);
  assert.strictEqual(merged[0].reasoning, 'det');
  assert.strictEqual(merged[0]._source, 'deterministic');
});

check('distinct types from both sources are kept', () => {
  const deterministic = [{ driftType: 'review_delay', severity: 'high', confidence: 1.0 }];
  const llm = [{ driftType: 'blocked', severity: 'high', confidence: 0.9 }];
  const merged = stage._mergeDrifts(deterministic, llm);
  assert.strictEqual(merged.length, 2);
});

check('LLM drift of a deterministic-owned type is dropped when detector stayed silent', () => {
  // Deterministic found nothing; LLM invents review_delay -> should be discarded
  const merged = stage._mergeDrifts([], [{ driftType: 'review_delay', severity: 'low', confidence: 0.7 }]);
  assert.strictEqual(merged.length, 0);
});

check('LLM judgment-type drift is kept even when deterministic is silent', () => {
  const merged = stage._mergeDrifts([], [{ driftType: 'blocked', severity: 'high', confidence: 0.9 }]);
  assert.strictEqual(merged.length, 1);
  assert.strictEqual(merged[0].driftType, 'blocked');
});

// ---------------------------------------------------------------------------
// _computeDriftStatus
// ---------------------------------------------------------------------------
console.log('\n3️⃣ Day-over-day status\n');

check('no previous drift => all new', () => {
  const out = stage._computeDriftStatus(
    [{ driftType: 'review_delay', severity: 'medium' }],
    null
  );
  assert.strictEqual(out[0].driftStatus, 'new');
});

check('same type same severity => continuing', () => {
  const prev = { drifts: [{ driftType: 'review_delay', severity: 'medium' }] };
  const out = stage._computeDriftStatus(
    [{ driftType: 'review_delay', severity: 'medium' }],
    prev
  );
  assert.strictEqual(out[0].driftStatus, 'continuing');
});

check('severity increase => escalated', () => {
  const prev = { drifts: [{ driftType: 'review_delay', severity: 'low' }] };
  const out = stage._computeDriftStatus(
    [{ driftType: 'review_delay', severity: 'high' }],
    prev
  );
  assert.strictEqual(out[0].driftStatus, 'escalated');
});

check('internal _source marker is stripped from output', () => {
  const out = stage._computeDriftStatus(
    [{ driftType: 'review_delay', severity: 'high', _source: 'deterministic' }],
    null
  );
  assert.strictEqual(out[0]._source, undefined);
});

check('drift gone today => emitted as resolved', () => {
  const prev = { drifts: [{ driftType: 'blocked', severity: 'high' }] };
  const out = stage._computeDriftStatus([], prev);
  assert.strictEqual(out.length, 1);
  assert.strictEqual(out[0].driftType, 'blocked');
  assert.strictEqual(out[0].driftStatus, 'resolved');
  assert.strictEqual(out[0].severity, 'high'); // carries prior severity
});

check('resolved drift is schema-shaped (required fields present)', () => {
  const prev = { drifts: [{ driftType: 'blocked', severity: 'high' }] };
  const out = stage._computeDriftStatus([], prev);
  assert.strictEqual(typeof out[0].confidence, 'number');
  assert.strictEqual(typeof out[0].reasoning, 'string');
  assert.ok(Array.isArray(out[0].evidence));
});

check('mix: active drift stays, disappeared drift resolved', () => {
  const prev = { drifts: [
    { driftType: 'blocked', severity: 'high' },
    { driftType: 'stale_work', severity: 'low' },
  ] };
  // Today only stale_work remains
  const out = stage._computeDriftStatus(
    [{ driftType: 'stale_work', severity: 'low' }],
    prev
  );
  const byType = Object.fromEntries(out.map((d) => [d.driftType, d.driftStatus]));
  assert.strictEqual(byType.stale_work, 'continuing');
  assert.strictEqual(byType.blocked, 'resolved');
});

// ---------------------------------------------------------------------------
// Summary
// ---------------------------------------------------------------------------
console.log(`\n${'='.repeat(50)}`);
console.log(`Passed: ${passed}  Failed: ${failed}`);
console.log('='.repeat(50));

process.exit(failed > 0 ? 1 : 0);
