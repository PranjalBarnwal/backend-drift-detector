const Sprint = require('../models/Sprint');
const CurrentState = require('../models/CurrentState');
const IssueDrift = require('../models/IssueDrift');
const ExecutionLog = require('../models/ExecutionLog');
const EntityContextBuilder = require('../utils/entity-context-builder');
const detectors = require('../utils/drift-detectors');
const LLMService = require('../services/llm-service');
const logger = require('../utils/logger');

// Valid drift types (must match IssueDrift schema enum)
const VALID_DRIFT_TYPES = [
  'review_delay',
  'stale_work',
  'blocked',
  'cross_repo_coordination_issue',
  'unassigned_work',
  'ci_failure',
];

const SEVERITY_RANK = { none: 0, low: 1, medium: 2, high: 3 };

// Minimum confidence for an LLM-only drift to be accepted.
const MIN_LLM_CONFIDENCE = 0.6;

// Drift types owned by deterministic threshold checks. If the deterministic
// detector stayed silent for one of these, we trust that silence and discard
// any LLM-invented drift of the same type (the LLM can't out-vote a clear
// threshold computation). LLM remains authoritative for judgment types like
// "blocked" and "cross_repo_coordination_issue".
const DETERMINISTIC_OWNED_TYPES = new Set([
  'review_delay',
  'stale_work',
  'unassigned_work',
  'ci_failure',
]);

/**
 * Stage 2: Issue/PR Drift Detection (issue-level)
 *
 * For each entity in a sprint:
 *   1. Build context (comments + previous drift)
 *   2. Run deterministic detectors
 *   3. Run LLM comment analysis
 *   4. Merge + validate (discard unsupported LLM claims)
 *   5. Compute day-over-day driftStatus
 *   6. Persist one IssueDrift record
 *
 * Sprint-level aggregation is handled separately (Phase 2.5).
 */
class Stage2DriftDetection {
  constructor() {
    this.contextBuilder = new EntityContextBuilder();
    this.llmService = null; // Lazy: only construct if OPENAI_API_KEY present
    this.tokensUsed = 0;
    this.llmCalls = 0;
  }

  /**
   * Get (or lazily construct) the LLM service.
   * Returns null if OpenAI is not configured, so the pipeline can run
   * deterministic-only (useful for testing without an API key).
   */
  _getLLM() {
    if (this.llmService) return this.llmService;
    if (!process.env.OPENAI_API_KEY) {
      logger.warn('[Stage 2] OPENAI_API_KEY not set — running deterministic-only');
      return null;
    }
    this.llmService = new LLMService();
    return this.llmService;
  }

  /**
   * Main execution: detect drift for every entity in a sprint.
   */
  async execute(sprintId, options = {}) {
    const executionId = options.executionId || `exec_${Date.now()}`;
    const startTime = new Date();
    logger.info(`[Stage 2] Starting drift detection for sprint: ${sprintId} (exec: ${executionId})`);

    await this._log({
      executionId, sprintId, stage: 'stage2_drift_detection',
      phase: 'issue_detection', status: 'started', startTime,
    });

    try {
      const sprint = await Sprint.findOne({ sprintId });
      if (!sprint) {
        throw new Error(`Sprint ${sprintId} not found`);
      }

      const entities = await CurrentState.find({ sprintId });
      logger.info(`[Stage 2] Processing ${entities.length} entities...`);

      const results = [];
      let successCount = 0;
      let failureCount = 0;
      let driftsFound = 0;

      for (const entity of entities) {
        const entityId = `${entity.repoOwner}/${entity.repoName}#${entity.entityNumber}`;
        try {
          const issueDrift = await this.detectEntityDrift(entity, sprint, executionId);
          results.push(issueDrift);
          if (issueDrift.drifts.length > 0) driftsFound++;
          successCount++;
        } catch (error) {
          logger.error(`[Stage 2] Failed on ${entityId}: ${error.message}`);
          failureCount++;
        }
      }

      const endTime = new Date();
      const durationMs = endTime - startTime;
      logger.info(
        `[Stage 2] Issue-level detection complete: ${successCount} ok, ${failureCount} failed, ` +
        `${driftsFound} entities with drift (${durationMs}ms)`
      );

      await this._log({
        executionId, sprintId, stage: 'stage2_drift_detection',
        phase: 'issue_detection', status: failureCount > 0 ? 'warning' : 'success',
        startTime, endTime, durationMs,
        metrics: {
          itemsProcessed: entities.length,
          llmCalls: this.llmCalls,
          totalTokens: this.tokensUsed,
        },
      });

      return {
        success: true,
        sprintId,
        executionId,
        entitiesProcessed: entities.length,
        successCount,
        failureCount,
        entitiesWithDrift: driftsFound,
        totalTokens: this.tokensUsed,
        durationMs,
      };
    } catch (error) {
      logger.error(`[Stage 2] Execution failed: ${error.message}`);
      await this._log({
        executionId, sprintId, stage: 'stage2_drift_detection',
        phase: 'issue_detection', status: 'failed', startTime,
        endTime: new Date(), error: error.message,
      });
      throw error;
    }
  }

