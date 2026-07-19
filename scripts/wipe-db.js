/**
 * Wipe the Drift Detector database — a clean slate for end-to-end testing.
 *
 * SAFE BY DESIGN:
 *   - Connects using the app's own MONGODB_URI (whatever .env points at).
 *   - Prints the database name + a per-collection document count FIRST.
 *   - Does NOTHING unless you pass --yes (a dry run otherwise).
 *   - Drops every collection's DOCUMENTS (deleteMany), leaving indexes intact,
 *     so the app keeps working without a re-sync.
 *
 *   Dry run (just show what's there):  node scripts/wipe-db.js
 *   Actually wipe:                     node scripts/wipe-db.js --yes
 */

require('dotenv').config();
const mongoose = require('mongoose');

async function main() {
  const confirmed = process.argv.includes('--yes');
  const uri = process.env.MONGODB_URI;

  if (!uri) {
    console.error('❌ MONGODB_URI is not set in .env');
    process.exit(1);
  }

  await mongoose.connect(uri);
  const db = mongoose.connection.db;
  const dbName = mongoose.connection.name;

  console.log(`\n📁 Database: ${dbName}`);
  console.log(`🌐 Host:     ${mongoose.connection.host}\n`);

  const collections = await db.listCollections().toArray();

  if (collections.length === 0) {
    console.log('   (database is already empty — no collections)\n');
    await mongoose.disconnect();
    return;
  }

  // Show what's there before touching anything.
  let grandTotal = 0;
  console.log('   Collection                     Documents');
  console.log('   ─────────────────────────────  ─────────');
  for (const c of collections) {
    const count = await db.collection(c.name).countDocuments();
    grandTotal += count;
    console.log(`   ${c.name.padEnd(30)} ${String(count).padStart(9)}`);
  }
  console.log('   ─────────────────────────────  ─────────');
  console.log(`   ${'TOTAL'.padEnd(30)} ${String(grandTotal).padStart(9)}\n`);

  if (!confirmed) {
    console.log('🟡 DRY RUN — nothing was deleted.');
    console.log('   Re-run with --yes to wipe every document above.\n');
    await mongoose.disconnect();
    return;
  }

  console.log('🗑️  Wiping all documents...\n');
  for (const c of collections) {
    const res = await db.collection(c.name).deleteMany({});
    console.log(`   ${c.name.padEnd(30)} removed ${res.deletedCount}`);
  }

  console.log('\n✅ Database wiped clean. Indexes preserved.\n');
  await mongoose.disconnect();
}

main().catch(async (err) => {
  console.error('❌ Failed:', err.message);
  try { await mongoose.disconnect(); } catch (_) {}
  process.exit(1);
});
