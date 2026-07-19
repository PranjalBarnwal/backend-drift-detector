/**
 * Offline test for the Stage 4 Recommendation model (in-memory Mongo).
 *
 * Verifies: valid save, enum enforcement, defaults, statics/filters.
 * No Atlas, no OpenAI. Run: node scripts/test-stage4-models.js
 */

require('dotenv').config();
const assert = require('assert');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const Recommendation = require('../src/models/Recommendation');

let passed = 0;
let failed = 0;

async function check(name, fn) {
  try {
    await fn();
    console.log(`✅ ${name}`);
    passed++;
  } catch (err) {
    console.log(`❌ ${name}`);
    console.log(`   ${err.message}`);
    failed++;
  }
}

async function main() {
  console.log('🧪 Testing Stage 4 Recommendation model (offline, in-memory Mongo)...\n');

  const mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());

  await check('saves a valid recommendation', async () => {
    const rec = new Recommendation({
      recommendationId: 'rec_1', sprintId: 'test_sprint_1', executionId: 'e1',
      type: 'unblock_dependency',
      title: 'Unblock payments checkout dependency',
      action: 'Route the blocked /charge integration to a reviewer with payments-API expertise and confirm the endpoint ETA.',
      priority: 'P1', urgency: 'immediate',
      expectedImpact: 'Restores forward progress on the sprint-critical checkout flow.',
      suggestedCriteria: ['reviewer with payments/backend expertise'],
      reasoning: 'The primary risk is a cross-team dependency block.',
      rationale: { whyThisAction: 'a', whySkills: 'b', whyUrgent: 'c' },
      addressesRiskIds: ['risk_x'],
      supportingDriftIds: ['drift_x::blocked'],
      confidence: 0.9,
    });
    await rec.save();
    assert.ok(rec._id);
    assert.strictEqual(rec.inferred, false); // default
  });

  await check('rejects an unknown type (enum enforced)', async () => {
    const rec = new Recommendation({
      recommendationId: 'rec_bad', sprintId: 'test_sprint_1', executionId: 'e1',
      type: 'do_magic', title: 't', action: 'a', priority: 'P1',
      expectedImpact: 'x', reasoning: 'y', confidence: 0.5,
    });
    let threw = false;
    try { await rec.validate(); } catch (_) { threw = true; }
    assert.ok(threw, 'should reject unknown type');
  });

  await check('rejects an unknown priority (enum enforced)', async () => {
    const rec = new Recommendation({
      recommendationId: 'rec_bad2', sprintId: 'test_sprint_1', executionId: 'e1',
      type: 'monitor', title: 't', action: 'a', priority: 'P9',
      expectedImpact: 'x', reasoning: 'y', confidence: 0.5,
    });
    let threw = false;
    try { await rec.validate(); } catch (_) { threw = true; }
    assert.ok(threw, 'should reject unknown priority');
  });

  await check('urgency defaults to soon', async () => {
    const rec = new Recommendation({
      recommendationId: 'rec_2', sprintId: 'test_sprint_1', executionId: 'e1',
      type: 'monitor', title: 't', action: 'a', priority: 'P3',
      expectedImpact: 'x', reasoning: 'y', confidence: 0.5,
    });
    await rec.save();
    assert.strictEqual(rec.urgency, 'soon');
  });

  await check('inferred flag persists when set', async () => {
    const rec = new Recommendation({
      recommendationId: 'rec_3', sprintId: 'test_sprint_1', executionId: 'e1',
      type: 'schedule_coordination', title: 't', action: 'a', priority: 'P2',
      expectedImpact: 'x', reasoning: 'y', confidence: 0.4, inferred: true,
    });
    await rec.save();
    const found = await Recommendation.findOne({ recommendationId: 'rec_3' });
    assert.strictEqual(found.inferred, true);
  });

  await check('getForSprint filters by priority', async () => {
    const out = await Recommendation.getForSprint('test_sprint_1', { priority: 'P1' });
    assert.ok(out.length >= 1);
    assert.ok(out.every((r) => r.priority === 'P1'));
  });

  await check('getForSprint filters by type', async () => {
    const out = await Recommendation.getForSprint('test_sprint_1', { type: 'monitor' });
    assert.ok(out.every((r) => r.type === 'monitor'));
  });

  await check('getLatest returns a recommendation', async () => {
    const latest = await Recommendation.getLatest('test_sprint_1');
    assert.ok(latest);
  });

  await mongoose.disconnect();
  await mongod.stop();

  console.log(`\n${'='.repeat(50)}`);
  console.log(`Passed: ${passed}  Failed: ${failed}`);
  console.log('='.repeat(50));
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((err) => { console.error(err); process.exit(1); });
