/**
 * Integration test for Stage 4 (Phase 4.6).
 *
 * Runs the full DB-backed pipeline against in-memory Mongo with the LLM STUBBED
 * (no OpenAI key / network). Verifies: context building (risk → state + repo role)
 * → recommendation validation → name guard → traceability resolution
 * (recommendation → risk → drift) → priority inheritance → inferred flagging
 * → persistence (idempotent per executionId).
 *
 * Run: node scripts/test-stage4-integration.js
 */

require('dotenv').config();
const assert = require('assert');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');

const Sprint = require('../src/models/Sprint');
const CurrentState = require('../src/models/CurrentState');
const IssueRisk = require('../src/models/IssueRisk');
const SprintRisk = require('../src/models/SprintRisk');
const Recommendation = require('../src/models/Recommendation');
const Stage4Recommendations = require('../src/stages/stage4-recommendations');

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

const SPRINT_ID = 'sprint_s4_it';
const EXEC = 'exec_s4_it';

// riskIds we will seed (must match the stub's citations)
const RISK_BE = `risk_${SPRINT_ID}_org_backend_10_${EXEC}`;
const RISK_FE = `risk_${SPRINT_ID}_org_frontend_20_${EXEC}`;

// --- Stubbed LLM: 3 recommendations exercising the important paths.
function makeLLM() {
  return {
    async generateRecommendations() {
      return {
        recommendations: [
          // 1. Grounded, cites the P1 backend risk. Clean generic text.
          {
            type: 'unblock_dependency',
            title: 'Unblock payments checkout dependency',
            action: 'Escalate the cross-repo dependency so a reviewer with backend/payments expertise can prioritise the /charge endpoint work.',
            urgency: 'immediate',
            expectedImpact: 'Unblocks the checkout flow and restores progress toward the sprint goal.',
            suggestedCriteria: ['reviewer with backend/payments expertise'],
            reasoning: 'The P1 dependency block halts the critical path.',
            rationale: { whyThisAction: 'Removes the blocker', whySkills: 'Backend/payments context needed', whyUrgent: 'Blocks sprint goal' },
            addressesRiskIds: [RISK_BE],
            confidence: 0.9,
          },
          // 2. Cites the FE risk BUT names a team member → name guard must scrub.
          {
            type: 'expedite_review',
            title: 'Expedite frontend auth review',
            action: 'Ask alice to review the frontend auth changes urgently.',
            urgency: 'soon',
            expectedImpact: 'Frontend auth merges so backend integration can proceed.',
            suggestedCriteria: ['reviewer with frontend/auth expertise'],
            reasoning: 'Frontend auth review is on the critical path for @alice team.',
            rationale: { whyThisAction: 'alice knows this code', whySkills: 'frontend/auth', whyUrgent: 'blocks integration' },
            addressesRiskIds: [RISK_FE],
            confidence: 0.8,
          },
          // 3. Cites a NON-EXISTENT risk → must be flagged inferred, priority default P2.
          {
            type: 'monitor',
            title: 'Watch CI stability',
            action: 'Monitor CI trends across repos.',
            urgency: 'monitor',
            expectedImpact: 'Early warning on flaky pipelines.',
            suggestedCriteria: ['engineer with CI/CD familiarity'],
            reasoning: 'General hygiene.',
            addressesRiskIds: ['risk_does_not_exist'],
            confidence: 0.5,
          },
        ],
        llmMetadata: { model: 'stub', tokensUsed: 42 },
      };
    },
  };
}

