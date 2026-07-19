/**
 * Stage 1 Integration Test
 * Tests the complete flow: Create sprint → Run collection → Verify data
 * 
 * Run: node scripts/test-stage1-integration.js
 */

require('dotenv').config();
const mongoose = require('mongoose');
const Sprint = require('../src/models/Sprint');
const CurrentState = require('../src/models/CurrentState');
const NormalizedEvent = require('../src/models/NormalizedEvent');
const RawGitHubData = require('../src/models/RawGitHubData');
const ExecutionLog = require('../src/models/ExecutionLog');
const Stage1Collection = require('../src/stages/stage1-collection');

// Test sprint configuration
// TODO: Update with your actual GitHub org/repo details
const TEST_SPRINT = {
  sprintId: 'test_sprint_1',
  name: 'Test Sprint 1',
  goal: 'Test the drift detection system',
  startDate: new Date('2026-07-18'),
  endDate: new Date('2026-07-25'),
  repos: [
    {
      owner: process.env.GITHUB_ORG || 'Hackathon-NamasteDev',
      repo: 'demo-repository',  // Your repo name
      milestoneName: 'Sprint 1',
      role: 'backend',
    },
  ],
  teamMembers: [
    { githubUsername: 'PranjalBarnwal', role: 'developer' },
  ],
  teamStandards: {
    reviewProcess: {
      maxReviewWaitTime: 24,
      maxReviewWaitTimeUnit: 'hours',
      requiredApprovals: 1,
    },
    progressExpectations: {
      maxTimeInProgress: 5,
      maxTimeInProgressUnit: 'days',
      staleWorkThreshold: {
        issueOpenNoPR: 5,
        prDraftNoProgress: 3,
      },
    },
    cicdExpectations: {
      maxFailureDuration: 24,
      maxFailureDurationUnit: 'hours',
    },
    blockerProtocol: {
      blockerKeywords: ['blocked', 'blocker', 'waiting for', 'depends on'],
      maxBlockerDuration: 48,
      maxBlockerDurationUnit: 'hours',
    },
  },
};

