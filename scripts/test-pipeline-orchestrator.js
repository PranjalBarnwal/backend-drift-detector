/**
 * Offline test for the Pipeline Orchestrator (full 5-stage / 7-call pipeline).
 *
 * Uses in-memory Mongo (for Sprint + ExecutionLog) and injects STUB stage classes
 * via the orchestrator constructor so no GitHub/OpenAI/network is touched. Verifies:
 *   - all 7 stage calls run in order on success
 *   - the SAME executionId is threaded into every stage call
 *   - retry-within-stage: a stage that fails twice then succeeds is retried
 *   - stop-on-failure: after MAX_ATTEMPTS failures the pipeline halts, no
 *     downstream stage runs, and a full_pipeline `failed` log is written
 *   - getRunStatus reports per-stage status from ExecutionLog
 *
 * Run: node scripts/test-pipeline-orchestrator.js
 */

require('dotenv').config();
const assert = require('assert');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');

const Sprint = require('../src/models/Sprint');
const ExecutionLog = require('../src/models/ExecutionLog');
const PipelineOrchestrator = require('../src/stages/pipeline-orchestrator');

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

const SPRINT = 'sprint_pipe_it';

// Records of what each stubbed stage saw, in call order.
let calls = [];

// Build a stub stage class. `behavior(callNumber)` returns a result or throws.
function stubStage(key, behavior) {
  return class {
    async execute(sprintId, options = {}) {
      const n = calls.filter((c) => c.key === key).length + 1;
      calls.push({ key, sprintId, executionId: options.executionId });
      return (behavior || (() => ({ success: true })))(n);
    }
  };
}

// Assemble a stages override object for the orchestrator constructor.
function stubs(behaviors = {}) {
  return {
    Stage1Collection: stubStage('stage1_collection', behaviors.stage1_collection),
    Stage2DriftDetection: stubStage('stage2_drift_detection', behaviors.stage2_drift_detection),
    Stage2SprintAggregation: stubStage('stage2_sprint_aggregation', behaviors.stage2_sprint_aggregation),
    Stage3RiskAssessment: stubStage('stage3_risk_assessment', behaviors.stage3_risk_assessment),
    Stage3SprintRiskAggregation: stubStage('stage3_sprint_risk_aggregation', behaviors.stage3_sprint_risk_aggregation),
    Stage4Recommendations: stubStage('stage4_recommendations', behaviors.stage4_recommendations),
    Stage5Report: stubStage('stage5_report_generation', behaviors.stage5_report_generation),
  };
}

async function main() {
  const mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());
  console.log('🧪 Pipeline orchestrator test (in-memory Mongo, stubbed stages)...\n');

  // Fail-fast check requires the sprint to exist.
  await new Sprint({
    sprintId: SPRINT, name: 'Pipe IT', goal: 'g',
    startDate: new Date(), endDate: new Date(),
    repos: [{ owner: 'o', repo: 'r', milestoneName: 'M1', role: 'backend' }],
  }).save();

  // ---- Scenario A: happy path — all 7 stages succeed. -----------------------
  calls = [];
  const okResult = await new PipelineOrchestrator(stubs({
    stage4_recommendations: () => ({ success: true, totalTokens: 50 }),
    stage5_report_generation: () => ({ success: true, reportId: 'report_x', totalTokens: 100 }),
  })).run(SPRINT, { executionId: 'exec_ok' });

  await check('runs all 7 stage calls in order', () => {
    assert.deepStrictEqual(calls.map((c) => c.key), [
      'stage1_collection',
      'stage2_drift_detection',
      'stage2_sprint_aggregation',
      'stage3_risk_assessment',
      'stage3_sprint_risk_aggregation',
      'stage4_recommendations',
      'stage5_report_generation',
    ]);
  });

  await check('threads the SAME executionId into every stage', () => {
    assert.ok(calls.every((c) => c.executionId === 'exec_ok'));
  });

  await check('reports success with the final reportId + summed tokens', () => {
    assert.strictEqual(okResult.success, true);
    assert.strictEqual(okResult.reportId, 'report_x');
    assert.strictEqual(okResult.totalTokens, 150); // 50 (s4) + 100 (s5)
  });

  await check('writes a full_pipeline success log', async () => {
    const log = await ExecutionLog.findOne({ executionId: 'exec_ok', stage: 'full_pipeline', status: 'success' });
    assert.ok(log);
    assert.strictEqual(log.metadata.reportId, 'report_x');
  });

  // ---- Scenario B: Stage 3 fails twice then succeeds (retry works). ---------
  calls = [];
  let s3Attempts = 0;
  const retryResult = await new PipelineOrchestrator(stubs({
    stage3_risk_assessment: () => {
      s3Attempts++;
      if (s3Attempts < 3) throw new Error(`transient ${s3Attempts}`);
      return { success: true };
    },
    stage5_report_generation: () => ({ success: true, reportId: 'report_y' }),
  })).run(SPRINT, { executionId: 'exec_retry' });

  await check('retries a flaky stage within the run (2 fails then success)', () => {
    assert.strictEqual(retryResult.success, true);
    assert.strictEqual(retryResult.stageResults.stage3_risk_assessment.attempts, 3);
    assert.strictEqual(calls.filter((c) => c.key === 'stage5_report_generation').length, 1);
  });

  // ---- Scenario C: Stage 3 fails all 3 attempts → halt, no downstream. ------
  calls = [];
  const failResult = await new PipelineOrchestrator(stubs({
    stage3_risk_assessment: () => { throw new Error('persistent failure'); },
  })).run(SPRINT, { executionId: 'exec_fail' });

  await check('stops on persistent failure and does not run downstream stages', () => {
    assert.strictEqual(failResult.success, false);
    assert.strictEqual(failResult.failedStage, 'stage3_risk_assessment');
    assert.strictEqual(calls.filter((c) => c.key === 'stage4_recommendations').length, 0);
    assert.strictEqual(calls.filter((c) => c.key === 'stage5_report_generation').length, 0);
  });

  await check('records 3 attempts for the failed stage', () => {
    assert.strictEqual(failResult.stageResults.stage3_risk_assessment.attempts, 3);
  });

  await check('writes a full_pipeline failed log with details', async () => {
    const log = await ExecutionLog.findOne({ executionId: 'exec_fail', stage: 'full_pipeline', status: 'failed' });
    assert.ok(log);
    assert.strictEqual(log.errorDetails.failedStage, 'stage3_risk_assessment');
  });

  await check('getRunStatus reports per-stage status', async () => {
    const status = await PipelineOrchestrator.getRunStatus(SPRINT, 'exec_fail');
    assert.ok(status);
    assert.strictEqual(status.overall, 'failed');
    assert.strictEqual(status.failedStage, 'stage3_risk_assessment');
    const s3 = status.stages.find((s) => s.stage === 'stage3_risk_assessment');
    assert.strictEqual(s3.status, 'failed');
    const s4 = status.stages.find((s) => s.stage === 'stage4_recommendations');
    assert.strictEqual(s4.status, 'pending');
  });

  await mongoose.disconnect();
  await mongod.stop();

  console.log(`\n${'='.repeat(50)}`);
  console.log(`Passed: ${passed}  Failed: ${failed}`);
  console.log('='.repeat(50));
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((err) => { console.error(err); process.exit(1); });
