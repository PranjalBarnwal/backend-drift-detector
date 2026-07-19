/**
 * Integration test for Stage 5 (Report Generation).
 *
 * Runs the full DB-backed pipeline against in-memory Mongo with the LLM STUBBED
 * (no OpenAI key / network). Verifies: context assembly from Stage 2/3/4 output
 * → deterministic sections (verbatim copies) → day-over-day from status fields
 * → narrative persistence → traceability (sourceRefs) → health reconciliation
 * → idempotency per executionId → markdown render (the "combine on serve" step).
 *
 * Run: node scripts/test-stage5-integration.js
 */

require('dotenv').config();
const assert = require('assert');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');

const Sprint = require('../src/models/Sprint');
const SprintDrift = require('../src/models/SprintDrift');
const SprintRisk = require('../src/models/SprintRisk');
const IssueRisk = require('../src/models/IssueRisk');
const Recommendation = require('../src/models/Recommendation');
const Report = require('../src/models/Report');
const Stage5Report = require('../src/stages/stage5-report');
const { renderMarkdown } = require('../src/utils/report-renderer');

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

const SPRINT_ID = 'sprint_s5_it';
const EXEC = 'exec_s5_it';
const RISK_BE = `risk_${SPRINT_ID}_org_backend_10_${EXEC}`;

// --- Stubbed LLM: narrative only. Echoes given facts, invents nothing.
function makeLLM() {
  return {
    async generateReportNarrative(context) {
      return {
        narrative: {
          // Deliberately leak a person name + @mention to exercise the guard.
          executiveSummary:
            `Sprint "${context.sprint.name}" is ${context.overallHealth}. ` +
            `${context.sections.topRisks.length} prioritized risks are open; alice owns the blocker.`,
          overallOutlook:
            'Sprint remains recoverable if @alice addresses the top-priority actions today.',
        },
        llmMetadata: { model: 'stub', tokensUsed: 77 },
      };
    },
  };
}

async function seed() {
  await new Sprint({
    sprintId: SPRINT_ID, name: 'Payments Sprint', goal: 'Ship payments checkout',
    startDate: new Date(Date.now() - 5 * 864e5), endDate: new Date(Date.now() + 5 * 864e5),
    repos: [
      { owner: 'org', repo: 'backend', milestoneName: 'M1', role: 'backend' },
      { owner: 'org', repo: 'frontend', milestoneName: 'M1', role: 'frontend' },
    ],
    teamMembers: [{ githubUsername: 'alice', role: 'dev' }],
  }).save();

  // Stage 2 output: patterns with mixed statuses (drives day-over-day + keyChanges)
  await new SprintDrift({
    sprintDriftId: `sd_${SPRINT_ID}_${EXEC}`, sprintId: SPRINT_ID, executionId: EXEC,
    patterns: [
      { patternType: 'review_bottleneck', description: 'Three PRs under review', severity: 'high', patternStatus: 'new', affectedRepos: ['org/backend'] },
      { patternType: 'scope_creep', description: 'Scope increased', severity: 'medium', patternStatus: 'continuing', affectedRepos: ['org/frontend'] },
      { patternType: 'ci_instability', description: 'CI flaky on backend', severity: 'low', patternStatus: 'resolved', affectedRepos: ['org/backend'] },
    ],
    overallHealth: 'at_risk',
    summary: { totalIssueDrifts: 3, totalDrifts: 5 },
  }).save();

  // Stage 3 output: prioritized risks (source of truth) + mixed statuses
  await new IssueRisk({
    riskId: RISK_BE, sprintId: SPRINT_ID, executionId: EXEC,
    repoOwner: 'org', repoName: 'backend', entityType: 'pull_request', entityNumber: 10,
    entityTitle: 'Payments checkout', riskStatus: 'new', priority: 'P1',
    risks: [{ riskType: 'dependency_block', severity: 'high', confidence: 0.9, deliveryImpact: 'Blocks checkout', reasoning: 'r', supportingDriftIds: ['drift_be_1'], isPrimary: true }],
  }).save();

  await new SprintRisk({
    sprintRiskId: `sr_${SPRINT_ID}_${EXEC}`, sprintId: SPRINT_ID, executionId: EXEC,
    sprintRisks: [
      { riskType: 'dependency_block', description: 'Checkout blocked on payments API', severity: 'high', status: 'new', affectedRepos: ['org/backend'], supportingRiskIds: [RISK_BE] },
      { riskType: 'capacity', description: 'Emergent capacity concern', severity: 'medium', status: 'escalated', affectedRepos: [], supportingRiskIds: [], inferred: true },
    ],
    prioritizedRisks: [
      { priority: 'P1', riskType: 'dependency_block', description: 'Checkout blocked on payments API', rationale: 'critical path', supportingRiskIds: [RISK_BE] },
      { priority: 'P2', riskType: 'capacity', description: 'Emergent capacity concern', rationale: 'thin coverage', supportingRiskIds: [], inferred: true },
    ],
    topThreat: { riskType: 'dependency_block', description: 'Checkout blocked on payments API', severity: 'high', rationale: 'critical path' },
    overallRiskLevel: 'critical',
    summary: { totalIssueRisks: 1, inferredRiskCount: 1 },
    sprintContext: { sprintName: 'Payments Sprint', sprintGoal: 'Ship payments checkout', daysRemaining: 5, percentComplete: 50 },
  }).save();

  // Stage 4 output: one recommendation (generic, traceable)
  await new Recommendation({
    recommendationId: `rec_${SPRINT_ID}_${EXEC}_1`, sprintId: SPRINT_ID, executionId: EXEC,
    type: 'unblock_dependency', title: 'Unblock payments checkout dependency',
    action: 'Escalate the cross-repo dependency so a reviewer with backend/payments expertise can prioritise the /charge endpoint.',
    priority: 'P1', urgency: 'immediate',
    expectedImpact: 'Unblocks the checkout flow.',
    suggestedCriteria: ['reviewer with backend/payments expertise'],
    reasoning: 'The P1 dependency block halts the critical path.',
    addressesRiskIds: [RISK_BE], supportingDriftIds: ['drift_be_1'], confidence: 0.9,
  }).save();
}

