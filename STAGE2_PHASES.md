# Stage 2: Drift Detection - Phase-by-Phase Execution Plan

## Overview
Detect meaningful deviations from expected execution using hybrid approach (deterministic + LLM).

**Total Estimated Time:** 3 hours  
**Goal:** Identify drift patterns at issue/PR level, aggregate to sprint level

---

## Phase 2.1: LLM Service Setup (30 min)

### File to Create
`src/services/llm-service.js`

### Tasks
- [ ] Initialize OpenAI client with authentication
- [ ] Implement `analyzeComments(entity, comments, teamStandards)` for drift detection
- [ ] Implement `analyzeSprint(issueDrifts, sprintMetadata)` for aggregation
- [ ] Add retry logic (3 attempts, exponential backoff)
- [ ] Add error handling and logging
- [ ] Track token usage and costs

### Done Criteria
✅ Can connect to OpenAI API  
✅ Can make LLM calls with retry  
✅ Can parse JSON responses  
✅ Handles rate limits gracefully  
✅ Logs token usage  
✅ Errors are logged with context  

### Quick Test
```javascript
const LLMService = require('./src/services/llm-service');
const llm = new LLMService();

const mockComments = [
  { author: 'alice', body: 'Working on this', created_at: '2024-07-10' },
  { author: 'bob', body: 'Blocked by backend', created_at: '2024-07-12' }
];

const result = await llm.analyzeComments(mockEntity, mockComments, mockStandards);
console.log('Drifts detected:', result.drifts);
```

---

## Phase 2.2: Drift Detection Models (20 min)

### Files to Create
- `src/models/IssueDrift.js`
- `src/models/SprintDrift.js`

### Tasks
- [ ] Create `IssueDrift` schema with:
  - Entity reference (repo, type, number)
  - Array of drifts detected
  - Overall severity
  - Evidence/reasoning
  - LLM metadata
- [ ] Create `SprintDrift` schema with:
  - Sprint reference
  - Aggregated patterns
  - Cross-repo coordination issues
  - Overall sprint health
  - LLM metadata
- [ ] Add indexes for efficient queries

### Done Criteria
✅ Models defined with all required fields  
✅ Indexes created for common queries  
✅ Can create and save drift records  
✅ Can query drifts by sprint/repo/severity  

### Quick Test
```javascript
const IssueDrift = require('./src/models/IssueDrift');

const drift = new IssueDrift({
  sprintId: 'test_sprint_1',
  repoOwner: 'owner',
  repoName: 'repo',
  entityType: 'pull_request',
  entityNumber: 10,
  drifts: [{
    driftType: 'review_delay',
    severity: 'high',
    reasoning: 'PR waiting 3 days for review...'
  }],
  overallSeverity: 'high'
});

await drift.save();
console.log('Drift saved:', drift._id);
```

---

## Phase 2.3: Deterministic Drift Checks (30 min)

### File to Create
`src/utils/drift-detectors.js`

### Tasks
- [ ] Implement `detectReviewDelay(entity, teamStandards)`
- [ ] Implement `detectStaleWork(entity, teamStandards)`
- [ ] Implement `detectUnassignedWork(entity, teamStandards)`
- [ ] Implement `detectCIFailure(entity, teamStandards)`
- [ ] Implement `detectCrossRepoCoordination(entity)` (check cross-repo refs)
- [ ] Add helper: `calculateAgeDays(date)`
- [ ] Add helper: `checkThreshold(value, standard)`

### Done Criteria
✅ Can detect review delays based on team thresholds  
✅ Can detect stale issues/PRs  
✅ Can detect unassigned work  
✅ Can detect CI failures  
✅ Can detect cross-repo coordination issues  
✅ Returns structured drift objects  
✅ All checks have evidence/reasoning  

### Quick Test
```javascript
const detectors = require('./src/utils/drift-detectors');

const entity = {
  entityType: 'pull_request',
  prDetails: { reviewState: 'pending', ciStatus: 'success' },
  activity: { ageInDays: 4 },
  createdAt: new Date('2024-07-10')
};

const standards = { reviewProcess: { maxReviewWaitTime: 24 } };
const drifts = detectors.detectReviewDelay(entity, standards);

console.log('Review delay drift:', drifts);
```

---

## Phase 2.4: Issue/PR Drift Detection Pipeline (45 min)

### File to Create
`src/stages/stage2-drift-detection.js`

