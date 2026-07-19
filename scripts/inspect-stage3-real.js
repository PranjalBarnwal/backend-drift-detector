/**
 * Stage 3 REAL-DATA inspection (read-only, makes real LLM calls).
 *
 * Connects to the real MongoDB (MONGODB_URI), reads actual Stage 2 IssueDrift
 * data for a sprint, runs the REAL Stage 3 LLM assessment on it, and prints the
 * output. Nothing is written to the database — this is purely to SEE the output.
 *
 * ⚠️  This DOES call OpenAI (spends tokens) and DOES read your live Atlas DB.
 *
 * Usage:
 *   node scripts/inspect-stage3-real.js                 # lists sprints, then exits
 *   node scripts/inspect-stage3-real.js <sprintId>      # inspect all drifted entities
 *   node scripts/inspect-stage3-real.js <sprintId> 3    # limit to first N entities
 *   node scripts/inspect-stage3-real.js <sprintId> 3 agg  # also run sprint aggregation
 */

require('dotenv').config();
const mongoose = require('mongoose');
const connectDB = require('../src/config/database');

const Sprint = require('../src/models/Sprint');
const IssueDrift = require('../src/models/IssueDrift');
const RiskContextBuilder = require('../src/utils/risk-context-builder');
const LLMService = require('../src/services/llm-service');
const Stage3RiskAssessment = require('../src/stages/stage3-risk-assessment');
const Stage3Agg = require('../src/stages/stage3-sprint-risk-aggregation');

const hr = (c = '─') => console.log(c.repeat(70));

function latestDriftPerEntity(allDrifts) {
  const seen = new Map();
  for (const d of allDrifts) {
    const key = `${d.repoOwner}/${d.repoName}/${d.entityType}/${d.entityNumber}`;
    if (!seen.has(key)) seen.set(key, d);
  }
  return Array.from(seen.values());
}

