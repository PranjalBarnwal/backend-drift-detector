/**
 * Run the FULL pipeline (Stages 1→5) against the real DB in ONE call.
 * Mirrors POST /api/sprints/:id/run, but SYNCHRONOUSLY (awaits the whole run)
 * so the output is visible in the terminal. Makes real GitHub + LLM calls and
 * writes drifts/risks/recs/report to Mongo — all sharing one executionId.
 *
 * Usage: node scripts/run-pipeline-real.js <sprintId>
 */

require('dotenv').config();
const mongoose = require('mongoose');
const connectDB = require('../src/config/database');
const Report = require('../src/models/Report');
const PipelineOrchestrator = require('../src/stages/pipeline-orchestrator');
const { renderMarkdown } = require('../src/utils/report-renderer');

const hr = (c = '─') => console.log(c.repeat(70));

async function main() {
  const sprintId = process.argv[2];
  if (!sprintId) {
    console.error('Usage: node scripts/run-pipeline-real.js <sprintId>');
    process.exit(1);
  }

  await connectDB();
  const executionId = `exec_${Date.now()}`;
  console.log(`\n▶ Running FULL pipeline for ${sprintId} (executionId=${executionId})\n`);

  const result = await new PipelineOrchestrator().run(sprintId, { executionId });

  hr('═');
  console.log('PIPELINE RESULT');
  hr('═');
  console.log(JSON.stringify({
    success: result.success,
    executionId: result.executionId,
    reportId: result.reportId,
    failedStage: result.failedStage,
    totalTokens: result.totalTokens,
    durationMs: result.durationMs,
    stages: Object.fromEntries(
      Object.entries(result.stageResults || {}).map(([k, v]) => [k, { status: v.status, attempts: v.attempts, durationMs: v.durationMs, error: v.error }])
    ),
  }, null, 2));

  if (result.success && result.reportId) {
    const report = await Report.findOne({ reportId: result.reportId }).lean();
    if (report) {
      hr('═');
      console.log('FINAL REPORT (rendered)');
      hr('═');
      console.log(renderMarkdown(report));
    }
  }

  await mongoose.disconnect();
  console.log(`\n${result.success ? '✅' : '❌'} Pipeline ${result.success ? 'complete' : 'failed'} — all records share executionId=${executionId}.\n`);
  process.exit(result.success ? 0 : 1);
}

main().catch(async (err) => {
  console.error('❌ Failed:', err.message);
  console.error(err.stack);
  try { await mongoose.disconnect(); } catch (_) {}
  process.exit(1);
});