### Tasks
- [ ] Create `Stage2DriftDetection` class
- [ ] Implement `execute(sprintId)` orchestrator
- [ ] For each entity in current_state:
  - [ ] Build entity context (state + comments)
  - [ ] Run deterministic checks
  - [ ] If comments exist: Call LLM for analysis
  - [ ] Merge deterministic + LLM results
  - [ ] Collect evidence
  - [ ] Store in `issue_drifts` collection
- [ ] Handle errors per entity (continue processing)
- [ ] Log metrics (entities processed, LLM calls, errors)

### Done Criteria
✅ Can process all entities in a sprint  
✅ Deterministic checks run first  
✅ LLM called only when needed (has comments)  
✅ Results stored in MongoDB  
✅ Errors logged but don't stop pipeline  
✅ Execution metrics tracked  
✅ Can run multiple times (idempotent)  

### Quick Test
```javascript
const Stage2 = require('./src/stages/stage2-drift-detection');
const stage2 = new Stage2();

const result = await stage2.execute('test_sprint_1');
console.log('Drift detection result:', result);
// Check MongoDB for issue_drifts
```

---

## Phase 2.5: Sprint-Level Aggregation (30 min)

### Tasks (in same file: `stage2-drift-detection.js`)
- [ ] Implement `_aggregateSprintDrifts(sprintId)`
- [ ] Query all issue drifts for sprint
- [ ] Group by:
  - Drift type
  - Severity
  - Repository
- [ ] Build sprint context (metadata, issue count, progress)
- [ ] Call LLM for sprint-level analysis
- [ ] Store in `sprint_drifts` collection

### Done Criteria
✅ All issue drifts aggregated  
✅ Patterns identified across repos  
✅ Sprint health assessed  
✅ Cross-repo coordination issues detected  
✅ Results stored in MongoDB  
✅ Execution logged  

### Quick Test
```javascript
// After running Phase 2.4
const sprintDrift = await SprintDrift.findOne({ sprintId: 'test_sprint_1' });
console.log('Sprint patterns:', sprintDrift.patterns);
console.log('Sprint health:', sprintDrift.overallHealth);
```

---

## Phase 2.6: API Routes (20 min)

### File to Update
`src/routes/api.js`

### Tasks
- [ ] Add `POST /api/sprints/:id/detect-drifts` - Run Stage 2
- [ ] Add `GET /api/sprints/:id/drifts` - Get issue drifts (with filters)
- [ ] Add `GET /api/sprints/:id/drifts/summary` - Get sprint drift
- [ ] Add input validation
- [ ] Add error handling

### Done Criteria
✅ Can trigger Stage 2 via API  
✅ Can retrieve issue drifts with filters  
✅ Can retrieve sprint-level drift summary  
✅ Proper error responses  
✅ Query parameters work (filter by type, severity, repo)  

### Quick Test
```bash
# Run drift detection
curl -X POST http://localhost:3000/api/sprints/test_sprint_1/detect-drifts

# Get all drifts
curl http://localhost:3000/api/sprints/test_sprint_1/drifts

# Get sprint summary
curl http://localhost:3000/api/sprints/test_sprint_1/drifts/summary

# Filter by severity
curl "http://localhost:3000/api/sprints/test_sprint_1/drifts?severity=high"
```

---

## Phase 2.7: Integration Testing (25 min)

### File to Create
`scripts/test-stage2-integration.js`

### Tasks
- [ ] Create test script that:
  1. Uses Stage 1 data (from test_sprint_1)
  2. Runs Stage 2 drift detection
  3. Verifies drifts detected
  4. Checks sprint aggregation
  5. Validates data structure
- [ ] Add npm script: `npm run test:stage2`

### Done Criteria
✅ Test runs end-to-end  
✅ Drifts detected from real data  
✅ Issue drifts stored correctly  
✅ Sprint drift aggregated  
✅ LLM calls successful  
✅ Can run multiple times  

### Quick Test
```bash
# Assuming Stage 1 data exists
npm run test:stage2

# Expected output:
# ✅ Analyzed 8 entities
# ✅ Detected 5 drifts
# ✅ Sprint aggregation complete
# ✅ Stage 2 complete!
```

---

## Stage 2 Complete Checklist

### Functionality
- [ ] Can detect review delays
- [ ] Can detect stale work
- [ ] Can detect unassigned work
- [ ] Can detect CI failures
- [ ] Can detect cross-repo coordination issues
- [ ] LLM analyzes comments intelligently
- [ ] Sprint-level aggregation works
- [ ] API endpoints functional

### Data Quality
- [ ] Drifts have evidence and reasoning
- [ ] LLM output is structured JSON
- [ ] Severity levels consistent
- [ ] Cross-repo patterns identified
- [ ] Sprint health reflects reality

