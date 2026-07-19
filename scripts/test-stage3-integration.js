/**
 * Integration test for Stage 3 (Phase 3.6).
 *
 * Runs the full DB-backed pipeline against in-memory Mongo with the LLM STUBBED
 * (no OpenAI key / network). Verifies: context building → issue-risk persistence
 * → deterministic primary selection → dependency audit flag → sprint aggregation
 * → prioritizedRisks source-of-truth → priority write-back onto IssueRisks.
 *
 * Run: node scripts/test-stage3-integration.js
 */

require('dotenv').config();
const assert = require('assert');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');

const Sprint = require('../src/models/Sprint');
const CurrentState = require('../src/models/CurrentState');
const NormalizedEvent = require('../src/models/NormalizedEvent');
const IssueDrift = require('../src/models/IssueDrift');
const IssueRisk = require('../src/models/IssueRisk');
const SprintRisk = require('../src/models/SprintRisk');
const Stage3RiskAssessment = require('../src/stages/stage3-risk-assessment');
const Stage3Agg = require('../src/stages/stage3-sprint-risk-aggregation');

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

const SPRINT_ID = 'sprint_s3_it';
const EXEC = 'exec_s3_it';

// --- Stubbed LLM: deterministic, keyed off the entity so assertions are stable.
function makeIssueLLM() {
  return {
    async assessIssueRisk(context) {
      const { entity, drifts } = context;
      const driftId = (drifts[0] || {}).driftId;
      // #101 (blocked) → produce a dependency_block + a lower quality risk.
      if (entity.entityNumber === 101) {
        return {
          risks: [
            { riskType: 'quality', severity: 'low', confidence: 0.7,
              supportingDriftIds: [driftId], deliveryImpact: 'minor', reasoning: 'r', isPrimary: true },
            { riskType: 'dependency_block', severity: 'high', confidence: 0.9,
              supportingDriftIds: [driftId], deliveryImpact: 'blocks goal', reasoning: 'r',
              affectedRepos: ['org/backend'], isPrimary: false },
          ],
          reasoning: 'compound', llmMetadata: { model: 'stub', tokensUsed: 10 },
        };
      }
      // #202 (blocked) → LLM DROPS the dependency risk → audit must flag it.
      if (entity.entityNumber === 202) {
        return {
          risks: [
            { riskType: 'delivery_delay', severity: 'medium', confidence: 0.8,
              supportingDriftIds: [driftId], deliveryImpact: 'late', reasoning: 'r', isPrimary: true },
          ],
          reasoning: 'x', llmMetadata: { model: 'stub', tokensUsed: 8 },
        };
      }
      return { risks: [], reasoning: '', llmMetadata: { model: 'stub', tokensUsed: 0 } };
    },
  };
}

function makeAggLLM() {
  return {
    async aggregateSprintRisks(issueRisks) {
      const ids = issueRisks.map((r) => r.riskId);
      return {
        sprintRisks: [
          { riskType: 'dependency_block', description: 'Cross-repo chain', severity: 'high',
            status: 'new', affectedRepos: ['org/backend'], supportingRiskIds: ids },
        ],
        prioritizedRisks: [
          { priority: 'P1', riskType: 'dependency_block', description: 'chain',
            rationale: 'blocks goal', supportingRiskIds: ids },
        ],
        topThreat: { riskType: 'dependency_block', description: 'chain', severity: 'high', rationale: 'x' },
        overallRiskLevel: 'critical',
        llmMetadata: { model: 'stub', tokensUsed: 20 },
      };
    },
  };
}

