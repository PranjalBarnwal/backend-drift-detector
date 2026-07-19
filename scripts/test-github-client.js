/**
 * Test script for GitHub Client
 * Run: node scripts/test-github-client.js
 */

require('dotenv').config();
const GitHubClient = require('../src/services/github-client');

async function testGitHubClient() {
  console.log('🧪 Testing GitHub Client...\n');

  try {
    // Initialize client
    const client = new GitHubClient(process.env.GITHUB_TOKEN);
    console.log('✅ GitHub client initialized\n');

    // Test 1: Check rate limit
    console.log('📊 Checking rate limit...');
    const rateLimit = await client.getRateLimit();
    if (rateLimit) {
      console.log(`   Limit: ${rateLimit.limit}/hour`);
      console.log(`   Remaining: ${rateLimit.remaining}`);
      console.log(`   Resets at: ${rateLimit.reset.toLocaleString()}\n`);
    }

    // Test 2: Fetch milestone from your demoRepo
    // Update 'owner' below with your actual org name
    const owner = process.env.GITHUB_ORG || 'YOUR_ORG_NAME_HERE';  // e.g., 'HackathonNamasteDev'
    const repo = 'demo-repository';
    const milestoneName = 'Sprint 1';  // Case-insensitive

    console.log(`🔍 Fetching milestone "${milestoneName}" from ${owner}/${repo}...`);
    const milestone = await client.fetchMilestone(owner, repo, milestoneName);
    
    if (milestone) {
      console.log('✅ Milestone found!');
      console.log(`   Title: ${milestone.title}`);
      console.log(`   Number: ${milestone.number}`);
      console.log(`   State: ${milestone.state}`);
      console.log(`   Open issues: ${milestone.open_issues}`);
      console.log(`   Closed issues: ${milestone.closed_issues}\n`);

      // Test 3: Fetch issues
      console.log('📝 Fetching issues in milestone...');
      const issues = await client.fetchIssues(owner, repo, milestone.number);
      console.log("------ISSUES----")
      console.log(issues)
      console.log(`✅ Fetched ${issues.length} issues`);
      
      if (issues.length > 0) {
        console.log('\n   Sample issues:');
        issues.slice(0, 3).forEach(issue => {
          console.log(`   - #${issue.number}: ${issue.title}`);
          console.log(`     Labels: ${issue.labels.map(l => l.name).join(', ') || 'none'}`);
        });
        console.log();
      }

      // Test 4: Fetch PRs
      console.log('🔀 Fetching pull requests in milestone...');
      const prs = await client.fetchPullRequests(owner, repo, milestone.number);
      console.log("------PRS----")
      console.log(prs)
      console.log(`✅ Fetched ${prs.length} PRs\n`);

      // Test 5: Fetch comments (if there are issues)
      if (issues.length > 0) {
        console.log(`💬 Fetching comments for issue #${issues[0].number}...`);
        const comments = await client.fetchComments(owner, repo, issues[0].number);
        console.log(`✅ Fetched ${comments.length} comments\n`);
      }
    } else {
      console.log('⚠️  Milestone not found!');
      console.log('\n📝 Create milestone in GitHub:');
      console.log(`   1. Go to: https://github.com/${owner}/${repo}/milestones`);
      console.log('   2. Create milestone named "Sprint 1"');
      console.log('   3. Create 2-3 test issues and assign to milestone\n');
    }
    

    console.log('✅ GitHub Client test complete!');

  } catch (error) {
    console.error('❌ Test failed:', error.message);
    if (error.status === 401) {
      console.error('\n🔑 Authentication failed. Check your GITHUB_TOKEN in .env');
    } else if (error.status === 404) {
      console.error('\n🔍 Repository or milestone not found. Check owner/repo/milestone names.');
    }
    process.exit(1);
  }
}

// Run test
testGitHubClient();