### Testing
- [ ] Works with real Stage 1 data
- [ ] Handles entities without comments
- [ ] Handles LLM failures gracefully
- [ ] Can run multiple times
- [ ] Integration test passes

### Documentation
- [ ] Code comments explain logic
- [ ] LLM prompts documented
- [ ] API endpoints documented
- [ ] Drift types documented

---

## Success Metrics

**Stage 2 is complete when:**
1. ✅ Can detect drifts from Stage 1 data
2. ✅ LLM analyzes comments intelligently
3. ✅ Sprint patterns identified
4. ✅ All data stored in MongoDB
5. ✅ API endpoints work
6. ✅ Ready for Stage 3 (risk assessment)

---

## Estimated Timeline

| Phase | Time | Cumulative |
|-------|------|------------|
| 2.1 LLM Service | 30 min | 0.5h |
| 2.2 Models | 20 min | 0.8h |
| 2.3 Deterministic Checks | 30 min | 1.3h |
| 2.4 Issue Drift Pipeline | 45 min | 2h |
| 2.5 Sprint Aggregation | 30 min | 2.5h |
| 2.6 API Routes | 20 min | 2.8h |
| 2.7 Integration Testing | 25 min | 3h |
| **Total** | **~3 hours** | |

---

## Current Status — ✅ STAGE 2 COMPLETE

- [x] Stage 1: Data Collection COMPLETE
- [x] Phase 2.1: LLM Service Setup ✅ COMPLETE
- [x] Phase 2.2: Drift Detection Models ✅ COMPLETE
- [x] Phase 2.3: Deterministic Drift Checks ✅ COMPLETE
- [x] Phase 2.4: Issue/PR Drift Detection Pipeline ✅ COMPLETE
- [x] Phase 2.5: Sprint-Level Aggregation ✅ COMPLETE
- [x] Phase 2.6: API Routes ✅ COMPLETE
- [x] Phase 2.7: Integration Testing ✅ COMPLETE

### Post-completion enhancements (this session)

- [x] **Issue-level `resolved` tracking** — `_computeDriftStatus` now emits
  `resolved` drifts (present yesterday, gone today) so recovery is visible.
  The `overallSeverity` rollup excludes `resolved` drifts, so a fixed problem
  never raises the alarm. Consistent with the sprint-level pattern behaviour.
- [x] **Cross-repo rollup (A+B)** — sprint-level cross-repo detection was weak
  because the aggregation LLM only saw sampled drift types. Now:
  - **A (deterministic backbone):** `_buildDeterministicCrossRepo` groups
    issue-level `crossRepoImpact` flags by repo set — guarantees a flagged
    coordination issue always surfaces at the sprint level.
  - **B (LLM narrative):** cross-repo fields (`crossRepoImpact`, `affectedRepos`,
    `reasoning`) are now fed to the sprint prompt, and flagged entities are
    exempt from token sampling. `_mergeCrossRepo` combines both (deterministic
    guarantees coverage, LLM enriches description).
  - Result on seed #999: sprint cross-repo issues went from **0 → 2**.
  - Known follow-up (deferred, see [IMPROVEMENTS.md](../IMPROVEMENTS.md)):
    merge dedup is brittle against free-text repo names.

### Test status
- Offline unit: drift-detectors ✅, orchestrator 20/20 ✅, aggregation 20/20 ✅
- Integration: `test-stage2-integration.js` ✅, `test-sprint-aggregation-integration.js` ✅

**→ Ready for Stage 3 (Risk Assessment). See [STAGE3_PHASES.md](STAGE3_PHASES.md).**

**Next:** Start Phase 2.4 - Issue/PR Drift Detection Pipeline 🚀

---

## ✅ Completed Phase Summaries

### Phase 2.1: LLM Service Setup - COMPLETE ✅

**Files Created:**
- `src/services/llm-service.js` (450+ lines)
- `scripts/test-llm-service.js`

**What Was Built:**
- OpenAI client with gpt-5.4-nano (cheap) and gpt-5.4-mini (smart)
- `analyzeComments()` - Detects drifts from entity comments with historical context
- `analyzeSprint()` - Aggregates patterns across sprint with historical context
- Retry logic with exponential backoff (3 attempts)
- Token usage tracking and cost monitoring
- **Historical context support** - Accepts previous day's drift + report
- **Drift status tracking** - Determines if drift is new/continuing/resolved/escalated
- **Detection-only focus** - No recommendations (removed per architecture)

