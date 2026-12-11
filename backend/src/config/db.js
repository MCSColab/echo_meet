const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');
const config = require('./env');

let memoryServer = null;

/**
 * Connect to MongoDB using MONGODB_URI, or use a local managed MongoDB
 * instance with persistent disk storage when USE_IN_MEMORY_DB=true.
 */
async function connectDB() {
  if (mongoose.connection.readyState === 1) {
    return mongoose.connection;
  }

  let uri = config.mongodbUri;

  if (config.useInMemoryDb) {
    const { MongoMemoryServer } = require('mongodb-memory-server');
    const isTest = process.env.NODE_ENV === 'test' || process.argv.some((a) => a.includes('.test.js'));

    if (isTest) {
      memoryServer = await MongoMemoryServer.create();
      console.log('[DB] Using ephemeral in-memory MongoDB for tests');
    } else {
      const dbPath = path.resolve(__dirname, '../../data/mongodb');
      fs.mkdirSync(dbPath, { recursive: true });
      memoryServer = await MongoMemoryServer.create({
        instance: {
          dbPath,
          storageEngine: 'wiredTiger',
        },
      });
      console.log(`[DB] Using persistent local MongoDB at ${dbPath}`);
    }
    uri = memoryServer.getUri();
  }

  await mongoose.connect(uri);
  console.log('[DB] Connected to MongoDB');
  return mongoose.connection;
}

async function disconnectDB() {
  await mongoose.disconnect();
  if (memoryServer) {
    await memoryServer.stop();
    memoryServer = null;
  }
}

module.exports = { connectDB, disconnectDB };