async function main() {
  const [, , sprintId, limitArg, aggFlag] = process.argv;
  const limit = limitArg && !Number.isNaN(Number(limitArg)) ? Number(limitArg) : Infinity;

  await connectDB();

  // No sprintId → list available sprints and their drift counts, then exit.
  if (!sprintId) {
    const sprints = await Sprint.find().sort({ createdAt: -1 });
    console.log(`\nFound ${sprints.length} sprint(s):\n`);
    for (const s of sprints) {
      const driftCount = await IssueDrift.countDocuments({ sprintId: s.sprintId });
      console.log(`  ${s.sprintId}  "${s.name}"  — ${driftCount} IssueDrift docs`);
    }
    console.log('\nRe-run with:  node scripts/inspect-stage3-real.js <sprintId> [limit] [agg]\n');
    await mongoose.disconnect();
    return;
  }

  const sprint = await Sprint.findOne({ sprintId });
  if (!sprint) {
    console.error(`❌ Sprint "${sprintId}" not found.`);
    await mongoose.disconnect();
    process.exit(1);
  }

  console.log(`\n📋 Sprint: ${sprint.name} (${sprintId})`);
  console.log(`   Goal: ${sprint.goal}`);

  const allDrifts = await IssueDrift.find({ sprintId }).sort({ detectedAt: -1 });
  const drifted = latestDriftPerEntity(allDrifts)
    .filter((d) => Array.isArray(d.drifts) && d.drifts.some((x) => x.driftStatus !== 'resolved'));

  console.log(`   Drifted entities with active drift: ${drifted.length}`);
  if (drifted.length === 0) {
    console.log('\n⚠️  No active drifted entities — Stage 2 found nothing to assess. Nothing to show.\n');
    await mongoose.disconnect();
    return;
  }

  if (!process.env.OPENAI_API_KEY) {
    console.error('\n❌ OPENAI_API_KEY not set — cannot make the real LLM call.\n');
    await mongoose.disconnect();
    process.exit(1);
  }

  const contextBuilder = new RiskContextBuilder();
  const llm = new LLMService();
  const stage = new Stage3RiskAssessment(); // used only for its pure validation helpers

  const targets = drifted.slice(0, limit);
  console.log(`\n🤖 Running REAL LLM assessment on ${targets.length} entity(ies)...\n`);

  let totalTokens = 0;

  for (const issueDrift of targets) {
    const label = `${issueDrift.repoOwner}/${issueDrift.repoName}#${issueDrift.entityNumber}`;
    hr('═');
    console.log(`ENTITY: ${label}  —  ${issueDrift.entityTitle || '(no title)'}`);
    hr('═');

    // 1. Context that gets sent to the LLM
    const context = await contextBuilder.build(issueDrift, sprint);
    console.log(`\n  Drifts fed to LLM (${context.drifts.length}):`);
    context.drifts.forEach((d, i) => {
      console.log(`   [${i + 1}] ${d.driftType} (${d.severity}, ${d.driftStatus || 'new'})` +
        `${d.crossRepoImpact ? ' [cross-repo]' : ''} — ${d.reasoning}`);
    });
    console.log(`  Comments: ${context.comments.length}, previousRisk: ${context.previousRisk ? 'yes' : 'no'}`);

    // 2. REAL LLM call
    const result = await llm.assessIssueRisk(context);
    totalTokens += result.llmMetadata?.tokensUsed || 0;

    console.log(`\n  ── RAW LLM OUTPUT (${result.llmMetadata?.tokensUsed || 0} tokens, ${result.llmMetadata?.latencyMs || 0}ms) ──`);
    if (result.llmMetadata?.error) {
      console.log(`  ❌ LLM error: ${result.llmMetadata.error}`);
    }
    console.log(`  reasoning: ${result.reasoning}`);
    (result.risks || []).forEach((r, i) => {
      console.log(`   [${i + 1}] ${r.riskType} (${r.severity}, conf ${r.confidence}, primary=${r.isPrimary})`);
      console.log(`       impact: ${r.deliveryImpact}`);
      console.log(`       cites:  ${(r.supportingDriftIds || []).join(', ') || '(none)'}`);
    });

    // 3. What survives validation + deterministic primary selection
    const validDriftIds = new Set((issueDrift.drifts || []).map((d) => d.driftId).filter(Boolean));
    const validated = stage._validateRisks(result.risks, validDriftIds);
    const finalRisks = stage._selectPrimary(validated);
    const auditFlag = stage._auditDependencyRisk(issueDrift.drifts || [], finalRisks);

    console.log(`\n  ── AFTER VALIDATION (what WOULD be saved) ──`);
    console.log(`  risks kept: ${finalRisks.length}/${(result.risks || []).length}` +
      `   dependencyAuditFlag: ${auditFlag}`);
    finalRisks.forEach((r) => {
      console.log(`   • ${r.riskType} (${r.severity})${r.isPrimary ? '  ⭐ PRIMARY' : ''}`);
    });
    console.log('');
  }

  hr('═');
  console.log(`TOTAL TOKENS: ${totalTokens}   (read-only — nothing was saved)`);
  hr('═');

  // Optional: run the real sprint-level aggregation too (also LLM, also read-only here).
  if (aggFlag === 'agg') {
    console.log('\n🤖 Running REAL sprint aggregation (needs persisted IssueRisks)...');
    console.log('   NOTE: aggregation reads IssueRisk docs from the DB. If Stage 3 was');
    console.log('   never actually run (via the API), there are none to aggregate.');
    const agg = new Stage3Agg();
    const IssueRisk = require('../src/models/IssueRisk');
    const existing = await IssueRisk.countDocuments({ sprintId });
    console.log(`   IssueRisk docs currently in DB for this sprint: ${existing}`);
  }

  await mongoose.disconnect();
  console.log('\n✅ Done.\n');
}

main().catch(async (err) => {
  console.error('❌ Inspection failed:', err.message);
  console.error(err.stack);
  try { await mongoose.disconnect(); } catch (_) {}
  process.exit(1);
});
