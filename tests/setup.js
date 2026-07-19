/**
 * Jest test setup
 * Runs before all tests
 */

// Set test environment
process.env.NODE_ENV = 'test';
process.env.LOG_LEVEL = 'error'; // Suppress logs during tests

// Mock environment variables if not set
if (!process.env.MONGODB_URI) {
  process.env.MONGODB_URI = 'mongodb://localhost:27017/drift_detector_test';
}

if (!process.env.GITHUB_TOKEN) {
  process.env.GITHUB_TOKEN = 'test_token';
}

if (!process.env.OPENAI_API_KEY) {
  process.env.OPENAI_API_KEY = 'test_openai_key';
}

// Global test timeout
jest.setTimeout(30000);
