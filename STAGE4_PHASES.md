# Stage 4: Recommendation Engine - Phase-by-Phase Execution Plan

> **STATUS: COMPLETE ✅ (2026-07-19).** All six phases built, tested, and verified
> end-to-end on real data (`test_sprint_1`) with real LLM calls persisting to Atlas.
> Tests: `test:stage4-models` (8), `test:stage4` (15 offline orchestrator),
> `test:stage4-integration` (5, in-memory Mongo + stubbed LLM) — all green.
> Real-data runner: `npm run run:stage4 <sprintId>`. A real run produced a generic,
> name-free, fully traceable P1 `unblock_dependency` rec for the #999 dependency block
> (1 risk → 2 drifts, confidence 0.96, zero name-guard hits).

## Overview

Transform prioritized **delivery risks** (Stage 3 output) into **actionable, generic
recommendations**. Stage 3 answered "what threatens delivery and in what order?";
Stage 4 answers "what should the TPM *do* about it, and why?"

**Total Estimated Time:** ~2 hours
**Goal:** Sprint-level, generic (role/skill-based, no person names) recommendations,
each fully traceable back through the risk(s) and drift(s) that justify it.

> **Decisions locked with the user (2026-07-19):**
> 1. **Generic, role/skill-based.** No person names, no people directory. Not
>    "reassign to Alice" but "a reviewer with frontend expertise should urgently
>    review the auth changes so backend integration can unblock." Extensible to a
>    real People Directory later.
> 2. **Sprint-level generation.** One holistic LLM pass over the sprint's prioritized
>    risks (not one call per ticket). A single recommendation may span multiple
>    tickets (e.g. a coordination rec). Each rec still **references the specific
>    issue(s)** as its reason so the reader has full context.
> 3. **Full backtrack.** Every recommendation traces recommendation → risk → drift →
>    evidence. A skeptical TPM must be able to audit any AI suggestion to its source.

---

## ⚠️ Divergences from `out_docs/Stage4_Implementation.md`

That guide predates the built Stage 3 and assumes shapes we did **not** implement.
Build to THIS plan, not the guide. Concrete corrections:

| Guide assumes | Reality (our Stage 3) |
|---|---|
| `IssueRisk.primaryRisk.{type,severity,impact,reasoning}` | `IssueRisk.risks[]` with `isPrimary`; `primaryRiskType`, `entitySeverity` denormalized |
| `IssueRisk.entity.{repoFullName,prDetails,githubUrl,labels,timeline}` | Only bare refs: `repoOwner/repoName/entityType/entityNumber/entityTitle`. PR state/labels/url live in `CurrentState`; repo role in `Sprint.repos[]` |
| `IssueRisk.priority` sort on `primaryRisk.severity` | `priority` is a top-level denormalized field (P1/P2/P3); sort on it directly |
| `SprintRisk.{sprintHealth,topPatterns,numberOneThreat}` | `overallRiskLevel`, `sprintRisks[]`, `prioritizedRisks[]`, `topThreat`, `summary` |
| riskType `critical_path_blocked`, `capacity_issue`, … | 5-value enum: `delivery_delay`, `dependency_block`, `capacity`, `quality`, `scope` |
| Separate `llm-recommendation-service.js` | Add `generateRecommendations()` to existing `LLMService` (reuse `_callLLM`) |
| Inline model via `mongoose.model(...)` in the stage file | Dedicated `src/models/Recommendation.js`, like every other model |

---

## Design decisions carried over from Stage 2 / Stage 3

Reuse the proven patterns; do not reinvent:

1. **Enrich from source, don't trust the risk to carry everything.** The context
   builder joins each risk back to `CurrentState` (PR state, labels, githubUrl) and
   `Sprint.repos[]` (repo **role** = backend/frontend/devops). Repo role is what makes
   a *skill-based* recommendation possible.
