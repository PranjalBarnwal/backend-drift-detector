# Drift Detector - Backend API

Backend service for the AI Sprint Drift Detection System. Automatically analyzes GitHub data across multiple repositories to detect sprint drifts, assess risks, and generate actionable recommendations.

## Tech Stack

- **Runtime:** Node.js 18+
- **Framework:** Express.js
- **Database:** MongoDB
- **APIs:** GitHub REST/GraphQL, OpenAI
- **Scheduler:** node-cron

## Quick Start

### 1. Prerequisites

- Node.js 18+ installed
- MongoDB running locally or MongoDB Atlas connection
- GitHub Personal Access Token with repo access
- OpenAI API key

### 2. Installation

```bash
# Install dependencies
npm install

# Copy environment template
cp .env.example .env

# Edit .env with your credentials
```

### 3. Configuration

Edit `.env` file:

```env
MONGODB_URI=mongodb://localhost:27017/drift_detector
GITHUB_TOKEN=your_github_token
OPENAI_API_KEY=your_openai_key
```

### 4. Run Development Server

```bash
# Start with auto-reload
npm run dev

# Or standard start
npm start
```

Server will start on `http://localhost:3000`

## Project Structure

```
backend/
├── src/
│   ├── server.js              # Entry point
│   ├── config/
│   │   ├── database.js        # MongoDB connection
│   │   └── scheduler.js       # Cron job configuration
│   ├── models/                # MongoDB schemas
│   │   ├── Sprint.js
│   │   ├── IssueDrift.js
│   │   ├── IssueRisk.js
│   │   ├── Recommendation.js
│   │   └── Report.js
│   ├── services/              # External service clients
│   │   ├── github-client.js
│   │   └── llm-service.js
│   ├── stages/                # Pipeline stages
│   │   ├── stage1-collection.js
│   │   ├── stage2-drift-detection.js
│   │   ├── stage3-risk-assessment.js
│   │   ├── stage4-recommendations.js
│   │   └── stage5-report-generation.js
│   ├── routes/                # API routes
│   │   └── api.js
│   ├── middleware/            # Express middleware
│   │   ├── errorHandler.js
│   │   └── requestLogger.js
│   └── utils/                 # Utility functions
│       └── logger.js
├── scripts/                   # Utility scripts
│   └── seed-demo-data.js
├── tests/                     # Test files
├── package.json
└── README.md
```

## API Endpoints

### Sprints

- `POST /api/sprints` - Create new sprint
- `GET /api/sprints` - List all sprints
- `GET /api/sprints/:id` - Get sprint details
- `PUT /api/sprints/:id` - Update sprint configuration

### Pipeline Execution

- `POST /api/sprints/:id/execute` - Run full pipeline (Stages 1-5)
- `POST /api/sprints/:id/collect` - Stage 1: Data collection
- `POST /api/sprints/:id/detect-drifts` - Stage 2: Drift detection
- `POST /api/sprints/:id/assess-risks` - Stage 3: Risk assessment
- `POST /api/sprints/:id/generate-recommendations` - Stage 4: Recommendations
- `POST /api/sprints/:id/generate-report` - Stage 5: Report generation

### Results

- `GET /api/sprints/:id/drifts` - Get detected drifts
- `GET /api/sprints/:id/risks` - Get assessed risks
- `GET /api/sprints/:id/recommendations` - Get recommendations
- `GET /api/sprints/:id/report` - Get latest report

## Development

### Run Tests

```bash
npm test
```

### Seed Demo Data

```bash
npm run seed
```

### Linting

```bash
npm run lint
```

## Stage-by-Stage Implementation

We implement each stage phase by phase:

1. **Stage 1:** Multi-repo data collection (GitHub API integration)
2. **Stage 2:** Drift detection (LLM-powered analysis)
3. **Stage 3:** Risk assessment (Priority assignment)
4. **Stage 4:** Recommendation generation (Actionable guidance)
5. **Stage 5:** Report generation (Executive summary)

## Environment Variables

See `.env.example` for all configuration options.

## Contributing

This is a hackathon project. Focus on:
- Getting stages working end-to-end
- Clear error messages
- Comprehensive logging
- Traceability from evidence to recommendations

## License

MIT