**Enhancements Made:**
- Added `previousDrift` and `previousReport` parameters for daily comparison
- Added `driftStatus` field to track trend changes
- Optimized sprint analysis with sampling (3 per type vs 20 total)
- Added helper methods: `_groupByStatus()`, `_sampleDriftsByType()`

**Test Results:**
- Comment analysis: 1,187 tokens, detected 2 drifts with status tracking
- Sprint analysis: 1,279 tokens, detected 3 patterns with trend comparison
- All tests passing ✅

**Time:** ~45 min (30 min estimated + 15 min enhancements)

---

### Phase 2.2: Drift Detection Models - COMPLETE ✅

**Files Created:**
- `src/models/IssueDrift.js` (320+ lines)
- `src/models/SprintDrift.js` (380+ lines)
- `scripts/test-drift-models.js`

**What Was Built:**

**IssueDrift Model:**
- 6 drift types (review_delay, stale_work, blocked, cross_repo_coordination_issue, unassigned_work, ci_failure)
- Drift status tracking (new, continuing, resolved, escalated)
- Evidence array for supporting comments/state
- Metrics tracking (days in state, wait times, durations)
- Cross-repo impact detection
- 10 indexes for efficient querying
- Instance methods: getDriftsByType/Severity/Status, hasCrossRepoImpact
- Static methods: getLatestForEntity, getForSprint, getSprintStatistics

**SprintDrift Model:**
- 9 pattern types (review_bottleneck, dependency_blocking, ci_instability, etc.)
- Pattern status tracking with trend comparison
- Cross-repo issues with blocked entities
- Overall health (healthy/at_risk/critical/unknown)
- Comprehensive summary statistics
- Sprint context (goal, timeline, progress %)
- Instance methods: Pattern filtering, getNewPatterns, getEscalatedPatterns
- Static methods: getLatest, getHistory, compareWithPrevious (full day-over-day comparison)
- Virtual properties: isAtRisk, hasCriticalPatterns

**Test Results:**
- IssueDrift: saved with 2 drifts, overall severity auto-calculated
- SprintDrift: saved with 3 patterns, health assessment working
- All queries, filters, and methods tested ✅
- Database operations verified ✅

**Time:** ~20 min (as estimated)

---

### Phase 2.3: Deterministic Drift Checks - COMPLETE ✅

**Files Created:**
- `src/utils/drift-detectors.js` (450+ lines)
- `scripts/test-drift-detectors.js`

**What Was Built:**

**5 Deterministic Detectors (100% confidence, no LLM needed):**

1. **`detectReviewDelay()`** - PR waiting too long for review
   - Checks: reviewState === 'pending', age vs threshold
   - Severity: Based on excess time (2x = medium, 3x = high)
   - Metrics: reviewWaitTime, threshold, excessTime

2. **`detectStaleWork()`** - No activity for extended period
   - Checks: staleSinceDays vs thresholds (5d issues, 3d draft PRs)
   - Different thresholds for issue vs PR vs draft
   - Severity: Based on staleness multiplier

3. **`detectUnassignedWork()`** - Work in progress without assignees
   - Checks: assignees.length === 0, age >= 1 day
   - Severity: low (1d), medium (3d), high (7d+)

4. **`detectCIFailure()`** - Failing CI checks
   - Checks: ciStatus === 'failure'
   - Always high severity (CI failures block delivery)
   - Tracks failure duration

5. **`detectCrossRepoCoordination()`** - Cross-repo dependencies
   - Checks: crossRepoReferences.length > 0
   - Enhanced severity if has explicit blockers
   - Confidence: 0.85 (high but not deterministic)

**Aggregation:**
- `runAllChecks()` - Runs all 5 detectors on an entity
- Returns array of detected drifts with evidence

**Helper Functions:**
- `calculateAgeDays(date)` - Convert date to days old
- `checkThreshold(value, threshold, unit)` - Threshold comparison logic

**Evidence Structure:**
- Each drift includes evidence array
- References state fields (e.g., 'prDetails.ciStatus')
- Includes timestamps for auditability

**Test Results:**
- Review delay: ✅ Detected 96h wait (threshold 24h, severity: high)
- Stale work: ✅ Detected 12d stale (threshold 5d, severity: medium)
- Unassigned: ✅ Detected 5d unassigned (severity: medium)
- CI failure: ✅ Detected 2d failing (severity: high)
- Cross-repo: ✅ Detected 2 refs + blockers (severity: high)
- runAllChecks: ✅ Detected 4 drifts on complex entity
- Negative case: ✅ Healthy PR = 0 drifts (correct!)

**Time:** ~30 min (as estimated)