2. **Flag-only grounding (no fabrication).** A recommendation that cites no valid
   risk is kept but marked `inferred: true` and counted — exactly like Stage 3's
   `inferred` sprint risks and the dependency audit. The LLM owns the reasoning; we
   only refuse to let ungrounded advice pass silently.
3. **Traceability is resolved, not just claimed.** After the LLM cites `addressesRiskIds`,
   we resolve those to the real `IssueRisk` records and roll their `supportingDriftIds`
   up onto the recommendation, so backtracking is one hop, not a manual join.
4. **Generic-output guard.** Deterministic validation strips/flags person-specific
   output (`@mentions`, known team usernames from `Sprint.teamMembers`) so a stray
   name never reaches the report.
5. **Single smart-model call**, reuse `LLMService._callLLM` retry/backoff/token plumbing.
6. **Idempotent, keyed by `executionId`.** Re-running overwrites the current
   execution's recommendations, not history.

**Inputs (all from Stage 3 / earlier, in MongoDB):**
- `sprint_risks` — `prioritizedRisks[]` (P1/P2/P3, the driver), `topThreat`,
  `overallRiskLevel`, `sprintRisks[]`, `summary`, `sprintContext`
- `issue_risks` — per-entity risks with `supportingDriftIds` (traceability)
- `current_state` — PR/CI state, labels, assignees, githubUrl (enrichment)
- `sprints` — goal, timeline, `repos[].role`, `teamMembers` (for the name guard)

**Output (new):**
- `recommendations` — generic actionable recommendations, prioritized, fully traceable

---

## Phase 4.1: Recommendation Model (15 min)

### File to Create
- `src/models/Recommendation.js`

