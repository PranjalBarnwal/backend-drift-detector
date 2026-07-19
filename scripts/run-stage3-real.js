/**
 * Run the FULL Stage 3 pipeline against the real DB (persists results).
 * Mirrors the POST /api/sprints/:id/assess-risk route, but as a script so the
 * output is visible. Makes real LLM calls and WRITES IssueRisk + SprintRisk docs.
 *
 * Usage: node scripts/run-stage3-real.js <sprintId>
 */

require('dotenv').config();
const mongoose = require('mongoose');
const connectDB = require('../src/config/database');
const IssueRisk = require('../src/models/IssueRisk');
const SprintRisk = require('../src/models/SprintRisk');
const Stage3RiskAssessment = require('../src/stages/stage3-risk-assessment');
const Stage3Agg = require('../src/stages/stage3-sprint-risk-aggregation');

const hr = (c = '─') => console.log(c.repeat(70));

async function main() {
  const sprintId = process.argv[2];
  if (!sprintId) {
    console.error('Usage: node scripts/run-stage3-real.js <sprintId>');
    process.exit(1);
  }

  await connectDB();
  const executionId = `exec_${Date.now()}`;
  console.log(`\n▶ Running Stage 3 for ${sprintId} (executionId=${executionId})\n`);

  // 1. Issue-level risk assessment (persists IssueRisk docs)
  const stage3 = new Stage3RiskAssessment();
  const issueResult = await stage3.execute(sprintId, { executionId });
  hr('═');
  console.log('ISSUE-LEVEL RESULT');
  hr('═');
  console.log(JSON.stringify(issueResult, null, 2));

  // 2. Sprint-level aggregation (persists a SprintRisk doc)
  const agg = new Stage3Agg();
  const sprintResult = await agg.execute(sprintId, { executionId });
  hr('═');
  console.log('SPRINT-LEVEL RESULT');
  hr('═');
  console.log(JSON.stringify(sprintResult, null, 2));

  // 3. Read back what was persisted
  const savedRisks = await IssueRisk.find({ sprintId, executionId }).lean();
  const savedSprint = await SprintRisk.getLatest(sprintId);

  hr('═');
  console.log(`PERSISTED IssueRisks (${savedRisks.length})`);
  hr('═');
  savedRisks.forEach((r) => {
    console.log(`  ${r.repoOwner}/${r.repoName}#${r.entityNumber}: ` +
      `primary=${r.primaryRiskType} (${r.entitySeverity})  priority=${r.priority || '—'}  ` +
      `status=${r.riskStatus}  risks=${(r.risks || []).length}` +
      `${r.llmMetadata?.missingDependencyRiskFlag ? '  ⚠ depAuditFlag' : ''}`);
  });

  hr('═');
  console.log('PERSISTED SprintRisk');
  hr('═');
  if (savedSprint) {
    console.log(`  overallRiskLevel: ${savedSprint.overallRiskLevel}`);
    console.log(`  topThreat: ${savedSprint.topThreat?.riskType} — ${savedSprint.topThreat?.description}`);
    console.log(`  sprintRisks: ${savedSprint.sprintRisks?.length}, prioritized: ${savedSprint.prioritizedRisks?.length}`);
    (savedSprint.prioritizedRisks || []).forEach((p) => {
      console.log(`    ${p.priority}: ${p.riskType || '—'} — ${p.description}  (cites ${p.supportingRiskIds?.length || 0})`);
    });
    console.log(`  summary: ${JSON.stringify(savedSprint.summary)}`);
  } else {
    console.log('  (none found)');
  }

  await mongoose.disconnect();
  console.log('\n✅ Done — results persisted to DB.\n');
}

main().catch(async (err) => {
  console.error('❌ Failed:', err.message);
  console.error(err.stack);
  try { await mongoose.disconnect(); } catch (_) {}
  process.exit(1);
});
