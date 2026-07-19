/**
 * Run Stage 4 (recommendations) against the real DB (persists results).
 * Mirrors POST /api/sprints/:id/generate-recommendations, but as a script so the
 * output is visible. Makes a real LLM call and WRITES Recommendation docs.
 *
 * Requires Stage 3 (risk assessment) to have run for the sprint already.
 *
 * Usage: node scripts/run-stage4-real.js <sprintId> [includeP3]
 */

require('dotenv').config();
const mongoose = require('mongoose');
const connectDB = require('../src/config/database');
const Recommendation = require('../src/models/Recommendation');
const Stage4Recommendations = require('../src/stages/stage4-recommendations');

const hr = (c = '─') => console.log(c.repeat(70));

async function main() {
  const sprintId = process.argv[2];
  const includeP3 = process.argv[3] === 'includeP3';
  if (!sprintId) {
    console.error('Usage: node scripts/run-stage4-real.js <sprintId> [includeP3]');
    process.exit(1);
  }

  await connectDB();
  const executionId = `exec_${Date.now()}`;
  console.log(`\n▶ Running Stage 4 for ${sprintId} (executionId=${executionId}, includeP3=${includeP3})\n`);

  const stage4 = new Stage4Recommendations();
  const result = await stage4.execute(sprintId, { executionId, includeP3 });

  hr('═');
  console.log('STAGE 4 RESULT');
  hr('═');
  console.log(JSON.stringify(result, null, 2));

  const saved = await Recommendation.find({ sprintId, executionId }).lean();

  hr('═');
  console.log(`PERSISTED Recommendations (${saved.length})`);
  hr('═');
  saved.forEach((r) => {
    console.log(`\n  [${r.priority}/${r.urgency}] ${r.type} — ${r.title}${r.inferred ? '  ⚠ inferred' : ''}`);
    console.log(`    action: ${r.action}`);
    console.log(`    criteria: ${(r.suggestedCriteria || []).join(' | ') || '—'}`);
    console.log(`    impact: ${r.expectedImpact}`);
    console.log(`    addressesRiskIds: ${(r.addressesRiskIds || []).length}  supportingDriftIds: ${(r.supportingDriftIds || []).length}`);
    console.log(`    targets: ${(r.targetEntities || []).map((t) => `${t.repo}#${t.number}`).join(', ') || '—'}`);
    console.log(`    confidence: ${r.confidence}`);
  });

  await mongoose.disconnect();
  console.log('\n✅ Done — recommendations persisted to DB.\n');
}

main().catch(async (err) => {
  console.error('❌ Failed:', err.message);
  console.error(err.stack);
  try { await mongoose.disconnect(); } catch (_) {}
  process.exit(1);
});