  /**
   * Detect drift for a single entity and persist one IssueDrift record.
   */
  async detectEntityDrift(entity, sprint, executionId) {
    // 1. Build context
    const { comments, previousDrift } = await this.contextBuilder.build(entity);

    // 2. Deterministic detectors (authoritative, confidence 1.0 / 0.85)
    const deterministicDrifts = detectors.runAllChecks(entity, sprint.teamStandards);

    // 3. LLM analysis (optional)
    let llmResult = { drifts: [], reasoning: '', confidence: 0, llmMetadata: {} };
    const llm = this._getLLM();
    if (llm) {
      llmResult = await llm.analyzeComments(
        entity, comments, sprint.teamStandards, previousDrift
      );
      this.llmCalls++;
      this.tokensUsed += llmResult.llmMetadata?.tokensUsed || 0;
    }

    // 4. Validate LLM drifts against available evidence, then merge
    const validatedLLM = this._validateLLMDrifts(llmResult.drifts, comments);
    const merged = this._mergeDrifts(deterministicDrifts, validatedLLM);

    // 5. Compute day-over-day status for each drift
    const withStatus = this._computeDriftStatus(merged, previousDrift);

    // 6. Persist
    const driftId = `drift_${entity.sprintId}_${entity.repoOwner}_${entity.repoName}_${entity.entityNumber}_${executionId}`;
    const doc = new IssueDrift({
      driftId,
      sprintId: entity.sprintId,
      executionId,
      repoOwner: entity.repoOwner,
      repoName: entity.repoName,
      entityType: entity.entityType,
      entityNumber: entity.entityNumber,
      entityTitle: entity.title,
      drifts: withStatus,
      detectedAt: new Date(),
      llmAnalysis: llmResult.llmMetadata,
      previousDriftId: previousDrift ? previousDrift.driftId : undefined,
    });

    await doc.save();
    return doc;
  }

  /**
   * Validate LLM-produced drifts before trusting them.
   * Discards claims that can't be supported by the evidence we actually have.
   * Returns cleaned drift objects shaped for the IssueDrift schema.
   */
  _validateLLMDrifts(llmDrifts, comments) {
    if (!Array.isArray(llmDrifts)) return [];
    const hasComments = comments.length > 0;

    return llmDrifts
      .filter((d) => {
        // Drift type must be recognized
        if (!VALID_DRIFT_TYPES.includes(d.driftType)) {
          logger.debug(`[Stage 2] Discarding LLM drift with unknown type: ${d.driftType}`);
          return false;
        }
        // A "blocked" claim requires textual evidence; with zero comments it's unsupportable
        if (d.driftType === 'blocked' && !hasComments) {
          logger.debug('[Stage 2] Discarding "blocked" drift: no comments to support it');
          return false;
        }
        // Confidence floor: discard weak/speculative LLM drifts
        const conf = this._clamp(d.confidence, 0, 1, 0);
        if (conf < MIN_LLM_CONFIDENCE) {
          logger.debug(`[Stage 2] Discarding low-confidence LLM ${d.driftType} (${conf})`);
          return false;
        }
        return true;
      })
      .map((d) => {
        // Map cited comment labels ("C1", "C2") to real comment evidence.
        const evidence = [];
        const citedIds = Array.isArray(d.evidenceCommentIds) ? d.evidenceCommentIds : [];
        citedIds.forEach((cid) => {
          const match = this._resolveCommentRef(cid, comments);
          if (match) {
            evidence.push({
              type: 'comment',
              source: 'comment_id',
              text: match.body,
              author: match.user?.login,
              timestamp: match.created_at,
            });
          }
        });

        return {
          driftType: d.driftType,
          severity: ['high', 'medium', 'low'].includes(d.severity) ? d.severity : 'low',
          confidence: this._clamp(d.confidence, 0, 1, 0.5),
          reasoning: d.reasoning || 'LLM-detected drift',
          crossRepoImpact: !!(d.affectedRepos && d.affectedRepos.length),
          affectedRepos: Array.isArray(d.affectedRepos) ? d.affectedRepos : [],
          evidence,
          _source: 'llm', // internal marker, stripped before save is fine (schema ignores)
        };
      });
  }