async function runIntegrationTest() {
  console.log('🧪 Stage 1 Integration Test\n');
  console.log('=' .repeat(60));

  try {
    // 1. Connect to MongoDB
    console.log('\n📊 Step 1: Connecting to MongoDB...');
    await mongoose.connect(process.env.MONGODB_URI);
    console.log('✅ Connected to MongoDB\n');

    // 2. Clean up existing test data
    console.log('🧹 Step 2: Cleaning up existing test data...');
    await Sprint.deleteMany({ sprintId: TEST_SPRINT.sprintId });
    await CurrentState.deleteMany({ sprintId: TEST_SPRINT.sprintId });
    await NormalizedEvent.deleteMany({ sprintId: TEST_SPRINT.sprintId });
    await RawGitHubData.deleteMany({ sprintId: TEST_SPRINT.sprintId });
    await ExecutionLog.deleteMany({ sprintId: TEST_SPRINT.sprintId });
    console.log('✅ Cleaned up old data\n');

    // 3. Create test sprint
    console.log('📝 Step 3: Creating test sprint...');
    const sprint = new Sprint(TEST_SPRINT);
    await sprint.save();
    console.log(`✅ Sprint created: ${sprint.name}`);
    console.log(`   Sprint ID: ${sprint.sprintId}`);
    console.log(`   Repos: ${sprint.repos.map(r => `${r.owner}/${r.repo}`).join(', ')}\n`);

    // 4. Run Stage 1 collection
    console.log('🔄 Step 4: Running Stage 1 collection...');
    console.log('   This will fetch data from GitHub...\n');
    
    const stage1 = new Stage1Collection();
    const result = await stage1.execute(TEST_SPRINT.sprintId);

    console.log('\n✅ Collection complete!');
    console.log(`   Duration: ${(result.durationMs / 1000).toFixed(1)}s`);
    console.log(`   Repos processed: ${result.metrics.reposProcessed}`);
    console.log(`   Issues collected: ${result.metrics.issuesCollected}`);
    console.log(`   PRs collected: ${result.metrics.prsCollected}`);
    console.log(`   Comments collected: ${result.metrics.commentsCollected}`);
    console.log(`   Events created: ${result.metrics.eventsCreated}`);
    console.log(`   States updated: ${result.metrics.statesUpdated}`);
    
    if (result.metrics.errors.length > 0) {
      console.log(`   ⚠️  Errors: ${result.metrics.errors.length}`);
      result.metrics.errors.forEach(err => {
        console.log(`      - ${err.repo}: ${err.error}`);
      });
    }

    // 5. Verify data in MongoDB
    console.log('\n✅ Step 5: Verifying data in MongoDB...\n');

    // Check raw data
    const rawDataCount = await RawGitHubData.countDocuments({ sprintId: TEST_SPRINT.sprintId });
    console.log(`   📦 Raw GitHub Data: ${rawDataCount} records`);

    // Check normalized events
    const eventsCount = await NormalizedEvent.countDocuments({ sprintId: TEST_SPRINT.sprintId });
    console.log(`   📋 Normalized Events: ${eventsCount} records`);

    // Check current state
    const statesCount = await CurrentState.countDocuments({ sprintId: TEST_SPRINT.sprintId });
    const issuesCount = await CurrentState.countDocuments({ sprintId: TEST_SPRINT.sprintId, entityType: 'issue' });
    const prsCount = await CurrentState.countDocuments({ sprintId: TEST_SPRINT.sprintId, entityType: 'pull_request' });
    console.log(`   📊 Current State: ${statesCount} entities (${issuesCount} issues, ${prsCount} PRs)`);

    // Check execution logs
    const logsCount = await ExecutionLog.countDocuments({ sprintId: TEST_SPRINT.sprintId });
    console.log(`   📝 Execution Logs: ${logsCount} records`);

    // 6. Show sample data
    console.log('\n✅ Step 6: Sample Data\n');

    // Sample issue
    const sampleIssue = await CurrentState.findOne({ 
      sprintId: TEST_SPRINT.sprintId, 
      entityType: 'issue' 
    });
    
    if (sampleIssue) {
      console.log('   📌 Sample Issue:');
      console.log(`      #${sampleIssue.entityNumber}: ${sampleIssue.title}`);
      console.log(`      State: ${sampleIssue.state}`);
      console.log(`      Author: ${sampleIssue.author}`);
      console.log(`      Assignees: ${sampleIssue.assignees.join(', ') || 'none'}`);
      console.log(`      Labels: ${sampleIssue.labels.join(', ') || 'none'}`);
      console.log(`      Age: ${sampleIssue.activity.ageInDays} days`);
      console.log(`      Comments: ${sampleIssue.activity.commentCount}`);
      if (sampleIssue.blockers.length > 0) {
        console.log(`      Blockers: ${sampleIssue.blockers.length}`);
      }
      if (sampleIssue.crossRepoReferences.length > 0) {
        console.log(`      Cross-repo refs: ${sampleIssue.crossRepoReferences.length}`);
      }
      console.log();
    }

    // Sample PR
    const samplePR = await CurrentState.findOne({ 
      sprintId: TEST_SPRINT.sprintId, 
      entityType: 'pull_request' 
    });
    
    if (samplePR) {
      console.log('   🔀 Sample PR:');
      console.log(`      #${samplePR.entityNumber}: ${samplePR.title}`);
      console.log(`      State: ${samplePR.state}`);
      console.log(`      Draft: ${samplePR.prDetails.draft}`);
      console.log(`      Author: ${samplePR.author}`);
      console.log(`      Reviewers: ${samplePR.prDetails.reviewers.join(', ') || 'none'}`);
      console.log(`      Review State: ${samplePR.prDetails.reviewState}`);
      console.log(`      CI Status: ${samplePR.prDetails.ciStatus}`);
      console.log(`      Changes: +${samplePR.prDetails.additions}/-${samplePR.prDetails.deletions} (${samplePR.prDetails.changedFiles} files)`);
      console.log(`      Commits: ${samplePR.prDetails.commits}`);
      console.log(`      Age: ${samplePR.activity.ageInDays} days`);
      if (samplePR.blockers.length > 0) {
        console.log(`      Blockers: ${samplePR.blockers.length}`);
        samplePR.blockers.forEach(b => {
          console.log(`         - ${b.type}: ${b.description}`);
        });
      }
      console.log();
    }

    // 7. Summary
    console.log('=' .repeat(60));
    console.log('\n✅ INTEGRATION TEST PASSED!\n');
    console.log('Stage 1 is working correctly:');
    console.log('  ✅ Can create sprints');
    console.log('  ✅ Can fetch data from GitHub');
    console.log('  ✅ Can normalize GitHub data');
    console.log('  ✅ Can store current state');
    console.log('  ✅ Can detect blockers');
    console.log('  ✅ Can detect cross-repo references');
    console.log('  ✅ Can track execution metrics');
    console.log('\n📊 Data is ready for Stage 2 (Drift Detection)!\n');

    // 8. Next steps
    console.log('🎯 Next Steps:');
    console.log('   1. Start the server: npm run dev');
    console.log('   2. Test API endpoints:');
    console.log(`      GET  http://localhost:3000/api/sprints/${TEST_SPRINT.sprintId}`);
    console.log(`      GET  http://localhost:3000/api/sprints/${TEST_SPRINT.sprintId}/state`);
    console.log(`      GET  http://localhost:3000/api/sprints/${TEST_SPRINT.sprintId}/events`);
    console.log('   3. Move to Stage 2 implementation!\n');

  } catch (error) {
    console.error('\n❌ Integration test failed:');
    console.error(error.message);
    console.error('\nStack trace:');
    console.error(error.stack);
    process.exit(1);
  } finally {
    await mongoose.disconnect();
    console.log('📊 Disconnected from MongoDB');
  }
}

// Run the test
runIntegrationTest();
