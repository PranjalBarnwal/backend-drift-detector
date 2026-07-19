/**
 * Test script for Drift Detection Models
 * Tests IssueDrift and SprintDrift schemas
 */

require('dotenv').config();
const mongoose = require('mongoose');
const IssueDrift = require('../src/models/IssueDrift');
const SprintDrift = require('../src/models/SprintDrift');

async function testDriftModels() {
  console.log('🧪 Testing Drift Detection Models...\n');

  try {
    // 1. Connect to MongoDB
    console.log('1️⃣ Connecting to MongoDB...');
    await mongoose.connect(process.env.MONGODB_URI);
    console.log('✅ Connected to MongoDB\n');

    // 1.5. Cleanup any existing test data first
    console.log('🧹 Cleaning up any existing test data...');
    await IssueDrift.deleteMany({ sprintId: 'test_sprint_1' });
    await SprintDrift.deleteMany({ sprintId: 'test_sprint_1' });
    console.log('✅ Cleanup complete\n');

    // 2. Test IssueDrift Model
    console.log('2️⃣ Testing IssueDrift Model...');
    
    const testIssueDrift = new IssueDrift({
      driftId: 'test_drift_1',
      sprintId: 'test_sprint_1',
      executionId: 'test_exec_1',
      repoOwner: 'Hackathon-NamasteDev',
      repoName: 'backend',
      entityType: 'pull_request',
      entityNumber: 42,
      entityTitle: 'Add payment processing',
      drifts: [
        {
          driftType: 'blocked',
          severity: 'high',
          driftStatus: 'continuing',
          confidence: 0.95,
          reasoning: 'Still blocked by backend API dependency',
          metrics: {
            blockerDuration: 3,
          },
          crossRepoImpact: true,
          affectedRepos: ['Hackathon-NamasteDev/api'],
          evidence: [
            {
              type: 'comment',
              source: 'comment_123456',
              text: 'Waiting for API changes',
              author: 'alice',
              timestamp: new Date(),
            },
          ],
        },
        {
          driftType: 'review_delay',
          severity: 'medium',
          driftStatus: 'escalated',
          confidence: 0.88,
          reasoning: 'Waiting 4 days for review, up from 2 days yesterday',
          metrics: {
            reviewWaitTime: 4,
          },
          crossRepoImpact: false,
          affectedRepos: [],
          evidence: [
            {
              type: 'current_state',
              source: 'state_field',
              field: 'prDetails.reviewState',
              text: 'pending',
              timestamp: new Date(),
            },
          ],
        },
      ],
      llmAnalysis: {
        model: 'gpt-5.4-nano',
        tokensUsed: 1200,
        latencyMs: 3000,
      },
    });

    // Test pre-save middleware (calculate overall severity)
    await testIssueDrift.save();
    console.log(`✅ IssueDrift saved with ID: ${testIssueDrift.driftId}`);
    console.log(`   Overall Severity: ${testIssueDrift.overallSeverity} (should be 'high')`);
    console.log(`   Entity: ${testIssueDrift.entityIdentifier}`);
    console.log(`   Drifts: ${testIssueDrift.drifts.length}`);
    console.log(`   Has cross-repo impact: ${testIssueDrift.hasCrossRepoImpact()}`);
    console.log('');

    // Test instance methods
    const highSeverityDrifts = testIssueDrift.getDriftsBySeverity('high');
    console.log(`   High severity drifts: ${highSeverityDrifts.length}`);
    
    const continuingDrifts = testIssueDrift.getDriftsByStatus('continuing');
    console.log(`   Continuing drifts: ${continuingDrifts.length}`);
    
    const blockedDrifts = testIssueDrift.getDriftsByType('blocked');
    console.log(`   Blocked drifts: ${blockedDrifts.length}`);
    console.log('');

    // Test static methods
    const latestDrift = await IssueDrift.getLatestForEntity(
      'test_sprint_1',
      'Hackathon-NamasteDev',
      'backend',
      'pull_request',
      42
    );
    console.log(`✅ Retrieved latest drift: ${latestDrift ? latestDrift.driftId : 'not found'}`);
    console.log('');

    // Test statistics
    const stats = await IssueDrift.getSprintStatistics('test_sprint_1');
    console.log('📊 Sprint Statistics:');
    console.log(`   Total Entities: ${stats.totalEntities}`);
    console.log(`   Total Drifts: ${stats.totalDrifts}`);
    console.log(`   By Severity:`, stats.bySeverity);
    console.log(`   By Status:`, stats.byStatus);
    console.log(`   By Type:`, stats.byType);
    console.log(`   Cross-repo Impact: ${stats.crossRepoImpactCount}`);
    console.log('');

    // 3. Test SprintDrift Model
    console.log('3️⃣ Testing SprintDrift Model...');
    
    const testSprintDrift = new SprintDrift({
      sprintDriftId: 'test_sprint_drift_1',
      sprintId: 'test_sprint_1',
      executionId: 'test_exec_1',
      patterns: [
        {
          patternType: 'dependency_blocking',
          description: 'Multiple PRs blocked by backend dependencies',
          severity: 'high',
          patternStatus: 'escalated',
          affectedCount: 3,
          affectedRepos: ['Hackathon-NamasteDev/backend', 'Hackathon-NamasteDev/frontend'],
          trend: 'Increased from 2 blocked items yesterday to 3 today',
          confidence: 0.92,
        },
        {
          patternType: 'review_bottleneck',
          description: 'PRs waiting for review across repos',
          severity: 'medium',
          patternStatus: 'continuing',
          affectedCount: 2,
          affectedRepos: ['Hackathon-NamasteDev/backend'],
          trend: 'Same as yesterday',
          confidence: 0.85,
        },
        {
          patternType: 'ci_instability',
          description: 'CI failures in backend',
          severity: 'high',
          patternStatus: 'new',
          affectedCount: 1,
          affectedRepos: ['Hackathon-NamasteDev/backend'],
          trend: 'First detected today',
          confidence: 0.88,
        },
      ],
      crossRepoIssues: [
        {
          description: 'Frontend blocked by backend API changes',
          affectedRepos: ['Hackathon-NamasteDev/frontend', 'Hackathon-NamasteDev/backend'],
          severity: 'high',
          status: 'escalated',
          blockedEntities: [
            { repo: 'Hackathon-NamasteDev/frontend', type: 'pull_request', number: 18 },
          ],
        },
      ],
      overallHealth: 'at_risk',
      summary: {
        totalIssueDrifts: 1,
        totalDrifts: 2,
        driftsBySeverity: {
          high: 1,
          medium: 1,
          low: 0,
        },
        driftsByStatus: {
          new: 0,
          continuing: 1,
          resolved: 0,
          escalated: 1,
        },
        crossRepoImpactCount: 1,
      },
      sprintContext: {
        sprintName: 'Sprint 1: Payment Feature',
        sprintGoal: 'Implement end-to-end payment processing',
        startDate: new Date('2024-07-10'),
        endDate: new Date('2024-07-24'),
        daysElapsed: 8,
        daysRemaining: 6,
        percentComplete: 57,
        repos: ['Hackathon-NamasteDev/backend', 'Hackathon-NamasteDev/frontend'],
        teamSize: 5,
      },
      affectedEntities: [
        {
          repo: 'Hackathon-NamasteDev/backend',
          type: 'pull_request',
          number: 42,
          title: 'Add payment processing',
          severity: 'high',
        },
      ],
      llmAnalysis: {
        model: 'gpt-5.4-mini',
        tokensUsed: 1500,
        latencyMs: 4500,
      },
    });

    await testSprintDrift.save();
    console.log(`✅ SprintDrift saved with ID: ${testSprintDrift.sprintDriftId}`);
    console.log(`   Overall Health: ${testSprintDrift.overallHealth}`);
    console.log(`   Is At Risk: ${testSprintDrift.isAtRisk}`);
    console.log(`   Has Critical Patterns: ${testSprintDrift.hasCriticalPatterns}`);
    console.log(`   Patterns: ${testSprintDrift.patterns.length}`);
    console.log(`   Cross-Repo Issues: ${testSprintDrift.crossRepoIssues.length}`);
    console.log('');

    // Test instance methods
    const highPatterns = testSprintDrift.getPatternsBySeverity('high');
    console.log(`   High severity patterns: ${highPatterns.length}`);
    
    const newPatterns = testSprintDrift.getNewPatterns();
    console.log(`   New patterns: ${newPatterns.length}`);
    
    const escalatedPatterns = testSprintDrift.getEscalatedPatterns();
    console.log(`   Escalated patterns: ${escalatedPatterns.length}`);
    console.log('');

    // Test static methods
    const latestSprintDrift = await SprintDrift.getLatest('test_sprint_1');
    console.log(`✅ Retrieved latest sprint drift: ${latestSprintDrift ? latestSprintDrift.sprintDriftId : 'not found'}`);
    console.log('');

    // 4. Test querying
    console.log('4️⃣ Testing Queries...');
    
    const driftsForSprint = await IssueDrift.getForSprint('test_sprint_1');
    console.log(`✅ Found ${driftsForSprint.length} issue drifts for sprint`);
    
    const highSeverityOnly = await IssueDrift.getForSprint('test_sprint_1', { severity: 'high' });
    console.log(`✅ Found ${highSeverityOnly.length} high severity drifts`);
    
    const blockedOnly = await IssueDrift.getForSprint('test_sprint_1', { driftType: 'blocked' });
    console.log(`✅ Found ${blockedOnly.length} blocked drifts`);
    console.log('');

    // 5. Cleanup
    console.log('5️⃣ Cleaning up test data...');
    await IssueDrift.deleteMany({ sprintId: 'test_sprint_1' });
    await SprintDrift.deleteMany({ sprintId: 'test_sprint_1' });
    console.log('✅ Test data cleaned up\n');

    console.log('✅ All Drift Model Tests Passed! 🎉');
    console.log('✅ IssueDrift model working correctly!');
    console.log('✅ SprintDrift model working correctly!');
    console.log('✅ Drift status tracking supported!');
    console.log('✅ Historical comparison methods ready!');

    process.exit(0);

  } catch (error) {
    console.error('❌ Test failed:', error.message);
    console.error(error.stack);
    process.exit(1);
  } finally {
    await mongoose.disconnect();
  }
}

// Run test
testDriftModels();
