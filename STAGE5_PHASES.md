# Stage 5: Report Generation & Delivery - Phase-by-Phase Execution Plan

> **STATUS: COMPLETE ✅ (2026-07-19).** All six phases built, tested, and verified
> end-to-end on real data (`test_sprint_1`) with a real LLM call persisting to Atlas.
> Tests: `test:stage5-models` (9), `test:stage5-integration` (10, in-memory Mongo +
> stubbed LLM) — all green. Real-data runner: `npm run run:stage5 <sprintId>`.
> A real run produced a critical-health report (731–736 tokens): grounded narrative,
> day-over-day from status fields, health reconciliation (critical vs at_risk drift)
> surfaced, name guard clean, full traceability (report → recs → risks → drifts).

## Overview

Transform the structured outputs of Stages 2–4 into a concise, TPM-ready **sprint
health report**. Stage 4 answered "what should the TPM *do*?"; Stage 5 answers
**"how should all this engineering intelligence be *communicated*?"**

**Goal:** Reduce the daily sprint review from ~30 minutes to <2 minutes.

**Key principle — NO new analysis.** Stage 5 does not detect drift, assess risk, or
generate recommendations. It *organizes* existing intelligence. Every fact in the
report is copied verbatim from stored Stage 2/3/4 outputs; only the narrative prose
is LLM-authored.

---

## Decisions locked with the user (2026-07-19)

1. **Day-over-day is IN**, built from existing status fields. The report includes a
   "Changes since last execution" section derived from the `new/continuing/resolved/
   escalated` statuses already on `SprintDrift.patterns` and `SprintRisk.sprintRisks`
   (plus `previousSprintDriftId`/`previousSprintRiskId`). No new comparison logic —
   just read what Stages 2/3 already computed. First-ever run → everything is `new`.
2. **Delivery = Mongo only (for now).** Generation **prepares and stores every
   ingredient** — including the LLM narrative — into one `Report` document. Serving =
   read that doc and **combine** into a presentable view (the step a frontend will
   later do). No Slack, no email. A test script mimics the frontend's combine+render.
   UI/input is a future **Stage 6** (planned later).
3. **LLM writes narrative ONLY** (executive summary + overall outlook). Health level,
   key changes, top risks, and recommended actions are copied verbatim from stored
   data. The LLM never invents a number, risk, or action. Same "LLM owns judgment,
   pipeline owns facts" split as Stages 3/4.
4. **Persist LLM output** so serving never triggers a repeat LLM call (cost control).
5. **overallHealth = `SprintRisk.overallRiskLevel`** — delivery is the report's lens.
   If `SprintDrift.overallHealth` disagrees, note it but don't recompute.
6. **Generate when Stage 3 exists.** Stage 4 recommendations are optional — a healthy
   sprint with zero recs still produces a report ("nothing needs attention today").

---

## ⚠️ Divergences from `out_docs/Stage5_Implementation.md`

That guide predates the built Stages 3/4 and assumes shapes we did **not** implement
(e.g. `SprintRisk.sprintHealth`, `numberOneThreat`, hackathon-only dashboard render).
Build to THIS plan. Concrete corrections:

| Guide assumes | Reality (our build) |
|---|---|
| `SprintRisk.sprintHealth` / `numberOneThreat` | `overallRiskLevel` / `topThreat` |
| Report rendered live from collections each request | Report **stored assembled**; serve = read + combine (no recompute, no LLM cost) |
| LLM produces whole report | LLM produces `narrative.{executiveSummary, overallOutlook}` only |
| Slack/email delivery | Mongo-only; render layer mimics frontend; UI is Stage 6 |

---

## Inputs (all already in MongoDB)

- `sprint_drifts` — `patterns[]` (+ `patternStatus`), `crossRepoIssues[]`, `overallHealth`, `summary`
- `sprint_risks` — `prioritizedRisks[]`, `topThreat`, `overallRiskLevel`, `sprintRisks[]` (+ `status`), `summary`, `sprintContext`
- `recommendations` — Stage 4 output (generic, prioritized, traceable)
- `sprints` — name, goal, timeline, repos, team

**Output (new):** `reports` — one assembled, stored, TPM-ready snapshot per execution.

---

## Phase 5.1: Report Model (15 min)

### File to Create
`src/models/Report.js`

### Tasks
- [ ] `Report` schema:
  - `reportId`, `sprintId`, `executionId`, `generatedAt`
  - `overallHealth` (enum healthy/at_risk/critical/unknown — copied from `SprintRisk.overallRiskLevel`)
  - `healthReconciliation` ({ riskLevel, driftHealth, note }) — flags disagreement, no recompute
  - `narrative` ({ executiveSummary, overallOutlook }) — **LLM output, persisted**
  - `sections`:
    - `keyChanges[]` ({ description, severity, status, affectedRepos }) — from `SprintDrift.patterns`
    - `topRisks[]` ({ priority, riskType, description, rationale, inferred }) — from `SprintRisk.prioritizedRisks`
    - `recommendedActions[]` ({ priority, urgency, title, action, expectedImpact, suggestedCriteria, recommendationId }) — from Stage 4
    - `changesSinceLast[]` ({ kind: pattern|risk, change: new|continuing|resolved|escalated, description }) — from status fields
  - `stats` ({ totalDrifts, totalRisks, totalRecommendations, p1Count, inferredCount }) — deterministic
  - `sourceRefs` ({ sprintDriftId, sprintRiskId, recommendationExecutionId, recommendationIds[] }) — traceability
  - `llmMetadata`, `previousReportId`
