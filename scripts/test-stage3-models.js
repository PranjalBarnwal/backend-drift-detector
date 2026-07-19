/**
 * Offline model test for Stage 3 risk models (Phase 3.1).
 *
 * Uses mongodb-memory-server so it runs anywhere with no external DB and no
 * risk to real data. Exercises the pre-save hooks (primary rollup, resolved
 * exclusion, overallRiskLevel derivation) and the statics.
 *
 * Run: node scripts/test-stage3-models.js
 */

require('dotenv').config();
const assert = require('assert');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');

const IssueRisk = require('../src/models/IssueRisk');
const SprintRisk = require('../src/models/SprintRisk');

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
  console.log('🧪 Testing Stage 3 Risk Models (offline, in-memory Mongo)...\n');

  const mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());

  // -------------------------------------------------------------------------
  // IssueRisk
  // -------------------------------------------------------------------------
  console.log('1️⃣ IssueRisk\n');

  await check('saves a valid IssueRisk with a risks[] array', async () => {
    const r = new IssueRisk({
      riskId: 'risk_test_1', sprintId: 'test_sprint_1', executionId: 'e1',
      repoOwner: 'o', repoName: 'r', entityType: 'issue', entityNumber: 999,
      risks: [{
        riskType: 'dependency_block', severity: 'high', confidence: 0.95,
        deliveryImpact: 'Blocks downstream payment work', reasoning: 'critical path',
        supportingDriftIds: ['drift_x'], isPrimary: true,
      }],
      riskStatus: 'new',
    });
    await r.save();
    assert.strictEqual(r.risks.length, 1);
  });

  await check('pre-save derives primaryRiskType + entitySeverity from primary', async () => {
    const r = new IssueRisk({
      riskId: 'risk_test_2', sprintId: 'test_sprint_1', executionId: 'e1',
      repoOwner: 'o', repoName: 'r', entityType: 'pull_request', entityNumber: 12,
      risks: [
        { riskType: 'quality', severity: 'low', confidence: 0.7,
          deliveryImpact: 'x', reasoning: 'y', supportingDriftIds: ['d1'], isPrimary: false },
        { riskType: 'dependency_block', severity: 'high', confidence: 0.9,
          deliveryImpact: 'x', reasoning: 'y', supportingDriftIds: ['d2'], isPrimary: true },
      ],
      riskStatus: 'new',
    });
    await r.save();
    assert.strictEqual(r.primaryRiskType, 'dependency_block');
    assert.strictEqual(r.entitySeverity, 'high');
  });

  await check('resolved risk is excluded from entitySeverity rollup (→ none)', async () => {
    const r = new IssueRisk({
      riskId: 'risk_test_3', sprintId: 'test_sprint_1', executionId: 'e1',
      repoOwner: 'o', repoName: 'r', entityType: 'issue', entityNumber: 5,
      risks: [{
        riskType: 'delivery_delay', severity: 'high', confidence: 0.8,
        deliveryImpact: 'x', reasoning: 'y', supportingDriftIds: ['d3'], isPrimary: true,
      }],
      riskStatus: 'resolved',
    });
    await r.save();
    assert.strictEqual(r.entitySeverity, 'none');
    assert.strictEqual(r.primaryRiskType, 'delivery_delay'); // type still recorded
  });

  await check('rejects an unknown riskType (enum enforced)', async () => {
    const r = new IssueRisk({
      riskId: 'risk_test_bad', sprintId: 'test_sprint_1', executionId: 'e1',
      repoOwner: 'o', repoName: 'r', entityType: 'issue', entityNumber: 6,
      risks: [{
        riskType: 'made_up', severity: 'high', confidence: 0.8,
        deliveryImpact: 'x', reasoning: 'y', isPrimary: true,
      }],
      riskStatus: 'new',
    });
    await assert.rejects(() => r.save());
  });

  await check('getLatestForEntity returns the most recent risk', async () => {
    const found = await IssueRisk.getLatestForEntity('test_sprint_1', 'o', 'r', 'issue', 999);
    assert.ok(found);
    assert.strictEqual(found.riskId, 'risk_test_1');
  });

  await check('getForSprint filters by priority', async () => {
    await IssueRisk.updateOne({ riskId: 'risk_test_1' }, { priority: 'P1' });
    const p1 = await IssueRisk.getForSprint('test_sprint_1', { priority: 'P1' });
    assert.strictEqual(p1.length, 1);
    assert.strictEqual(p1[0].riskId, 'risk_test_1');
  });

  // -------------------------------------------------------------------------
  // SprintRisk
  // -------------------------------------------------------------------------
  console.log('\n2️⃣ SprintRisk\n');

  await check('high non-resolved sprint risk → overallRiskLevel critical', async () => {
    const sr = new SprintRisk({
      sprintRiskId: 'sr_1', sprintId: 'test_sprint_1', executionId: 'e1',
      sprintRisks: [{
        riskType: 'dependency_block', description: 'chain blocked', severity: 'high',
        status: 'new', affectedRepos: ['o/r'], supportingRiskIds: ['risk_test_1'],
      }],
      prioritizedRisks: [{
        priority: 'P1', riskType: 'dependency_block', description: 'chain blocked',
        rationale: 'blocks goal', supportingRiskIds: ['risk_test_1'],
      }],
      topThreat: { riskType: 'dependency_block', description: 'chain blocked', severity: 'high' },
    });
    await sr.save();
    assert.strictEqual(sr.overallRiskLevel, 'critical');
  });

  await check('resolved high risk does NOT inflate overallRiskLevel', async () => {
    const sr = new SprintRisk({
      sprintRiskId: 'sr_2', sprintId: 'test_sprint_1', executionId: 'e1',
      sprintRisks: [{
        riskType: 'delivery_delay', description: 'was late', severity: 'high',
        status: 'resolved', affectedRepos: ['o/r'], supportingRiskIds: [],
      }],
    });
    await sr.save();
    assert.strictEqual(sr.overallRiskLevel, 'healthy');
  });

  await check('medium non-resolved → at_risk', async () => {
    const sr = new SprintRisk({
      sprintRiskId: 'sr_3', sprintId: 'test_sprint_1', executionId: 'e1',
      sprintRisks: [{
        riskType: 'scope', description: 'scope up', severity: 'medium',
        status: 'continuing', affectedRepos: [],
      }],
    });
    await sr.save();
    assert.strictEqual(sr.overallRiskLevel, 'at_risk');
  });

  await check('getLatest returns most recent sprint risk', async () => {
    const latest = await SprintRisk.getLatest('test_sprint_1');
    assert.ok(latest);
  });

  await mongoose.disconnect();
  await mongod.stop();

  console.log(`\n${'='.repeat(50)}`);
  console.log(`Passed: ${passed}  Failed: ${failed}`);
  console.log('='.repeat(50));
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