### Tasks
- [ ] `Recommendation` schema:
  - `recommendationId`, `sprintId`, `executionId`
  - `type` (enum: `expedite_review`, `reassign_review`, `assign_work`,
    `unblock_dependency`, `schedule_coordination`, `escalate_blocker`,
    `investigate_ci`, `descope_work`, `expedite_merge`, `monitor`)
  - `title` (short, ≤80 chars), `action` (generic, role/skill-based)
  - `priority` (P1 | P2 | P3), `urgency` (immediate | soon | monitor)
  - `expectedImpact` (what improves if the TPM acts)
  - `suggestedCriteria` (array — the role/skill profile, e.g. "reviewer with
    frontend/auth expertise"; NO names)
  - `reasoning` (why this action), `rationale` ({ whyThisAction, whySkills, whyUrgent })
  - `targetEntities[]` ({ repo, type, number, title, githubUrl }) — for reference/context
  - `addressesRiskIds` (array — traceability to `issue_risks`)
  - `supportingDriftIds` (array — resolved from the cited risks; full backtrack)
  - `confidence` (0–1), `confidenceReasoning`
  - `inferred` (bool — true when no valid risk was cited; grounding flag)
  - `llmMetadata`, `generatedAt`
- [ ] Indexes: `{ sprintId, executionId }`, `{ sprintId, priority }`, `{ type }`
- [ ] Statics: `getForSprint(sprintId, filters)`, `getLatest(sprintId)` (mirror IssueRisk)

### Done Criteria
✅ Model defined with generic-recommendation + full-traceability fields
✅ `inferred` flag present (grounding)
✅ Indexes for common queries

---

## Phase 4.2: Recommendation Context Builder (20 min)

### File to Create
`src/utils/recommendation-context-builder.js`

### Tasks
- [ ] `build(sprintId, { priorities = ['P1','P2'] })` → one rich context object:
  - Sprint metadata: goal, timeline, **repos with roles**, progress (from
    `SprintRisk.sprintContext`)
  - `SprintRisk`: `topThreat`, `overallRiskLevel`, `sprintRisks[]`, `summary`
  - The prioritized risks to address (default P1+P2), each **enriched**:
    - risk fields (primary riskType, severity, deliveryImpact, reasoning, priority,
      `supportingDriftIds`)
    - joined `CurrentState`: labels, state, prDetails (review/CI/mergeable), githubUrl
    - **repo role** from `Sprint.repos[]` (the skill signal)
  - `teamUsernames` (from `Sprint.teamMembers`) — passed through for the name guard
- [ ] Handle gracefully: no SprintRisk (throw clear "run Stage 3 first"), no P1/P2
  risks (return empty-context signal so the stage can no-op), missing CurrentState.

### Done Criteria
✅ Assembles sprint-wide decision context in one object
✅ Each risk enriched with repo role + entity state (enables skill-based recs)
✅ Surfaces `supportingDriftIds` for downstream traceability resolution
✅ First-run / missing-data handled

### Quick Test
```javascript
const ctx = await new RecommendationContextBuilder().build('test_sprint_1');
console.log(ctx.risksToAddress.length, ctx.risksToAddress[0].repoRole, ctx.topThreat);
```

---

## Phase 4.3: LLM Recommendation Method (20 min)

### File to Update
`src/services/llm-service.js` (add method + prompt builder; reuse `_callLLM`)

### Tasks
- [ ] `generateRecommendations(context)` — smart model, one call, returns
  `{ recommendations[], llmMetadata }`
- [ ] `_buildRecommendationPrompt(context)`:
  - Hard rules: **GENERIC only** — roles/skills, never names; give the TPM criteria
  - Feed sprint goal, health, topThreat, and each enriched risk (repo role, entity
    state, deliveryImpact, `riskId`, `driftId`s)
  - Require each rec to cite `addressesRiskIds` (the `riskId`s above) — traceability
  - Ask for the `type` enum, `urgency`, `expectedImpact`, `suggestedCriteria`,
    `reasoning`, `rationale`, `confidence`
  - Good vs bad examples ("reviewer with frontend expertise" ✅ / "assign to alice" ❌)
- [ ] Same JSON-object response format + graceful error return as the other methods

### Done Criteria
✅ Single smart-model call over all target risks
✅ Prompt enforces generic output and mandatory risk citation
✅ Reuses retry/backoff/token tracking; failure returns empty list, not throw

---

## Phase 4.4: Stage 4 Orchestrator (25 min)

### File to Create
`src/stages/stage4-recommendations.js` (class `Stage4Recommendations`)

### Tasks
- [ ] `execute(sprintId, { executionId, priorities })`
- [ ] Build context (4.2). If no P1/P2 risks → log + return "no recommendations needed"
- [ ] Single LLM call (4.3)
- [ ] `_validateRecommendations(recs, validRiskIds, teamUsernames)`:
  - coerce `type`/`urgency`/`priority`/`confidence`
  - keep only `addressesRiskIds` that exist; **`inferred: true`** if none remain
  - **name guard**: strip/replace `@mentions` and any `teamUsernames`; log when hit
- [ ] `_resolveSupportingDriftIds(rec, issueRisksById)` — union of cited risks'
  `supportingDriftIds` (full backtrack, one hop)
- [ ] Inherit `priority` from the highest-priority risk each rec addresses
- [ ] Persist `Recommendation` docs (idempotent per `executionId`)
- [ ] Metrics: recs generated, P1/P2 counts, `inferredCount`, nameGuardHits, tokens
- [ ] Per-recommendation resilience; execution logging like Stage 3

### Done Criteria
✅ Generic recs generated for all target risks, one holistic call
✅ Every rec cites ≥1 real risk OR is flagged `inferred`
✅ `supportingDriftIds` resolved onto each rec (recommendation → risk → drift)
✅ No person names survive the guard
✅ Idempotent per executionId; errors isolated + logged

### Quick Test
```javascript
const r = await new Stage4Recommendations().execute('test_sprint_1', { executionId: 'e1' });
// Expect: dependency_block P1 → an unblock/coordination rec citing #999's riskId,
// supportingDriftIds populated, inferred=false, zero name-guard hits.
```

---

## Phase 4.5: API Routes (15 min)

### File to Update
`src/routes/api.js`

### Tasks
- [ ] `POST /api/sprints/:id/generate-recommendations` — run Stage 4
- [ ] `GET /api/sprints/:id/recommendations` — filters: `priority`, `urgency`, `type`
- [ ] `GET /api/sprints/:id/recommendations/summary` — counts by priority/urgency/type,
  avg confidence, inferred count
- [ ] Add endpoints to the API index route; input validation + error handling

### Done Criteria
✅ Can trigger Stage 4 and retrieve/filter recommendations + summary
✅ Proper 404 ("run Stage 3 first") and error responses

### Quick Test
```bash
curl -X POST http://localhost:3000/api/sprints/test_sprint_1/generate-recommendations
curl "http://localhost:3000/api/sprints/test_sprint_1/recommendations?priority=P1"
curl http://localhost:3000/api/sprints/test_sprint_1/recommendations/summary
```

---

## Phase 4.6: Testing (20 min)

### Files to Create
- `scripts/test-stage4-orchestrator.js` (offline pure methods —
  `_validateRecommendations`, name guard, `_resolveSupportingDriftIds`,
  priority inheritance, inferred flagging)
- `scripts/test-stage4-integration.js` (in-memory Mongo + stubbed LLM, end-to-end)
- Real-data scripts mirroring Stage 3: extend `inspect`/`run` or add
  `run-stage4-real.js` (real DB + real LLM, cautious — one call)

### Tasks
- [ ] Offline unit tests for every pure method (mirror Stage 3 suites, all offline)
- [ ] Integration (stubbed LLM): seed a SprintRisk + IssueRisks, run Stage 4, verify:
  - recs persisted, priority inherited, `supportingDriftIds` resolved
  - a rec citing no valid risk is flagged `inferred`
  - a stubbed rec containing a team username is scrubbed by the name guard
- [ ] `npm run test:stage4` (chain all offline + integration)
- [ ] Real-data smoke on `test_sprint_1` after `run:stage3` (one real LLM call)

### Done Criteria
✅ Offline unit tests green
✅ Integration runs end-to-end (stubbed LLM, in-memory Mongo)
✅ Traceability verified (recommendation → risk → drift)
✅ Name guard verified; generic output enforced
✅ Idempotent across re-runs

---

## Stage 4 Complete Checklist

### Functionality
- [x] Sprint-level holistic recommendation generation (single call)
- [x] Generic, role/skill-based actions (no person names)
- [x] Each rec references specific issue(s) as reason/context
- [x] Priority (P1/P2/P3) inherited from addressed risks; urgency set
- [x] Expected impact + reasoning + rationale on every rec
- [x] API endpoints functional

### Data Quality
- [x] Every rec cites ≥1 real risk OR is flagged `inferred` (grounding)
- [x] `supportingDriftIds` resolved onto each rec (full backtrack)
- [x] Name guard removes `@mentions` / team usernames
- [x] LLM output validated; `type`/`urgency`/`priority` coerced to enums

### Testing
- [x] Works with real Stage 3 data (`test_sprint_1`) — verified end-to-end, real LLM
- [x] Handles no-P1/P2 (healthy sprint) gracefully (`context.empty` no-op path)
- [x] Handles LLM failure gracefully (empty list, logged)
- [x] Idempotent; integration test passes (5/5)

---

## Decisions locked (2026-07-19)

1. **Target scope: P1 + P2.** These are the risks worth acting on. P3 is exposed via
   an optional `includeP3` param (default false) but not generated by default — keeps
   the output focused on what a TPM should act on now.
2. **No day-over-day status for recs (deferred).** Stage 2/3 reconcile
   new/continuing/resolved; Stage 4 does not, for now. If Stage 5 needs "what's new
   today," add `previousRecommendationId` + status reconciliation then. The
   recommendation model should leave room (nullable `previousRecommendationId`) but
   the pipeline won't populate it yet.
3. **`type` enum kept as-is** (`reassign_review`, etc.). The enum is an internal
   category; the user-facing **action text stays generic** ("route to a reviewer with
   frontend expertise"). The name guard (4.4) enforces genericness on the text, not
   the enum label.