- [ ] Indexes: `{ sprintId, executionId }`, `{ sprintId, generatedAt: -1 }`
- [ ] Statics: `getLatest(sprintId)`, `getHistory(sprintId, limit)`

### Done Criteria
✅ Model stores the fully-assembled snapshot (serving needs no recompute)
✅ `narrative` persisted (no repeat LLM cost on read)
✅ `sourceRefs` preserve full traceability to Stage 2/3/4 outputs

---

## Phase 5.2: Report Context Builder (20 min)

### File to Create
`src/utils/report-context-builder.js`

### Tasks
- [ ] `build(sprintId, { executionId })` → assembles ALL report ingredients:
  - Latest `SprintRisk` (required — else throw "run Stage 3 first"); align `executionId` to it
  - Latest `SprintDrift` for same sprint; latest `Recommendation[]` for that execution
  - `Sprint` metadata (name, goal, timeline, repos)
  - Deterministically build `keyChanges`, `topRisks`, `recommendedActions`, `changesSinceLast`, `stats`
  - Fetch `previousReportId` (for day-over-day linkage)
  - Assemble a compact `narrativeInput` object (facts only) for the LLM
- [ ] Return `{ empty }` never for missing recs (recs optional); throw only when no SprintRisk
- [ ] Set `healthReconciliation` when drift health ≠ risk level

### Done Criteria
✅ One object with every section pre-assembled (the "prepare ingredients" step)
✅ Day-over-day built from existing status fields only
✅ Missing Stage 4 handled gracefully (empty actions, not an error)

---

## Phase 5.3: LLM Narrative Method (15 min)

### File to Update
`src/services/llm-service.js`

### Tasks
- [ ] `generateReportNarrative(narrativeInput)` — smart model, one call, returns
  `{ executiveSummary, overallOutlook, llmMetadata }`
- [ ] `_buildReportNarrativePrompt(input)`:
  - Feed sprint goal, health, topThreat, counts, top risks, recommended actions, changes
  - Hard rule: **narrate only** — may NOT introduce a risk/number/action not in the input
  - TPM voice: crisp, actionable, "what changed / biggest risks / what to do / outlook"
- [ ] Graceful failure returns empty strings + error metadata (never throws)

### Done Criteria
✅ Single smart-model call, reuses `_callLLM` retry/backoff/token tracking
✅ Prompt forbids new facts; output is prose only

---

## Phase 5.4: Stage 5 Orchestrator (20 min)

### File to Create
`src/stages/stage5-report.js` (class `Stage5Report`)

### Tasks
- [ ] `execute(sprintId, { executionId })` mirroring Stage 4
- [ ] Build context (5.2) → LLM narrative (5.3) → assemble `Report`
- [ ] Grounding guard: keep narrative but strip/flag if it references entities not in context
- [ ] Persist `Report` (idempotent per `executionId`: `deleteMany` this execution first)
- [ ] Link `previousReportId`; `ExecutionLog` (`stage5_report_generation`)
- [ ] Metrics: sections counts, tokens, health

### Done Criteria
✅ Assembles + persists one report; narrative stored
✅ Idempotent per executionId; errors logged
✅ Works with zero recommendations (healthy sprint)

---

## Phase 5.5: API Routes (15 min)

### File to Update
`src/routes/api.js`

### Tasks
- [ ] `POST /api/sprints/:id/generate-report`
- [ ] `GET /api/sprints/:id/report` — returns stored JSON **and** rendered markdown (combine-on-serve)
- [ ] `GET /api/sprints/:id/report/history`
- [ ] Add to API index route; 404 ("run Stage 3 first") + error handling

### Done Criteria
✅ Trigger, fetch (JSON + markdown), and list report history
✅ Serving reads stored doc — no LLM call, no recompute

---

## Phase 5.6: Render Layer + Testing (20 min)

### Files to Create
- `src/utils/report-renderer.js` — JSON `Report` → markdown (mimics future frontend combine)
- `scripts/test-stage5-models.js` — model shape/statics
- `scripts/test-stage5-orchestrator.js` — offline pure methods (assembly, changes-since-last, guard)
- `scripts/test-stage5-integration.js` — in-memory Mongo + stubbed LLM, end-to-end
- `scripts/run-stage5-real.js`, `scripts/inspect-stage5-real.js` — real Atlas + real LLM

### Tasks
- [ ] Offline suites for every pure method (all offline, stubbed LLM)
- [ ] Integration: seed SprintDrift + SprintRisk + Recommendations, run Stage 5, verify:
  - report persisted, sections assembled, `sourceRefs` populated
  - changes-since-last reflects statuses; idempotent per executionId
  - narrative-grounding guard drops out-of-context references
- [ ] Register `test:stage5-models`, `test:stage5`, `test:stage5-integration`,
  `inspect:stage5`, `run:stage5` in package.json
- [ ] Real run: one LLM call, persist to Atlas, inspect output

### Done Criteria
✅ All offline assertions green; real run persists a readable report
✅ `curl` returns stored JSON + markdown with no LLM cost