async function runStage5(executionId = EXEC) {
  const stage5 = new Stage5Report();
  stage5.llmService = makeLLM();
  stage5._getLLM = () => stage5.llmService;
  return stage5.execute(SPRINT_ID, { executionId });
}

async function main() {
  const mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());
  console.log('🧪 Stage 5 integration test (in-memory Mongo, stubbed LLM)...\n');

  await seed();
  const result = await runStage5();

  await check('generates a report with delivery-lens health', () => {
    assert.strictEqual(result.success, true);
    assert.strictEqual(result.overallHealth, 'critical'); // from SprintRisk, not drift
  });

  await check('sections are copied verbatim from stored Stage 2/3/4 output', async () => {
    const report = await Report.getLatest(SPRINT_ID);
    assert.strictEqual(report.sections.keyChanges.length, 3);      // 3 drift patterns
    assert.strictEqual(report.sections.topRisks.length, 2);        // 2 prioritized risks
    assert.strictEqual(report.sections.recommendedActions.length, 1); // 1 rec
    // top risk order preserved (P1 first) + verbatim description
    assert.strictEqual(report.sections.topRisks[0].priority, 'P1');
    assert.strictEqual(report.sections.topRisks[0].description, 'Checkout blocked on payments API');
    // inferred flag carried through
    assert.strictEqual(report.sections.topRisks[1].inferred, true);
  });

  await check('day-over-day derived from existing status fields (excludes continuing)', async () => {
    const report = await Report.getLatest(SPRINT_ID);
    const changes = report.sections.changesSinceLast;
    // pattern: new + resolved (continuing excluded); risk: new + escalated
    const kinds = changes.map((c) => `${c.kind}:${c.change}`).sort();
    assert.deepStrictEqual(kinds, ['pattern:new', 'pattern:resolved', 'risk:escalated', 'risk:new']);
  });

  await check('narrative is persisted (no repeat LLM cost on serve)', async () => {
    const report = await Report.getLatest(SPRINT_ID);
    assert.ok(report.narrative.executiveSummary.includes('Payments Sprint'));
    assert.ok(report.narrative.overallOutlook.length > 0);
    assert.strictEqual(report.llmMetadata.tokensUsed, 77);
    assert.strictEqual(result.narrativeGenerated, true);
  });

  await check('name guard scrubs person names from the narrative', async () => {
    const report = await Report.getLatest(SPRINT_ID);
    const blob = `${report.narrative.executiveSummary} ${report.narrative.overallOutlook}`;
    assert.ok(!/\balice\b/i.test(blob), 'team name should be scrubbed');
    assert.ok(!blob.includes('@alice'), '@mention should be scrubbed');
    // the surrounding facts are preserved
    assert.ok(report.narrative.executiveSummary.includes('Payments Sprint'));
  });

  await check('sourceRefs preserve full traceability', async () => {
    const report = await Report.getLatest(SPRINT_ID);
    assert.strictEqual(report.sourceRefs.sprintRiskId, `sr_${SPRINT_ID}_${EXEC}`);
    assert.strictEqual(report.sourceRefs.sprintDriftId, `sd_${SPRINT_ID}_${EXEC}`);
    assert.deepStrictEqual(report.sourceRefs.recommendationIds, [`rec_${SPRINT_ID}_${EXEC}_1`]);
  });

  await check('health reconciliation surfaces the drift/risk disagreement', async () => {
    const report = await Report.getLatest(SPRINT_ID);
    // SprintRisk=critical, SprintDrift=at_risk → surfaced, not fixed
    assert.ok(report.healthReconciliation);
    assert.strictEqual(report.healthReconciliation.riskLevel, 'critical');
    assert.strictEqual(report.healthReconciliation.driftHealth, 'at_risk');
  });

  await check('stats are computed deterministically', async () => {
    const report = await Report.getLatest(SPRINT_ID);
    assert.strictEqual(report.stats.totalRecommendations, 1);
    assert.strictEqual(report.stats.p1Count, 1);
    assert.strictEqual(report.stats.inferredCount, 1); // 1 inferred sprint risk
  });

  await check('re-running is idempotent (one report per execution)', async () => {
    await runStage5();
    const count = await Report.countDocuments({ sprintId: SPRINT_ID, executionId: EXEC });
    assert.strictEqual(count, 1);
  });

  await check('markdown render combines the stored ingredients (serve step)', async () => {
    const report = await Report.getLatest(SPRINT_ID);
    const md = renderMarkdown(report);
    assert.ok(md.includes('Payments Sprint'));
    assert.ok(/critical/i.test(md));
    assert.ok(md.includes('Unblock payments checkout dependency'));
    assert.ok(md.includes('Checkout blocked on payments API'));
    // no person names leak through the report
    assert.ok(!/\balice\b/i.test(md), 'no team name should appear');
  });

  await mongoose.disconnect();
  await mongod.stop();

  console.log(`\n${'='.repeat(50)}`);
  console.log(`Passed: ${passed}  Failed: ${failed}`);
  console.log('='.repeat(50));
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((err) => { console.error(err); process.exit(1); });
