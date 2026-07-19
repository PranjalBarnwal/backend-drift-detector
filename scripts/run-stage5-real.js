/**
 * Run Stage 5 (report generation) against the real DB (persists results).
 * Mirrors POST /api/sprints/:id/generate-report, but as a script so the output
 * is visible. Makes a real LLM call (narrative only) and WRITES a Report doc.
 * Then renders the stored report to markdown — the exact "combine on serve"
 * step a frontend will perform (Stage 6).
 *
 * Requires Stage 3 (risk assessment) to have run for the sprint already.
 * Stage 2 drift + Stage 4 recommendations enrich the report if present.
 *
 * Usage: node scripts/run-stage5-real.js <sprintId>
 */

require('dotenv').config();
const mongoose = require('mongoose');
const connectDB = require('../src/config/database');
const Report = require('../src/models/Report');
const Stage5Report = require('../src/stages/stage5-report');
const { renderMarkdown } = require('../src/utils/report-renderer');

const hr = (c = '─') => console.log(c.repeat(70));

async function main() {
  const sprintId = process.argv[2];
  if (!sprintId) {
    console.error('Usage: node scripts/run-stage5-real.js <sprintId>');
    process.exit(1);
  }

  await connectDB();
  console.log(`\n▶ Running Stage 5 for ${sprintId}\n`);

  const stage5 = new Stage5Report();
  const result = await stage5.execute(sprintId);

  hr('═');
  console.log('STAGE 5 RESULT');
  hr('═');
  console.log(JSON.stringify(result, null, 2));

  // Read the persisted report back and render it (the serve/combine step).
  const report = await Report.findOne({ reportId: result.reportId }).lean();

  hr('═');
  console.log('RENDERED REPORT (markdown — what a frontend would show)');
  hr('═');
  console.log(renderMarkdown(report));

  hr('═');
  console.log('TRACEABILITY (sourceRefs)');
  hr('═');
  console.log(JSON.stringify(report.sourceRefs, null, 2));

  await mongoose.disconnect();
  console.log('\n✅ Done — report persisted to DB.\n');
}

main().catch(async (err) => {
  console.error('❌ Failed:', err.message);
  console.error(err.stack);
  try { await mongoose.disconnect(); } catch (_) {}
  process.exit(1);
});