async function seed() {
  await new Sprint({
    sprintId: SPRINT_ID, name: 'S3 IT', goal: 'Ship payments',
    startDate: new Date(Date.now() - 5 * 864e5), endDate: new Date(Date.now() + 5 * 864e5),
    repos: [{ owner: 'org', repo: 'backend', milestoneName: 'M1', role: 'backend' }],
    teamMembers: [{ githubUsername: 'alice', role: 'dev' }],
  }).save();

  for (const num of [101, 202]) {
    await new CurrentState({
      sprintId: SPRINT_ID, executionId: EXEC, stateId: `st_${num}`,
      repoOwner: 'org', repoName: 'backend', entityType: 'issue', entityNumber: num,
      title: `Issue ${num}`, state: 'open', assignees: ['alice'], labels: [],
      activity: { ageInDays: 7, staleSinceDays: 2 },
    }).save();

    await new NormalizedEvent({
      sprintId: SPRINT_ID, executionId: EXEC, eventId: `evt_${num}`,
      eventType: 'comment_created', repoOwner: 'org', repoName: 'backend',
      entityType: 'issue', entityNumber: num, timestamp: new Date(), actor: 'alice',
      eventData: { body: 'blocked by upstream' },
    }).save();

    await new IssueDrift({
      driftId: `drift_${num}`, sprintId: SPRINT_ID, executionId: EXEC,
      repoOwner: 'org', repoName: 'backend', entityType: 'issue', entityNumber: num,
      entityTitle: `Issue ${num}`,
      drifts: [{
        driftId: `d_${num}`, driftType: 'blocked', severity: 'high', driftStatus: 'continuing',
        confidence: 0.9, reasoning: 'blocked', crossRepoImpact: true, affectedRepos: ['org/frontend'],
      }],
      detectedAt: new Date(),
    }).save();
  }
}

async function main() {
  console.log('🧪 Stage 3 integration test (in-memory Mongo, stubbed LLM)...\n');
  const mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());
  await seed();

  // --- Run issue-level assessment with stubbed LLM
  const stage3 = new Stage3RiskAssessment();
  stage3.llmService = makeIssueLLM();
  // Force _getLLM to use the stub regardless of env
  stage3._getLLM = () => stage3.llmService;
  const issueResult = await stage3.execute(SPRINT_ID, { executionId: EXEC });

  await check('processes both drifted entities', () => {
    assert.strictEqual(issueResult.entitiesProcessed, 2);
    assert.strictEqual(issueResult.successCount, 2);
  });

  await check('#101 primary is dependency_block (deterministic override of LLM isPrimary)', async () => {
    const r = await IssueRisk.findOne({ sprintId: SPRINT_ID, entityNumber: 101 });
    assert.strictEqual(r.primaryRiskType, 'dependency_block');
    assert.strictEqual(r.entitySeverity, 'high');
    assert.strictEqual(r.risks.filter((x) => x.isPrimary).length, 1);
  });

  await check('#202 dependency audit flag set (LLM dropped the dependency risk)', async () => {
    const r = await IssueRisk.findOne({ sprintId: SPRINT_ID, entityNumber: 202 });
    assert.strictEqual(r.llmMetadata.missingDependencyRiskFlag, true);
    assert.strictEqual(r.primaryRiskType, 'delivery_delay');
  });

  await check('issue result reports one dependency audit flag', () => {
    assert.strictEqual(issueResult.dependencyAuditFlags, 1);
  });

  // --- Run aggregation with stubbed LLM
  const agg = new Stage3Agg();
  agg.llmService = makeAggLLM();
  agg._getLLM = () => agg.llmService;
  const aggResult = await agg.execute(SPRINT_ID, { executionId: EXEC });

  await check('sprint risk persisted as critical', async () => {
    const sr = await SprintRisk.getLatest(SPRINT_ID);
    assert.ok(sr);
    assert.strictEqual(sr.overallRiskLevel, 'critical');
    assert.strictEqual(sr.prioritizedRisks.length, 1);
    assert.strictEqual(sr.prioritizedRisks[0].priority, 'P1');
  });

  await check('summary surfaces the missing-dependency count', async () => {
    const sr = await SprintRisk.getLatest(SPRINT_ID);
    assert.strictEqual(sr.summary.missingDependencyRiskCount, 1);
    assert.strictEqual(aggResult.missingDependencyRiskCount, 1);
  });

  await check('priority written back onto both cited IssueRisks (P1)', async () => {
    const risks = await IssueRisk.find({ sprintId: SPRINT_ID, executionId: EXEC });
    assert.strictEqual(risks.length, 2);
    assert.ok(risks.every((r) => r.priority === 'P1'), 'both should be P1');
  });

  await mongoose.disconnect();
  await mongod.stop();

  console.log(`\n${'='.repeat(50)}`);
  console.log(`Passed: ${passed}  Failed: ${failed}`);
  console.log('='.repeat(50));
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((err) => { console.error(err); process.exit(1); });