  /**
   * Merge deterministic + validated LLM drifts.
   * Deterministic drifts are authoritative; if both detected the same type,
   * the deterministic one wins and the LLM duplicate is dropped.
   */
  _mergeDrifts(deterministicDrifts, llmDrifts) {
    const byType = new Map();

    deterministicDrifts.forEach((d) => {
      byType.set(d.driftType, { ...d, _source: 'deterministic' });
    });

    llmDrifts.forEach((d) => {
      if (byType.has(d.driftType)) {
        // Deterministic already covers this type — keep the deterministic one
        return;
      }
      // Deterministic-silence override: for threshold-owned types, a silent
      // deterministic detector means the threshold was NOT exceeded. Trust that
      // over an LLM guess of the same type.
      if (DETERMINISTIC_OWNED_TYPES.has(d.driftType)) {
        logger.debug(
          `[Stage 2] Discarding LLM ${d.driftType}: deterministic detector stayed silent (threshold not exceeded)`
        );
        return;
      }
      byType.set(d.driftType, d);
    });

    return Array.from(byType.values());
  }

  /**
   * Compute driftStatus (new/continuing/escalated) for each drift by comparing
   * against the previous day's drift record for the same entity.
   *
   * Also emits "resolved" entries for drift types present yesterday but gone
   * today, so recovery is visible rather than silently disappearing. Resolved
   * drifts are excluded from the overallSeverity rollup (see IssueDrift model),
   * so surfacing them does not falsely raise the alarm level.
   */
  _computeDriftStatus(drifts, previousDrift) {
    const prevByType = new Map();
    if (previousDrift && Array.isArray(previousDrift.drifts)) {
      previousDrift.drifts.forEach((pd) => prevByType.set(pd.driftType, pd));
    }

    const todayTypes = new Set();
    const withStatus = drifts.map((d) => {
      todayTypes.add(d.driftType);
      let driftStatus = 'new';
      const prev = prevByType.get(d.driftType);
      if (prev) {
        driftStatus =
          SEVERITY_RANK[d.severity] > SEVERITY_RANK[prev.severity]
            ? 'escalated'
            : 'continuing';
      }
      // Strip internal marker; return schema-shaped object
      const { _source, ...clean } = d;
      return { ...clean, driftStatus };
    });

    // Emit resolved drifts: present yesterday, absent today.
    prevByType.forEach((prev, type) => {
      if (!todayTypes.has(type)) {
        withStatus.push({
          driftType: type,
          severity: prev.severity,
          driftStatus: 'resolved',
          confidence: 1.0,
          reasoning: `Previously detected ${type} is no longer present — resolved since last analysis.`,
          crossRepoImpact: false,
          affectedRepos: [],
          evidence: [],
        });
      }
    });

    return withStatus;
  }

  /**
   * Resolve a comment reference from the LLM to an actual comment.
   * The prompt labels comments as "C1", "C2", ... (1-based), so a citation
   * like "C1" maps to comments[0]. Also tolerates a bare index (1 or "1")
   * and a direct eventId match as fallbacks.
   */
  _resolveCommentRef(ref, comments) {
    if (ref == null) return null;
    const str = String(ref).trim();

    // "C1" / "c2" style label
    const labelMatch = str.match(/^c\s*(\d+)$/i);
    if (labelMatch) {
      return comments[parseInt(labelMatch[1], 10) - 1] || null;
    }

    // Bare 1-based index
    if (/^\d+$/.test(str)) {
      const byIndex = comments[parseInt(str, 10) - 1];
      if (byIndex) return byIndex;
    }

    // Direct / suffix eventId match
    return comments.find((c) => c.id === ref || String(c.id).endsWith(str)) || null;
  }

  _clamp(value, min, max, fallback) {
    const n = Number(value);
    if (Number.isNaN(n)) return fallback;
    return Math.min(max, Math.max(min, n));
  }

  async _log(logData) {
    try {
      await new ExecutionLog(logData).save();
    } catch (err) {
      logger.error(`[Stage 2] Failed to write execution log: ${err.message}`);
    }
  }
}

module.exports = Stage2DriftDetection;
