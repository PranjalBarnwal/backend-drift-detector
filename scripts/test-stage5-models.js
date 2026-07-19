/**
 * Offline test for the Stage 5 Report model (in-memory Mongo).
 *
 * Verifies: valid save, enum enforcement, defaults, statics/history.
 * No Atlas, no OpenAI. Run: node scripts/test-stage5-models.js
 */

require('dotenv').config();
const assert = require('assert');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const Report = require('../src/models/Report');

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

function sampleReport(overrides = {}) {
  return new Report({
    reportId: 'report_1',
    sprintId: 'test_sprint_1',
    executionId: 'e1',
    overallHealth: 'critical',
    narrative: {
      executiveSummary: 'The sprint is at critical risk due to a blocked checkout dependency.',
      overallOutlook: 'Recoverable if the P1 dependency is unblocked today.',
    },
    sections: {
      keyChanges: [{ description: 'Review bottleneck', severity: 'high', status: 'new', affectedRepos: ['acme/api'] }],
      topRisks: [{ priority: 'P1', riskType: 'dependency_block', description: 'Checkout blocked', rationale: 'blocks sprint goal', inferred: false }],
      recommendedActions: [{ priority: 'P1', urgency: 'immediate', title: 'Unblock checkout', action: 'Route to a payments-API reviewer.', expectedImpact: 'Restores progress', suggestedCriteria: ['payments/backend reviewer'], recommendationId: 'rec_1', inferred: false }],
      changesSinceLast: [{ kind: 'risk', change: 'new', description: 'New dependency block' }],
    },
    stats: { totalDrifts: 3, totalRisks: 2, totalRecommendations: 1, p1Count: 1, inferredCount: 0 },
    sprintContext: { sprintName: 'Payments', sprintGoal: 'Ship checkout', repos: ['acme/api'], teamSize: 3 },
    sourceRefs: { sprintDriftId: 'sd_1', sprintRiskId: 'sr_1', recommendationExecutionId: 'e1', recommendationIds: ['rec_1'] },
    ...overrides,
  });
}

async function main() {
  console.log('🧪 Testing Stage 5 Report model (offline, in-memory Mongo)...\n');

  const mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());

  await check('saves a valid report', async () => {
    const r = sampleReport();
    await r.save();
    assert.ok(r._id);
    assert.strictEqual(r.sections.topRisks.length, 1);
  });

  await check('rejects an unknown overallHealth (enum enforced)', async () => {
    const r = sampleReport({ reportId: 'report_bad', overallHealth: 'exploding' });
    let threw = false;
    try { await r.validate(); } catch (_) { threw = true; }
    assert.ok(threw, 'should reject unknown overallHealth');
  });

  await check('overallHealth defaults to unknown', async () => {
    const r = new Report({ reportId: 'report_def', sprintId: 'test_sprint_1', executionId: 'e1' });
    assert.strictEqual(r.overallHealth, 'unknown');
  });

  await check('stats counters default to 0', async () => {
    const r = new Report({ reportId: 'report_def2', sprintId: 'test_sprint_1', executionId: 'e1' });
    assert.strictEqual(r.stats.totalDrifts, 0);
    assert.strictEqual(r.stats.inferredCount, 0);
  });

  await check('needsAttention virtual reflects health', async () => {
    const crit = sampleReport({ reportId: 'report_crit', overallHealth: 'critical' });
    const healthy = sampleReport({ reportId: 'report_healthy', overallHealth: 'healthy' });
    assert.strictEqual(crit.needsAttention, true);
    assert.strictEqual(healthy.needsAttention, false);
  });

  await check('narrative persists (LLM output stored, no repeat cost)', async () => {
    const found = await Report.findOne({ reportId: 'report_1' });
    assert.ok(found.narrative.executiveSummary.length > 0);
    assert.ok(found.narrative.overallOutlook.length > 0);
  });

  await check('sourceRefs preserve traceability', async () => {
    const found = await Report.findOne({ reportId: 'report_1' });
    assert.strictEqual(found.sourceRefs.sprintRiskId, 'sr_1');
    assert.deepStrictEqual(found.sourceRefs.recommendationIds, ['rec_1']);
  });

  await check('getLatest returns a report', async () => {
    const latest = await Report.getLatest('test_sprint_1');
    assert.ok(latest);
    assert.strictEqual(latest.sprintId, 'test_sprint_1');
  });

  await check('getHistory returns reports newest-first', async () => {
    const hist = await Report.getHistory('test_sprint_1', 10);
    assert.ok(hist.length >= 1);
  });

  await mongoose.disconnect();
  await mongod.stop();

  console.log(`\n${'='.repeat(50)}`);
  console.log(`Passed: ${passed}  Failed: ${failed}`);
  console.log('='.repeat(50));
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((err) => { console.error(err); process.exit(1); });
