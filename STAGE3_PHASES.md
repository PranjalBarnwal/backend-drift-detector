# Stage 3: Risk Assessment Engine - Phase-by-Phase Execution Plan

## Overview

Transform engineering **drifts** (Stage 2 output) into **delivery risks**. Stage 2
answered "what changed?"; Stage 3 answers "what happens to sprint delivery if this
stays unchanged, and which risks deserve the TPM's attention first?"

**Total Estimated Time:** ~2.5 hours
**Goal:** Per-ticket risk assessment → sprint risk aggregation → prioritization,
with full traceability back to supporting drifts.

**Key principle:** Holistic, ticket-by-ticket reasoning. Evaluate ALL drifts on an
entity together (they compound), against sprint business context — not one drift at
a time.

**Inputs (all from Stage 2 / Stage 1, in MongoDB):**
- `issue_drifts` — validated per-entity drifts (with evidence, confidence, status)
- `sprint_drifts` — sprint patterns + cross-repo issues + health
- `current_state` — entity details (title, labels, assignees, PR/CI state)
- `normalized_events` — comments for continuity
- `sprints` — sprint goal, timeline, team, standards

**Outputs (new):**
- `issue_risks` — per-entity delivery-risk assessment; a `risks[]` array with exactly
  one entry marked `isPrimary` (the risk most threatening sprint completion)
- `sprint_risks` — aggregated sprint-wide risks, prioritized (P1/P2/P3), overall health

> **Design decisions (locked 2026-07-19).** The sections below reflect choices made
> with the user; they refine the earlier draft. Notably: the `riskType` enum is 5
> orthogonal values (not 6), `IssueRisk` holds a `risks[]` array with one primary
> (not a single risk), and risk selection is **pure LLM** with a flag-only audit
> (not a deterministic risk floor). See `stage3-design-decisions` in memory.

---

## Design decisions carried over from Stage 2

These patterns are already proven in Stage 2 and should be reused, not reinvented:

1. **Pure LLM risk selection + flag-only audit.** The LLM decides all risks for an
   entity (no injected/fabricated risks). A lightweight deterministic *audit* then
   checks that no structural signal was silently dropped: if an entity has a `blocked`
   or `cross_repo_coordination_issue` drift but the LLM produced no `dependency_block`
   risk, flag it in `llmMetadata` and warn in the execution log. No re-ask, no injected
   risk. (This is a deliberate departure from Stage 2's deterministic backbone — the
   user chose pure-LLM reasoning here; the audit exists only so the #999 critical-path
   case stays a reliable test rather than a coin flip.)
2. **Day-over-day status reconciliation.** Risks get `new | continuing | escalated |
   resolved`, computed **per-ticket** against the previous execution's risk for that
   entity, tracking the ticket's *primary* risk trajectory — like `_computeDriftStatus`
   (issue) and `_reconcileCrossRepoStatus` (sprint).
3. **Resolved risks excluded from health rollup.** A resolved risk must not inflate
   sprint risk level — same rule as `overallSeverity` ignoring `resolved` drifts.
4. **Two model tiers.** Cheap model (`gpt-5.4-nano`) for per-ticket assessment,
   smart model (`gpt-5.4-mini`) for sprint aggregation/prioritization. Reuse the
   existing `LLMService._callLLM` retry/backoff/token-tracking plumbing.
5. **Per-entity error isolation.** One entity's failure logs and continues; never
   aborts the sprint run. Same as Stage 2.4.
6. **Idempotent, keyed by `executionId`.** Re-running overwrites the current
   execution's records, not history.

---

## Phase 3.1: Risk Models (20 min)

### Files to Create
- `src/models/IssueRisk.js`
- `src/models/SprintRisk.js`

