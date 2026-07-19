/**
 * Simple MongoDB connection test
 * Run: node scripts/test-mongodb-connection.js
 */

require('dotenv').config();
const mongoose = require('mongoose');

async function testConnection() {
  console.log('Testing MongoDB connection...\n');
  
  const uri = process.env.MONGODB_URI;
  
  console.log('Connection URI (hidden password):');
  console.log(uri.replace(/:[^:@]+@/, ':****@'));
  console.log();
  
  try {
    console.log('Connecting...');
    await mongoose.connect(uri, {
      serverSelectionTimeoutMS: 5000,
    });
    
    console.log('✅ Successfully connected to MongoDB!');
    console.log(`   Host: ${mongoose.connection.host}`);
    console.log(`   Database: ${mongoose.connection.name}`);
    console.log(`   Ready state: ${mongoose.connection.readyState}`);
    
    await mongoose.disconnect();
    console.log('\n✅ Test passed! MongoDB connection works.');
    
  } catch (error) {
    console.error('\n❌ Connection failed:');
    console.error(`   Error: ${error.message}`);
    console.error('\n🔧 Troubleshooting steps:');
    console.error('   1. Check MongoDB Atlas → Network Access');
    console.error('      Add 0.0.0.0/0 to allow all IPs (for testing)');
    console.error('   2. Verify cluster name in connection string');
    console.error('   3. Check database user credentials');
    console.error('   4. Make sure cluster is not paused');
    console.error('\n   Connection string format:');
    console.error('   mongodb+srv://username:password@cluster.mongodb.net/database?options');
    
    process.exit(1);
  }
}

testConnection();
