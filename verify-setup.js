/**
 * Setup Verification Script
 * Run this to verify backend setup is correct
 */

require('dotenv').config();
const mongoose = require('mongoose');

async function verifySetup() {
  console.log('\n🔍 Verifying Drift Detector Backend Setup...\n');
  
  const results = {
    passed: 0,
    failed: 0,
    warnings: 0,
  };
  
  // Check 1: Node.js version
  console.log('1️⃣  Checking Node.js version...');
  const nodeVersion = process.version;
  const majorVersion = parseInt(nodeVersion.slice(1).split('.')[0]);
  if (majorVersion >= 18) {
    console.log(`   ✅ Node.js ${nodeVersion} (>= 18.0.0)\n`);
    results.passed++;
  } else {
    console.log(`   ❌ Node.js ${nodeVersion} - Need >= 18.0.0\n`);
    results.failed++;
  }
  
  // Check 2: Environment variables
  console.log('2️⃣  Checking environment variables...');
  const requiredEnvVars = [
    'MONGODB_URI',
    'GITHUB_TOKEN',
    'OPENAI_API_KEY',
  ];
  
  const missingVars = requiredEnvVars.filter(varName => !process.env[varName]);
  
  if (missingVars.length === 0) {
    console.log('   ✅ All required environment variables set\n');
    results.passed++;
  } else {
    console.log(`   ❌ Missing variables: ${missingVars.join(', ')}`);
    console.log('   → Copy .env.example to .env and configure\n');
    results.failed++;
  }
  
  // Check 3: MongoDB connection
  console.log('3️⃣  Testing MongoDB connection...');
  try {
    await mongoose.connect(process.env.MONGODB_URI, {
      serverSelectionTimeoutMS: 5000,
    });
    console.log(`   ✅ Connected to: ${mongoose.connection.host}`);
    console.log(`   📁 Database: ${mongoose.connection.name}\n`);
    results.passed++;
    await mongoose.connection.close();
  } catch (error) {
    console.log(`   ❌ MongoDB connection failed: ${error.message}`);
    console.log('   → Check MONGODB_URI in .env');
    console.log('   → Ensure MongoDB is running\n');
    results.failed++;
  }
  
  // Check 4: GitHub token format
  console.log('4️⃣  Validating GitHub token...');
  const githubToken = process.env.GITHUB_TOKEN;
  if (githubToken && (githubToken.startsWith('ghp_') || githubToken.startsWith('github_pat_'))) {
    console.log('   ✅ GitHub token format looks valid\n');
    results.passed++;
  } else if (githubToken) {
    console.log('   ⚠️  GitHub token format unusual (might be fine)\n');
    results.warnings++;
  } else {
    console.log('   ❌ GitHub token not set\n');
    results.failed++;
  }
  
  // Check 5: OpenAI key format
  console.log('5️⃣  Validating OpenAI API key...');
  const openaiKey = process.env.OPENAI_API_KEY;
  if (openaiKey && openaiKey.startsWith('sk-')) {
    console.log('   ✅ OpenAI API key format looks valid\n');
    results.passed++;
  } else if (openaiKey) {
    console.log('   ⚠️  OpenAI key format unusual (might be fine)\n');
    results.warnings++;
  } else {
    console.log('   ❌ OpenAI API key not set\n');
    results.failed++;
  }
  
  // Check 6: Dependencies installed
  console.log('6️⃣  Checking dependencies...');
  try {
    require('express');
    require('mongoose');
    require('@octokit/rest');
    require('openai');
    console.log('   ✅ All core dependencies installed\n');
    results.passed++;
  } catch (error) {
    console.log('   ❌ Some dependencies missing');
    console.log('   → Run: npm install\n');
    results.failed++;
  }
  
  // Summary
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
  console.log('📊 VERIFICATION SUMMARY\n');
  console.log(`   ✅ Passed: ${results.passed}`);
  console.log(`   ❌ Failed: ${results.failed}`);
  console.log(`   ⚠️  Warnings: ${results.warnings}\n`);
  
  if (results.failed === 0) {
    console.log('🎉 Setup verified! Ready to start development.\n');
    console.log('Next steps:');
    console.log('   1. npm run dev');
    console.log('   2. Open http://localhost:3000/health');
    console.log('   3. Start implementing Stage 1\n');
    return true;
  } else {
    console.log('⚠️  Setup incomplete. Fix the issues above.\n');
    console.log('Need help? Check SETUP.md for detailed instructions.\n');
    return false;
  }
}

// Run verification
verifySetup()
  .then(success => process.exit(success ? 0 : 1))
  .catch(error => {
    console.error('Verification script error:', error);
    process.exit(1);
  });