### Tasks
- [ ] `IssueRisk` schema:
  - `riskId`, `sprintId`, `executionId`
  - Entity ref: `repoOwner`, `repoName`, `entityType`, `entityNumber`, `entityTitle`
  - `risks[]` — array of risks for this entity (they compound); each entry:
    - `riskType` (enum — exactly 5 orthogonal values: `delivery_delay`,
      `dependency_block`, `capacity`, `quality`, `scope`)
    - `severity` (high | medium | low), `confidence` (0–1)
    - `deliveryImpact` (string — what happens if unchanged)
    - `reasoning`
    - `supportingDriftIds` (array — traceability to `issue_drifts`)
    - `affectedEntities` / `affectedRepos`
    - `isPrimary` (bool — exactly one `true`: the risk most threatening sprint
      completion). Rule: highest severity → tie-break highest confidence → tie-break
      riskType rank (`dependency_block` > `delivery_delay` > `quality` > `capacity` >
      `scope`). LLM proposes it; validate/override deterministically.
  - `primaryRiskType` (denormalized from the `isPrimary` entry — fast query/grouping)
  - `entitySeverity` (= primary risk's severity — drives rollups)
  - `riskStatus` (new | continuing | escalated | resolved — per-ticket, tracks primary)
  - `priority` (P1 | P2 | P3 | null — denormalized copy written in 3.4;
    `sprint_risks.prioritizedRisks[]` is the source of truth)
  - `llmMetadata` (incl. `missingDependencyRiskFlag` from the audit), `detectedAt`,
    `previousRiskId`
- [ ] `SprintRisk` schema:
  - `sprintRiskId`, `sprintId`, `executionId`
  - `sprintRisks[]` (aggregated risks: type, description, severity, status,
    affectedRepos, supportingRiskIds)
  - `prioritizedRisks[]` (ordered, each with priority + rationale)
  - `topThreat` (the single #1 risk to delivery)
  - `overallRiskLevel` (healthy | at_risk | critical) — excludes `resolved`
  - `summary` (deterministic stats), `llmMetadata`, `detectedAt`,
    `previousSprintRiskId`
- [ ] Indexes: `{ sprintId, executionId }`, `{ sprintId, severity }`,
  `{ 'sprintRisks.riskType' }`
- [ ] Pre-save hook on `SprintRisk`: derive `overallRiskLevel` from non-resolved risks

### Done Criteria
✅ Both models defined with traceability fields
✅ Indexes for common queries
✅ Resolved risks excluded from `overallRiskLevel` rollup
✅ Can create/save/query risk records

### Quick Test
```javascript
const IssueRisk = require('./src/models/IssueRisk');
const r = new IssueRisk({
  riskId: 'risk_test_1', sprintId: 'test_sprint_1', executionId: 'e1',
  repoOwner: 'o', repoName: 'r', entityType: 'issue', entityNumber: 999,
  risks: [{
    riskType: 'dependency_block', severity: 'high', confidence: 0.95,
    deliveryImpact: 'Blocks downstream payment work', reasoning: '...',
    supportingDriftIds: ['drift_...'], isPrimary: true,
  }],
  primaryRiskType: 'dependency_block', entitySeverity: 'high', riskStatus: 'new',
});
await r.save();
```

---

## Phase 3.2: Risk Context Builder (25 min)

### File to Create
`src/utils/risk-context-builder.js`

### Tasks
- [ ] `build(issueDrift, sprint, previousRisk)` returns a single rich context object:
  - ALL drifts for the entity (not sampled — they compound)
  - Entity details from `current_state` (title, labels, assignees, state, PR/CI)
  - Recent comments + a few earlier ones from `normalized_events` (continuity)
  - Sprint metadata: goal, timeline, team, key deliverables
  - Team standards
  - Sprint progress (days elapsed / remaining)
  - Previous risk for this entity (for status reconciliation)
- [ ] `getPreviousRisk(entity)` → latest `IssueRisk` for entity (like
  `IssueDrift.getLatestForEntity`)

### Done Criteria
✅ Assembles full delivery context for one entity in a single object
✅ Pulls comments + state + sprint + standards
✅ Supplies previous risk for day-over-day comparison
✅ Handles missing pieces gracefully (no comments, first run)

### Quick Test
```javascript
const builder = new RiskContextBuilder();
const ctx = await builder.build(issueDrift, sprint, null);
console.log(ctx.drifts.length, ctx.comments.length, ctx.sprintProgress);
```

---

## Phase 3.3: Issue Risk Assessment Pipeline (45 min)

### File to Create
`src/stages/stage3-risk-assessment.js` (class `Stage3RiskAssessment`)

### Tasks
- [ ] `execute(sprintId, executionId)` orchestrator
- [ ] Query all `issue_drifts` for the sprint (skip entities with no drifts)
- [ ] For each entity:
  - [ ] Build risk context (3.2)
  - [ ] Single holistic LLM call → `risks[]` for the entity (cheap model)
        - assess ALL drifts together, how they compound
        - each risk: riskType (1 of 5), severity, confidence, deliveryImpact, reasoning
        - supportingDriftIds (each risk must cite the drifts used)
        - affected entities/repos
        - LLM proposes which risk is primary
  - [ ] Validate LLM output (drop risks with no supporting drift cited, clamp
        confidence, coerce riskType to the 5-value enum)
  - [ ] `_selectPrimary(risks)` — enforce exactly one `isPrimary` via the deterministic
        rule (severity → confidence → riskType rank); set `primaryRiskType`/`entitySeverity`
  - [ ] `_auditDependencyRisk(entity, risks)` — if entity has a `blocked`/
        `cross_repo_coordination_issue` drift but no `dependency_block` risk, set
        `llmMetadata.missingDependencyRiskFlag = true` and warn in log (no fabrication)
  - [ ] `_computeRiskStatus(risk, previousRisk)` → new/continuing/escalated (per-ticket,
        on the primary risk); emit `resolved` for entities that had a risk yesterday
        but none today
  - [ ] Store `IssueRisk`
- [ ] Per-entity error isolation; log metrics (entities, LLM calls, tokens, errors)
- [ ] Add `LLMService.assessIssueRisk(context)` (cheap model, reuse `_callLLM`)

### Done Criteria
✅ Processes all drifted entities
✅ `risks[]` per entity with exactly one `isPrimary`, drifts evaluated holistically
✅ Every risk cites supporting drift IDs (traceability)
✅ Missing-dependency-risk audit flags (not fabricates) dropped structural signals
✅ Status reconciled day-over-day (per-ticket); resolved risks emitted
✅ Errors logged, pipeline continues
✅ Idempotent per executionId

### Quick Test
```javascript
const Stage3 = require('./src/stages/stage3-risk-assessment');
const result = await new Stage3().execute('test_sprint_1', 'exec_test');
// Expect: #999 → primaryRiskType 'dependency_block' / high, supportingDriftIds populated,
//         missingDependencyRiskFlag falsy
```

---

## Phase 3.4: Sprint Risk Aggregation & Prioritization (35 min)

### File to Create
`src/stages/stage3-sprint-risk.js` (or method in same stage file)

### Tasks
- [ ] Query all `IssueRisk` for the sprint execution (use primary risk per entity)
- [ ] Deterministic summary: group by `primaryRiskType`, severity, repo; count affected
      entities (stats never trusted to the LLM)
- [ ] Single smart-model LLM call:
  - identify top 3–5 sprint-wide risk patterns
  - determine the #1 threat to delivery (`topThreat`)
  - prioritize ALL risks P1/P2/P3 with rationale (sprint goal, dependencies,
    business impact, # tickets affected, overall health)
  - assess `overallRiskLevel`
- [ ] `_auditDependencyCoverage(...)` — if any `IssueRisk` carried
      `missingDependencyRiskFlag`, surface it in the sprint `summary`/log so a dropped
      critical-path signal is visible (no fabrication — consistent with 3.3's pure-LLM audit)
- [ ] `_reconcileRiskStatus(...)` against previous SprintRisk; resolved excluded from health
- [ ] Write `prioritizedRisks[]` to `SprintRisk` — **this is the source of truth for
      P1/P2/P3**; then denormalize each priority back onto the matching `IssueRisk.priority`
- [ ] Store `SprintRisk`

### Done Criteria
✅ Sprint-wide risks identified from ticket risks (not from raw drift data)
✅ Dropped dependency/critical-path signals surfaced via the audit flag (not fabricated)
✅ All risks prioritized P1/P2/P3 with rationale (`sprint_risks` authoritative)
✅ `topThreat` and `overallRiskLevel` set
✅ Resolved risks excluded from health
✅ Priorities denormalized back onto issue_risks

### Quick Test
```javascript
const sr = await SprintRisk.findOne({ sprintId: 'test_sprint_1' });
console.log(sr.topThreat, sr.overallRiskLevel, sr.prioritizedRisks);
```

---

## Phase 3.5: API Routes (20 min)

### File to Update
`src/routes/api.js`

### Tasks
- [ ] `POST /api/sprints/:id/assess-risks` — run Stage 3 (issue + sprint)
- [ ] `GET /api/sprints/:id/risks` — issue risks (filters: severity, type, priority)
- [ ] `GET /api/sprints/:id/risk-summary` — sprint risk (patterns, priorities, health)
- [ ] Input validation + error handling
- [ ] Update API index route (`/`) to list new endpoints

### Done Criteria
✅ Can trigger Stage 3 via API
✅ Can retrieve issue risks with filters
✅ Can retrieve prioritized sprint risk summary
✅ Proper error responses

### Quick Test
```bash
curl -X POST http://localhost:3000/api/sprints/test_sprint_1/assess-risks
curl "http://localhost:3000/api/sprints/test_sprint_1/risks?priority=P1"
curl http://localhost:3000/api/sprints/test_sprint_1/risk-summary
```

---

## Phase 3.6: Testing (25 min)

### Files to Create
- `scripts/test-stage3-orchestrator.js` (offline: pure methods —
  `_computeRiskStatus`, `_selectPrimary`, `_auditDependencyRisk`, LLM-output validation,
  `_reconcileRiskStatus`, resolved exclusion from health)
- `scripts/test-stage3-integration.js` (end-to-end against `test_sprint_1`)

### Tasks
- [ ] Offline unit tests for every pure method (mirror the 20-case Stage 2 suites)
- [ ] Integration: run 3.3 + 3.4 on real Stage 2 data, verify:
  - each drifted entity gets a `risks[]` with one primary + supportingDriftIds
  - #999 surfaces as a high `dependency_block` primary risk; audit flag stays falsy
  - sprint risks prioritized, topThreat + health set
  - resolved risk path works (seed a prior risk, confirm resolved + no health inflation)
- [ ] `npm run test:stage3`

### Done Criteria
✅ Offline unit tests green
✅ Integration runs end-to-end on real data
✅ Traceability verified (risk → drift → evidence)
✅ Resolved + status reconciliation verified
✅ Idempotent across re-runs

---

## Stage 3 Complete Checklist

### Functionality
- [ ] Per-ticket holistic risk assessment (all drifts together)
- [ ] `risks[]` per entity with exactly one primary (severity → confidence → type rank)
- [ ] Delivery-impact reasoning ("what if unchanged?"), not engineering state
- [ ] Sprint risk aggregation from ticket risks
- [ ] P1/P2/P3 prioritization with rationale (`sprint_risks` authoritative)
- [ ] `topThreat` + `overallRiskLevel`
- [ ] Day-over-day status (new/continuing/escalated/resolved), per-ticket
- [ ] API endpoints functional

### Data Quality
- [ ] Every risk cites supporting drift IDs (full traceability)
- [ ] LLM output validated + structured; riskType coerced to the 5-value enum
- [ ] Missing-dependency-risk audit flags dropped structural signals (no fabrication)
- [ ] Resolved risks excluded from health rollup

### Testing
- [ ] Works with real Stage 2 data
- [ ] Handles entities without comments / first run
- [ ] Handles LLM failures gracefully (per-entity isolation)
- [ ] Idempotent; integration test passes

---

## Estimated Timeline

| Phase | Time | Cumulative |
|-------|------|------------|
| 3.1 Risk Models | 20 min | 0.3h |
| 3.2 Risk Context Builder | 25 min | 0.75h |
| 3.3 Issue Risk Pipeline | 45 min | 1.5h |
| 3.4 Sprint Risk Aggregation + Prioritization | 35 min | 2.1h |
| 3.5 API Routes | 20 min | 2.4h |
| 3.6 Testing | 25 min | ~2.5h |
| **Total** | **~2.5 hours** | |

---

## Current Status — ⏳ NOT STARTED

- [x] Stage 2: Drift Detection COMPLETE (see [STAGE2_PHASES.md](STAGE2_PHASES.md))
- [ ] Phase 3.1: Risk Models
- [ ] Phase 3.2: Risk Context Builder
- [ ] Phase 3.3: Issue Risk Assessment Pipeline
- [ ] Phase 3.4: Sprint Risk Aggregation & Prioritization
- [ ] Phase 3.5: API Routes
- [ ] Phase 3.6: Testing

**Reference specs:** [dev_docs/Stage3.md](../dev_docs/Stage3.md) (product spec),
[out_docs/Stage3_Implementation.md](../out_docs/Stage3_Implementation.md) (detailed guide).

**Implementation happens in a new chat.** This doc is the plan of record.
