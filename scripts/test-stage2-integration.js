/**
 * Stage 2 Integration Test
 * Runs issue-level drift detection against an already-collected sprint.
 *
 * Prerequisite: run scripts/test-stage1-integration.js first (populates
 * CurrentState + NormalizedEvent for the sprint).
 *
 * Run: node scripts/test-stage2-integration.js
 */

require('dotenv').config();
const mongoose = require('mongoose');
const Sprint = require('../src/models/Sprint');
const CurrentState = require('../src/models/CurrentState');
const IssueDrift = require('../src/models/IssueDrift');
const Stage2DriftDetection = require('../src/stages/stage2-drift-detection');

const SPRINT_ID = process.env.TEST_SPRINT_ID || 'test_sprint_1';

async function run() {
  console.log('🧪 Stage 2 Integration Test\n');
  console.log('='.repeat(60));

  try {
    console.log('\n📊 Step 1: Connecting to MongoDB...');
    await mongoose.connect(process.env.MONGODB_URI);
    console.log('✅ Connected\n');

    // Sanity: is there Stage 1 data to work with?
    const sprint = await Sprint.findOne({ sprintId: SPRINT_ID });
    if (!sprint) {
      throw new Error(`Sprint ${SPRINT_ID} not found. Run test-stage1-integration.js first.`);
    }
    const entityCount = await CurrentState.countDocuments({ sprintId: SPRINT_ID });
    console.log(`📋 Sprint: ${sprint.name}`);
    console.log(`📊 Entities available: ${entityCount}`);
    if (entityCount === 0) {
      throw new Error('No entities in CurrentState. Run Stage 1 collection first.');
    }

    // Clear previous drift results for a clean run
    console.log('\n🧹 Step 2: Clearing previous drift records...');
    const cleared = await IssueDrift.deleteMany({ sprintId: SPRINT_ID });
    console.log(`✅ Removed ${cleared.deletedCount} old drift records\n`);

    console.log('🔄 Step 3: Running Stage 2 drift detection...');
    console.log(`   LLM: ${process.env.OPENAI_API_KEY ? 'ENABLED' : 'DISABLED (deterministic-only)'}\n`);

    const stage2 = new Stage2DriftDetection();
    const result = await stage2.execute(SPRINT_ID);

    console.log('\n✅ Detection complete!');
    console.log(`   Entities processed : ${result.entitiesProcessed}`);
    console.log(`   Succeeded          : ${result.successCount}`);
    console.log(`   Failed             : ${result.failureCount}`);
    console.log(`   Entities w/ drift  : ${result.entitiesWithDrift}`);
    console.log(`   LLM tokens used    : ${result.totalTokens}`);
    console.log(`   Duration           : ${result.durationMs}ms`);

    // Show what got detected
    console.log('\n📊 Step 4: Detected drifts\n');
    const drifts = await IssueDrift.getForSprint(SPRINT_ID);

    if (drifts.length === 0) {
      console.log('   (No drift records — every entity was healthy)');
    }

    drifts.forEach((d) => {
      console.log(`   ${d.repoOwner}/${d.repoName}#${d.entityNumber} "${d.entityTitle}"`);
      console.log(`     overallSeverity: ${d.overallSeverity}, drifts: ${d.drifts.length}`);
      d.drifts.forEach((dd) => {
        console.log(`       - ${dd.driftType} [${dd.severity}/${dd.driftStatus}] conf=${dd.confidence}`);
        console.log(`         ${dd.reasoning}`);
        if (dd.evidence && dd.evidence.length) {
          console.log(`         evidence: ${dd.evidence.length} item(s)`);
        }
      });
      console.log();
    });

    console.log('='.repeat(60));
    console.log('\n✅ STAGE 2 INTEGRATION TEST COMPLETE\n');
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
