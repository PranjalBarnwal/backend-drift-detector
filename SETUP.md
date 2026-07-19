# Backend Setup Guide

Complete guide to set up the Drift Detector backend for development.

## Prerequisites

### 1. Install Node.js

Download and install Node.js 18+ from: https://nodejs.org/

Verify installation:
```bash
node --version  # Should be v18.0.0 or higher
npm --version
```

### 2. Install MongoDB

**Option A: Local MongoDB**
- Download from: https://www.mongodb.com/try/download/community
- Install and start MongoDB service
- Default connection: `mongodb://localhost:27017`

**Option B: MongoDB Atlas (Cloud)**
- Create free account: https://www.mongodb.com/cloud/atlas
- Create cluster and get connection string
- Use connection string in `.env`

Verify MongoDB is running:
```bash
# If local
mongosh

# Or using MongoDB Compass GUI
# Download from: https://www.mongodb.com/products/compass
```

### 3. Get GitHub Personal Access Token

1. Go to GitHub Settings → Developer settings → Personal access tokens
2. Generate new token (classic)
3. Select scopes:
   - `repo` (Full control of private repositories)
   - `read:org` (Read org and team membership)
4. Copy token (you'll need it for `.env`)

### 4. Get OpenAI API Key

1. Go to: https://platform.openai.com/api-keys
2. Create new API key
3. Copy key (you'll need it for `.env`)

---

## Installation Steps

### Step 1: Install Dependencies

```bash
cd backend
npm install
```

This will install all packages from `package.json`:
- Express (web framework)
- Mongoose (MongoDB ORM)
- Octokit (GitHub API client)
- OpenAI (LLM client)
- And more...

### Step 2: Configure Environment

```bash
# Copy template
cp .env.example .env

# Edit .env with your credentials
```

**Edit `.env` file:**

```env
# Server
NODE_ENV=development
PORT=3000

# MongoDB (choose one)
# Option A: Local
MONGODB_URI=mongodb://localhost:27017/drift_detector

# Option B: MongoDB Atlas
# MONGODB_URI=mongodb+srv://username:password@cluster.mongodb.net/drift_detector

# GitHub
GITHUB_TOKEN=ghp_your_token_here
GITHUB_ORG=your_github_username

# OpenAI
OPENAI_API_KEY=sk-your_openai_key_here
OPENAI_MODEL_CHEAP=gpt-4o-mini
OPENAI_MAX_RETRIES=3
OPENAI_RETRY_DELAY=1000

# Logging
LOG_LEVEL=info
```

### Step 3: Verify Setup

Test database connection:
```bash
node -e "require('./src/config/database')().then(() => console.log('DB Connected!')).catch(console.error)"
```

### Step 4: Start Development Server

```bash
# With auto-reload (recommended)
npm run dev

# Or standard start
npm start
```

You should see:
```
✅ MongoDB Connected: localhost
📁 Database: drift_detector
🚀 Drift Detector Backend running on port 3000
📊 Environment: development
🔗 Health check: http://localhost:3000/health
```

### Step 5: Test Health Check

Open browser or use curl:
```bash
curl http://localhost:3000/health
```

Expected response:
```json
{
  "status": "healthy",
  "timestamp": "2024-01-15T10:00:00.000Z",
  "environment": "development",
  "version": "1.0.0"
}
```

---

## Troubleshooting

### MongoDB Connection Failed

**Error:** `MongoServerError: Authentication failed`

**Solution:**
- Check MongoDB is running: `mongosh`
- Verify connection string in `.env`
- For Atlas: Check IP whitelist (allow your IP)

### GitHub API Rate Limit

**Error:** `API rate limit exceeded`

**Solution:**
- Verify `GITHUB_TOKEN` is set in `.env`
- Check token has correct scopes
- Authenticated requests have 5000 req/hour limit

### OpenAI API Error

**Error:** `Invalid API key`

**Solution:**
- Verify `OPENAI_API_KEY` in `.env`
- Check key is active on OpenAI dashboard
- Ensure account has credits

### Port Already in Use

**Error:** `EADDRINUSE: address already in use :::3000`

**Solution:**
```bash
# Find process using port 3000
# Windows
netstat -ano | findstr :3000
taskkill /PID <PID> /F

# Linux/Mac
lsof -i :3000
kill -9 <PID>

# Or use different port
# In .env: PORT=3001
```

---

## Next Steps

Once backend is running:

1. **Implement Stage 1** - Data collection
2. **Test with real GitHub data**
3. **Implement remaining stages** (2-5)
4. **Set up frontend** (React dashboard)

---

## Development Workflow

### Running Tests

```bash
npm test              # Run all tests
npm run test:watch    # Watch mode
```

### Code Quality

```bash
npm run lint          # Check code style
```

### Seeding Demo Data

```bash
npm run seed          # Populate test data
```

---

## Project Structure

```
backend/
├── src/
│   ├── server.js                 # Entry point ✅
│   ├── config/
│   │   └── database.js           # MongoDB connection ✅
│   ├── models/                   # MongoDB schemas (coming in Stage 1)
│   ├── services/                 # External APIs (coming in Stage 1)
│   ├── stages/                   # Pipeline stages (1-5)
│   ├── routes/
│   │   └── api.js                # API routes ✅
│   ├── middleware/
│   │   └── errorHandler.js       # Error handling ✅
│   └── utils/
│       └── logger.js             # Logging utility ✅
├── scripts/                      # Utility scripts
├── tests/                        # Test files
├── .env                          # Environment config (create from .env.example)
├── package.json                  # Dependencies ✅
└── README.md                     # Documentation ✅
```

---

## Support

If you encounter issues:
1. Check this troubleshooting guide
2. Verify all prerequisites are installed
3. Check `.env` configuration
4. Review console logs for error details

Happy coding! 🚀
