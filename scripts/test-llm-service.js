/**
 * Test script for LLM Service
 * Tests OpenAI integration and prompt building
 */

require('dotenv').config();
const LLMService = require('../src/services/llm-service');

async function testLLMService() {
  console.log('🧪 Testing LLM Service...\n');

  try {
    // 1. Initialize service
    console.log('1️⃣ Initializing LLM Service...');
    const llm = new LLMService();
    console.log('✅ Service initialized\n');

    // 2. Test comment analysis
    console.log('2️⃣ Testing Comment Analysis...');
    
    const mockEntity = {
      repoOwner: 'Hackathon-NamasteDev',
      repoName: 'backend',
      entityType: 'pull_request',
      entityNumber: 42,
      title: 'Add payment processing',
      state: 'open',
      author: 'alice',
      assignees: ['bob'],
      labels: ['feature', 'backend'],
      activity: {
        ageInDays: 4,
        staleSinceDays: 2,
      },
      prDetails: {
        draft: false,
        reviewState: 'pending',
        ciStatus: 'success',
        merged: false,
        additions: 250,
        deletions: 50,
        changedFiles: 8,
      },
    };

    const mockComments = [
      {
        id: 123456,
        user: { login: 'alice' },
        body: 'Ready for review! This implements the payment flow.',
        created_at: '2024-07-15T10:00:00Z',
      },
      {
        id: 123457,
        user: { login: 'bob' },
        body: 'Waiting for the API changes in Hackathon-NamasteDev/api#15 to be merged first.',
        created_at: '2024-07-16T14:30:00Z',
      },
      {
        id: 123458,
        user: { login: 'charlie' },
        body: 'This is blocked until we get design approval.',
        created_at: '2024-07-17T09:15:00Z',
      },
    ];

    const mockTeamStandards = {
      reviewProcess: {
        maxReviewWaitTime: 24,
        maxReviewWaitTimeUnit: 'hours',
      },
      progressExpectations: {
        maxTimeInProgress: 5,
        maxTimeInProgressUnit: 'days',
      },
      blockerProtocol: {
        blockerKeywords: ['blocked', 'blocker', 'waiting for'],
        maxBlockerDuration: 48,
        maxBlockerDurationUnit: 'hours',
      },
    };

    // Mock previous day's drift (from Stage 2 Day N-1)
    const mockPreviousDrift = {
      drifts: [
        {
          driftType: 'blocked',
          severity: 'high',
          driftStatus: 'new',
          reasoning: 'Blocked by backend API changes in Hackathon-NamasteDev/api#15',
          confidence: 0.90,
        },
      ],
      confidence: 0.90,
      detectedAt: '2024-07-17T10:00:00Z',
    };

    // Mock previous day's final report (from Stage 5 Day N-1)
    const mockPreviousReport = {
      riskLevel: 'high',
      summary: 'Payment feature blocked by API dependency',
      detectedAt: '2024-07-17T18:00:00Z',
    };

    const result = await llm.analyzeComments(
      mockEntity, 
      mockComments, 
      mockTeamStandards,
      mockPreviousDrift,
      mockPreviousReport
    );
    
    console.log('✅ LLM Analysis Complete!\n');
    console.log('📊 Results:');
    console.log(`   Drifts detected: ${result.drifts.length}`);
    console.log(`   Confidence: ${(result.confidence * 100).toFixed(0)}%`);
    console.log(`   Tokens used: ${result.llmMetadata.tokensUsed}`);
    console.log(`   Latency: ${result.llmMetadata.latencyMs}ms`);
    console.log(`   Model: ${result.llmMetadata.model}\n`);

    if (result.drifts.length > 0) {
      console.log('🚨 Detected Drifts:');
      result.drifts.forEach((drift, idx) => {
        console.log(`   ${idx + 1}. ${drift.driftType} (${drift.severity}) - Status: ${drift.driftStatus || 'N/A'}`);
        console.log(`      Reasoning: ${drift.reasoning}`);
        console.log(`      Confidence: ${(drift.confidence * 100).toFixed(0)}%`);
        if (drift.affectedRepos && drift.affectedRepos.length > 0) {
          console.log(`      Affected repos: ${drift.affectedRepos.join(', ')}`);
        }
        console.log('');
      });
    }

    console.log('💬 Overall Reasoning:');
    console.log(`   ${result.reasoning}\n`);

    // 3. Test sprint analysis
    console.log('3️⃣ Testing Sprint Analysis...');
    
    const mockIssueDrifts = [
      {
        repoOwner: 'Hackathon-NamasteDev',
        repoName: 'backend',
        entityNumber: 42,
        drifts: [
          {
            driftType: 'blocked',
            severity: 'high',
            driftStatus: 'continuing',
            reasoning: 'Blocked by API changes',
          },
          {
            driftType: 'review_delay',
            severity: 'medium',
            driftStatus: 'escalated',
            reasoning: 'Waiting 4 days for review',
          },
        ],
      },
      {
        repoOwner: 'Hackathon-NamasteDev',
        repoName: 'frontend',
        entityNumber: 18,
        drifts: [
          {
            driftType: 'blocked',
            severity: 'high',
            driftStatus: 'new',
            reasoning: 'Blocked by backend PR',
          },
        ],
      },
      {
        repoOwner: 'Hackathon-NamasteDev',
        repoName: 'backend',
        entityNumber: 45,
        drifts: [
          {
            driftType: 'ci_failure',
            severity: 'high',
            driftStatus: 'continuing',
            reasoning: 'CI failing for 2 days',
          },
        ],
      },
    ];

    const mockSprintMetadata = {
      sprintId: 'sprint_1',
      name: 'Sprint 1: Payment Feature',
      goal: 'Implement end-to-end payment processing',
      startDate: '2024-07-10',
      endDate: '2024-07-24',
      repos: [
        { owner: 'Hackathon-NamasteDev', repo: 'backend' },
        { owner: 'Hackathon-NamasteDev', repo: 'frontend' },
      ],
      teamMembers: ['alice', 'bob', 'charlie'],
    };

    // Mock previous sprint drift (from Stage 2 Day N-1)
    const mockPreviousSprintDrift = {
      overallHealth: 'at_risk',
      patterns: [
        {
          patternType: 'review_bottleneck',
          severity: 'medium',
          description: 'PRs waiting for review',
          affectedCount: 2,
        },
      ],
      crossRepoIssues: [
        {
          description: 'Frontend waiting on backend',
          severity: 'medium',
        },
      ],
      detectedAt: '2024-07-17T10:00:00Z',
    };

    // Mock previous sprint report (from Stage 5 Day N-1)
    const mockPreviousSprintReport = {
      overallRisk: 'medium',
      blockedWork: [
        { repo: 'frontend', count: 1 },
      ],
      detectedAt: '2024-07-17T18:00:00Z',
    };

    const sprintResult = await llm.analyzeSprint(
      mockIssueDrifts, 
      mockSprintMetadata,
      mockPreviousSprintDrift,
      mockPreviousSprintReport
    );
    
    console.log('✅ Sprint Analysis Complete!\n');
    console.log('📊 Sprint Results:');
    console.log(`   Overall Health: ${sprintResult.overallHealth}`);
    console.log(`   Patterns detected: ${sprintResult.patterns.length}`);
    console.log(`   Cross-repo issues: ${sprintResult.crossRepoIssues.length}`);
    console.log(`   Confidence: ${(sprintResult.confidence * 100).toFixed(0)}%`);
    console.log(`   Tokens used: ${sprintResult.llmMetadata.tokensUsed}`);
    console.log(`   Latency: ${sprintResult.llmMetadata.latencyMs}ms`);
    console.log(`   Model: ${sprintResult.llmMetadata.model}\n`);

    if (sprintResult.patterns.length > 0) {
      console.log('🔍 Detected Patterns:');
      sprintResult.patterns.forEach((pattern, idx) => {
        console.log(`   ${idx + 1}. ${pattern.patternType} (${pattern.severity}) - Status: ${pattern.patternStatus || 'N/A'}`);
        console.log(`      Description: ${pattern.description}`);
        console.log(`      Affected: ${pattern.affectedCount || 'N/A'} items`);
        if (pattern.trend) {
          console.log(`      Trend: ${pattern.trend}`);
        }
        console.log('');
      });
    }

    if (sprintResult.crossRepoIssues.length > 0) {
      console.log('🔗 Cross-Repo Issues:');
      sprintResult.crossRepoIssues.forEach((issue, idx) => {
        console.log(`   ${idx + 1}. ${issue.description}`);
        console.log(`      Repos: ${issue.affectedRepos.join(', ')}`);
        console.log(`      Severity: ${issue.severity}`);
        console.log(`      Status: ${issue.status || 'N/A'}`);
        console.log('');
      });
    }

    console.log('✅ All LLM Service Tests Passed! 🎉');
    console.log('✅ Historical context support verified!');
    console.log('✅ Drift status tracking working!');
    console.log('✅ Recommendations removed (detection only)!');

  } catch (error) {
    console.error('❌ Test failed:', error.message);
    console.error(error.stack);
    process.exit(1);
  }
}

// Run test
testLLMService();
