/**
 * Stage 2.5 Integration Test
 * Runs sprint-level aggregation against an already-detected sprint.
 *
 * Prerequisite: run test-stage2-integration.js first (populates IssueDrift).
 *
 * Run: node scripts/test-sprint-aggregation-integration.js
 */

require('dotenv').config();
const mongoose = require('mongoose');
const IssueDrift = require('../src/models/IssueDrift');
const SprintDrift = require('../src/models/SprintDrift');
const Stage2SprintAggregation = require('../src/stages/stage2-sprint-aggregation');

const SPRINT_ID = process.env.TEST_SPRINT_ID || 'test_sprint_1';

async function run() {
  console.log('🧪 Stage 2.5 Sprint Aggregation Integration Test\n');
  console.log('='.repeat(60));

  try {
    await mongoose.connect(process.env.MONGODB_URI);
    console.log('✅ Connected to MongoDB\n');

    const driftCount = await IssueDrift.countDocuments({ sprintId: SPRINT_ID });
    console.log(`📋 IssueDrift records available: ${driftCount}`);
    if (driftCount === 0) {
      throw new Error('No IssueDrift records. Run test-stage2-integration.js first.');
    }

    console.log('🧹 Clearing previous SprintDrift records...');
    const cleared = await SprintDrift.deleteMany({ sprintId: SPRINT_ID });
    console.log(`✅ Removed ${cleared.deletedCount}\n`);

    console.log('🔄 Running sprint aggregation...');
    console.log(`   LLM: ${process.env.OPENAI_API_KEY ? 'ENABLED' : 'DISABLED (deterministic-only)'}\n`);

    const agg = new Stage2SprintAggregation();
    const result = await agg.execute(SPRINT_ID);

    console.log('\n✅ Aggregation complete!');
    console.log(`   Overall health       : ${result.overallHealth}`);
    console.log(`   Patterns found       : ${result.patternsFound}`);
    console.log(`   Cross-repo issues    : ${result.crossRepoIssuesFound}`);
    console.log(`   LLM tokens used      : ${result.totalTokens}`);
    console.log(`   Duration             : ${result.durationMs}ms`);

    console.log('\n📊 Summary statistics:');
    console.log(`   Entities with drift  : ${result.summary.totalIssueDrifts}`);
    console.log(`   Total drifts         : ${result.summary.totalDrifts}`);
    console.log(`   By severity          :`, result.summary.driftsBySeverity);
    console.log(`   By status            :`, result.summary.driftsByStatus);
    console.log(`   By type              :`, result.summary.driftsByType);
    console.log(`   Cross-repo impacts   : ${result.summary.crossRepoImpactCount}`);

    const doc = await SprintDrift.getLatest(SPRINT_ID);
    console.log('\n🔎 Detected patterns:');
    if (!doc.patterns.length) console.log('   (none)');
    doc.patterns.forEach((p) => {
      console.log(`   - ${p.patternType} [${p.severity}/${p.patternStatus}]: ${p.description}`);
    });

    console.log('\n🔗 Cross-repo issues:');
    if (!doc.crossRepoIssues.length) console.log('   (none)');
    doc.crossRepoIssues.forEach((i) => {
      console.log(`   - [${i.severity}/${i.status}] ${i.description} (${i.affectedRepos.join(', ')})`);
    });

    console.log('\n' + '='.repeat(60));
    console.log('\n✅ STAGE 2.5 INTEGRATION TEST COMPLETE\n');
  } catch (error) {
    console.error('\n❌ Test failed:', error.message);
    console.error(error.stack);
    process.exitCode = 1;
  } finally {
    await mongoose.disconnect();
    console.log('📊 Disconnected from MongoDB');
  }
}

run();