async function seed() {
  await new Sprint({
    sprintId: SPRINT_ID, name: 'S4 IT', goal: 'Ship payments checkout',
    startDate: new Date(Date.now() - 5 * 864e5), endDate: new Date(Date.now() + 5 * 864e5),
    repos: [
      { owner: 'org', repo: 'backend', milestoneName: 'M1', role: 'backend' },
      { owner: 'org', repo: 'frontend', milestoneName: 'M1', role: 'frontend' },
    ],
    teamMembers: [{ githubUsername: 'alice', role: 'dev' }],
  }).save();

  // Entity state for the join (repo role + url/labels)
  await new CurrentState({
    sprintId: SPRINT_ID, executionId: EXEC, stateId: 'st_be_10',
    repoOwner: 'org', repoName: 'backend', entityType: 'pull_request', entityNumber: 10,
    title: 'Payments checkout', state: 'open', labels: ['backend'],
    githubUrl: 'https://github.com/org/backend/pull/10',
    prDetails: { ciStatus: 'failure', reviewState: 'pending' },
  }).save();
  await new CurrentState({
    sprintId: SPRINT_ID, executionId: EXEC, stateId: 'st_fe_20',
    repoOwner: 'org', repoName: 'frontend', entityType: 'pull_request', entityNumber: 20,
    title: 'Auth UI', state: 'open', labels: ['frontend', 'auth'],
    githubUrl: 'https://github.com/org/frontend/pull/20',
  }).save();

  // Issue risks: BE = P1 (dependency_block), FE = P2 (delivery_delay)
  await new IssueRisk({
    riskId: RISK_BE, sprintId: SPRINT_ID, executionId: EXEC,
    repoOwner: 'org', repoName: 'backend', entityType: 'pull_request', entityNumber: 10,
    entityTitle: 'Payments checkout', riskStatus: 'new', priority: 'P1',
    risks: [{
      riskType: 'dependency_block', severity: 'high', confidence: 0.9,
      deliveryImpact: 'Blocks checkout', reasoning: 'r',
      supportingDriftIds: ['drift_be_1', 'drift_be_2'], isPrimary: true,
    }],
  }).save();
  await new IssueRisk({
    riskId: RISK_FE, sprintId: SPRINT_ID, executionId: EXEC,
    repoOwner: 'org', repoName: 'frontend', entityType: 'pull_request', entityNumber: 20,
    entityTitle: 'Auth UI', riskStatus: 'new', priority: 'P2',
    risks: [{
      riskType: 'delivery_delay', severity: 'medium', confidence: 0.8,
      deliveryImpact: 'Late', reasoning: 'r',
      supportingDriftIds: ['drift_fe_1'], isPrimary: true,
    }],
  }).save();

  // Sprint risk (Stage 4 reads getLatest to find the execution)
  await new SprintRisk({
    sprintRiskId: `sprintrisk_${SPRINT_ID}_${EXEC}`, sprintId: SPRINT_ID, executionId: EXEC,
    sprintRisks: [{
      riskType: 'dependency_block', description: 'chain', severity: 'high',
      status: 'new', affectedRepos: ['org/backend'], supportingRiskIds: [RISK_BE],
    }],
    prioritizedRisks: [
      { priority: 'P1', riskType: 'dependency_block', description: 'chain', rationale: 'x', supportingRiskIds: [RISK_BE] },
      { priority: 'P2', riskType: 'delivery_delay', description: 'late', rationale: 'y', supportingRiskIds: [RISK_FE] },
    ],
    topThreat: { riskType: 'dependency_block', description: 'chain', severity: 'high', rationale: 'x' },
    overallRiskLevel: 'critical',
    sprintContext: { sprintGoal: 'Ship payments checkout', daysRemaining: 5 },
  }).save();
}

async function main() {
  const mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());
  console.log('🧪 Stage 4 integration test (in-memory Mongo, stubbed LLM)...\n');

  await seed();

  const stage4 = new Stage4Recommendations();
  stage4.llmService = makeLLM();
  stage4._getLLM = () => stage4.llmService;
  const result = await stage4.execute(SPRINT_ID, { executionId: EXEC });

  await check('generates 3 recommendations', () => {
    assert.strictEqual(result.recommendationsGenerated, 3);
    assert.strictEqual(result.targetRisks, 2); // P1 + P2 risks
  });

  await check('grounded rec inherits P1 and resolves both backend drift ids', async () => {
    const rec = await Recommendation.findOne({ sprintId: SPRINT_ID, type: 'unblock_dependency' });
    assert.ok(rec);
    assert.strictEqual(rec.priority, 'P1');
    assert.deepStrictEqual(rec.supportingDriftIds.sort(), ['drift_be_1', 'drift_be_2']);
    assert.strictEqual(rec.inferred, false);
    assert.strictEqual(rec.targetEntities.length, 1);
    assert.strictEqual(rec.targetEntities[0].githubUrl, 'https://github.com/org/backend/pull/10');
  });

  await check('name guard scrubbed the team username + @mention', async () => {
    const rec = await Recommendation.findOne({ sprintId: SPRINT_ID, type: 'expedite_review' });
    assert.ok(rec);
    assert.strictEqual(result.nameGuardHits >= 1, true);
    // "alice" must not survive anywhere in the persisted text
    const blob = JSON.stringify(rec).toLowerCase();
    assert.ok(!/\balice\b/.test(blob), 'alice should have been scrubbed');
    assert.ok(!blob.includes('@alice'), '@alice should have been scrubbed');
    assert.strictEqual(rec.priority, 'P2'); // inherited from the FE risk
  });

  await check('rec citing a non-existent risk is flagged inferred, defaults P2', async () => {
    const rec = await Recommendation.findOne({ sprintId: SPRINT_ID, type: 'monitor' });
    assert.ok(rec);
    assert.strictEqual(rec.inferred, true);
    assert.strictEqual(rec.addressesRiskIds.length, 0);
    assert.strictEqual(rec.supportingDriftIds.length, 0);
    assert.strictEqual(rec.priority, 'P2');
    assert.strictEqual(result.inferredCount, 1);
  });

  await check('re-running is idempotent (still 3, not 6)', async () => {
    const s2 = new Stage4Recommendations();
    s2.llmService = makeLLM();
    s2._getLLM = () => s2.llmService;
    await s2.execute(SPRINT_ID, { executionId: EXEC });
    const count = await Recommendation.countDocuments({ sprintId: SPRINT_ID, executionId: EXEC });
    assert.strictEqual(count, 3);
  });

  await mongoose.disconnect();
  await mongod.stop();

  console.log(`\n${'='.repeat(50)}`);
  console.log(`Passed: ${passed}  Failed: ${failed}`);
  console.log('='.repeat(50));
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((err) => { console.error(err); process.exit(1); });
