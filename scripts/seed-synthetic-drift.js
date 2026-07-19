/**
 * Seed a synthetic "problem" entity to exercise the LLM drift path.
 *
 * Inserts ONE fake issue (aged + blocked) plus a "blocked" comment into
 * MongoDB, all tagged with executionId 'seed_synthetic' for easy cleanup.
 *
 * This does NOT touch GitHub — data goes straight into Mongo.
 *
 *   Seed:    node scripts/seed-synthetic-drift.js
 *   Cleanup: node scripts/seed-synthetic-drift.js --clean
 */

require('dotenv').config();
const mongoose = require('mongoose');
const CurrentState = require('../src/models/CurrentState');
const NormalizedEvent = require('../src/models/NormalizedEvent');
const IssueDrift = require('../src/models/IssueDrift');

const SPRINT_ID = process.env.TEST_SPRINT_ID || 'test_sprint_1';
const SEED_TAG = 'seed_synthetic';
const REPO_OWNER = 'Hackathon-NamasteDev';
const REPO_NAME = 'demo-repository';
const ENTITY_NUMBER = 999; // high number to avoid colliding with real issues

async function clean() {
  const s = await CurrentState.deleteMany({ sprintId: SPRINT_ID, executionId: SEED_TAG });
  const e = await NormalizedEvent.deleteMany({ sprintId: SPRINT_ID, executionId: SEED_TAG });
  const d = await IssueDrift.deleteMany({ sprintId: SPRINT_ID, entityNumber: ENTITY_NUMBER });
  console.log(`🧹 Cleanup: removed ${s.deletedCount} state, ${e.deletedCount} events, ${d.deletedCount} drift records`);
}

async function seed() {
  // Clear any prior seed first (idempotent)
  await clean();

  const now = new Date();
  const sixDaysAgo = new Date(now.getTime() - 6 * 24 * 60 * 60 * 1000);

  // 1. Synthetic issue: 6 days old, assigned, but stale + blocked
  await CurrentState.create({
    sprintId: SPRINT_ID,
    executionId: SEED_TAG,
    stateId: `${SEED_TAG}_${REPO_OWNER}_${REPO_NAME}_issue_${ENTITY_NUMBER}`,
    repoOwner: REPO_OWNER,
    repoName: REPO_NAME,
    entityType: 'issue',
    entityNumber: ENTITY_NUMBER,
    title: '[SEED] Integrate payments checkout flow',
    state: 'open',
    author: 'alice',
    assignees: ['alice'],
    labels: ['feature', 'payments'],
    createdAt: sixDaysAgo,
    updatedAt: sixDaysAgo,
    activity: {
      commentCount: 1,
      lastCommentAt: sixDaysAgo,
      lastActivityAt: sixDaysAgo,
      ageInDays: 6,
      staleSinceDays: 6, // exceeds 5-day issue stale threshold -> deterministic stale_work
    },
    crossRepoReferences: [],
    blockers: [],
    snapshotAt: now,
  });

  // 2. A "blocked" comment so the LLM has textual evidence to reason over
  await NormalizedEvent.create({
    sprintId: SPRINT_ID,
    executionId: SEED_TAG,
    eventId: `${SEED_TAG}_comment_${ENTITY_NUMBER}_1`,
    eventType: 'comment_created',
    repoOwner: REPO_OWNER,
    repoName: REPO_NAME,
    entityType: 'issue',
    entityNumber: ENTITY_NUMBER,
    timestamp: sixDaysAgo,
    actor: 'alice',
    eventData: {
      body: 'This is blocked by the payments API team. Waiting for their /charge endpoint before I can finish. No update for days.',
    },
    crossRepoReferences: [],
  });

  console.log('🌱 Seeded synthetic entity:');
  console.log(`   ${REPO_OWNER}/${REPO_NAME}#${ENTITY_NUMBER} "[SEED] Integrate payments checkout flow"`);
  console.log('   - issue, open, age 6d, staleSinceDays 6 (expect deterministic stale_work)');
  console.log('   - 1 comment mentioning "blocked" (expect LLM blocked drift + evidence)');
}

async function run() {
  const isClean = process.argv.includes('--clean');
  try {
    await mongoose.connect(process.env.MONGODB_URI);
    if (isClean) {
      await clean();
    } else {
      await seed();
    }
  } catch (err) {
    console.error('❌ Failed:', err.message);
    process.exitCode = 1;
  } finally {
    await mongoose.disconnect();
  }
}

run();
