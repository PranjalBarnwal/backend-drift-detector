const Sprint = require('../models/Sprint');
const IssueDrift = require('../models/IssueDrift');
const IssueRisk = require('../models/IssueRisk');
const ExecutionLog = require('../models/ExecutionLog');
const RiskContextBuilder = require('../utils/risk-context-builder');
const LLMService = require('../services/llm-service');
const logger = require('../utils/logger');

// Valid risk types (must match IssueRisk schema enum). 5 orthogonal values.
const VALID_RISK_TYPES = [
  'delivery_delay',
  'dependency_block',
  'capacity',
  'quality',
  'scope',
];

const SEVERITY_RANK = { none: 0, low: 1, medium: 2, high: 3 };

// Tie-break rank for choosing the primary risk when severity + confidence tie.
// A blocked dependency is the most sprint-threatening; scope creep the least acute.
const RISK_TYPE_RANK = {
  dependency_block: 5,
  delivery_delay: 4,
  quality: 3,
  capacity: 2,
  scope: 1,
};

// Minimum confidence for an LLM risk to be accepted.
const MIN_LLM_CONFIDENCE = 0.5;

// Drift types that, when present on an entity, should normally produce a
// dependency_block risk. Used by the flag-only audit (no fabrication).
const DEPENDENCY_DRIFT_TYPES = new Set([
  'blocked',
  'cross_repo_coordination_issue',
]);

/**
 * Stage 3: Issue/PR Risk Assessment (issue-level)
 *
 * For each drifted entity in a sprint:
 *   1. Build risk context (all drifts + state + comments + sprint + previous risk)
 *   2. Pure-LLM holistic risk assessment (cheap model) → risks[]
 *   3. Validate (drop unsupported/unknown risks, clamp confidence)
 *   4. Select exactly one primary risk deterministically
 *   5. Flag-only audit: missing dependency_block risk despite blocked/cross-repo drift
 *   6. Compute day-over-day riskStatus (per-ticket, tracks primary)
 *   7. Persist one IssueRisk record
 *
 * Sprint-level aggregation + prioritization is Phase 3.4 (separate stage file).
 */
class Stage3RiskAssessment {
  constructor() {
    this.contextBuilder = new RiskContextBuilder();
    this.llmService = null; // Lazy: only construct if OPENAI_API_KEY present
    this.tokensUsed = 0;
    this.llmCalls = 0;
  }

  /**
   * Get (or lazily construct) the LLM service. Returns null if OpenAI is not
   * configured — risk selection is pure-LLM, so with no LLM an entity produces
   * no risks (the pipeline still runs and logs, useful for wiring tests).
   */
  _getLLM() {
    if (this.llmService) return this.llmService;
    if (!process.env.OPENAI_API_KEY) {
      logger.warn('[Stage 3] OPENAI_API_KEY not set — no risks will be produced (pure-LLM)');
      return null;
    }
    this.llmService = new LLMService();
    return this.llmService;
  }

  /**
   * Main execution: assess risk for every drifted entity in a sprint.
   */
  async execute(sprintId, options = {}) {
    const executionId = options.executionId || `exec_${Date.now()}`;
    const startTime = new Date();
    logger.info(`[Stage 3] Starting risk assessment for sprint: ${sprintId} (exec: ${executionId})`);

    await this._log({
      executionId, sprintId, stage: 'stage3_risk_assessment',
      phase: 'issue_risk', status: 'started', startTime,
    });

    try {
      const sprint = await Sprint.findOne({ sprintId });
      if (!sprint) {
        throw new Error(`Sprint ${sprintId} not found`);
      }

      // Only entities that actually drifted get a risk assessment.
      const allDrifts = await IssueDrift.find({ sprintId }).sort({ detectedAt: -1 });
      const driftedEntities = this._latestDriftPerEntity(allDrifts)
        .filter((d) => Array.isArray(d.drifts) && d.drifts.some((x) => x.driftStatus !== 'resolved'));

      logger.info(`[Stage 3] ${driftedEntities.length} drifted entities to assess...`);

      let successCount = 0;
      let failureCount = 0;
      let risksFound = 0;
      let auditFlags = 0;

      for (const issueDrift of driftedEntities) {
        const entityId = `${issueDrift.repoOwner}/${issueDrift.repoName}#${issueDrift.entityNumber}`;
        try {
          const issueRisk = await this.assessEntityRisk(issueDrift, sprint, executionId);
          if (issueRisk.risks.length > 0) risksFound++;
          if (issueRisk.llmMetadata?.missingDependencyRiskFlag) auditFlags++;
          successCount++;
        } catch (error) {
          logger.error(`[Stage 3] Failed on ${entityId}: ${error.message}`);
          failureCount++;
        }
      }

      const endTime = new Date();
      const durationMs = endTime - startTime;
      logger.info(
        `[Stage 3] Issue-level risk assessment complete: ${successCount} ok, ${failureCount} failed, ` +
        `${risksFound} entities with risk, ${auditFlags} dependency-audit flags (${durationMs}ms)`
      );

      await this._log({
        executionId, sprintId, stage: 'stage3_risk_assessment',
        phase: 'issue_risk', status: failureCount > 0 ? 'warning' : 'success',
        startTime, endTime, durationMs,
        metrics: {
          itemsProcessed: driftedEntities.length,
          llmCalls: this.llmCalls,
          totalTokens: this.tokensUsed,
        },
        metadata: { auditFlags },
      });

      return {
        success: true,
        sprintId,
        executionId,
        entitiesProcessed: driftedEntities.length,
        successCount,
        failureCount,
        entitiesWithRisk: risksFound,
        dependencyAuditFlags: auditFlags,
        totalTokens: this.tokensUsed,
        durationMs,
      };
    } catch (error) {
      logger.error(`[Stage 3] Execution failed: ${error.message}`);
      await this._log({
        executionId, sprintId, stage: 'stage3_risk_assessment',
        phase: 'issue_risk', status: 'failed', startTime,
        endTime: new Date(), error: error.message,
      });
      throw error;
    }
  }

  /**
   * Assess risk for a single entity and persist one IssueRisk record.
   */
  async assessEntityRisk(issueDrift, sprint, executionId) {
    // 1. Build context (previous risk fetched inside)
    const context = await this.contextBuilder.build(issueDrift, sprint);

    // 2. Pure-LLM holistic risk assessment
    let llmResult = { risks: [], reasoning: '', llmMetadata: {} };
    const llm = this._getLLM();
    if (llm) {
      llmResult = await llm.assessIssueRisk(context);
      this.llmCalls++;
      this.tokensUsed += llmResult.llmMetadata?.tokensUsed || 0;
    }

    // 3. Validate LLM risks (drop unsupported/unknown, clamp confidence).
    // Cite against the context's drifts — they carry the synthesized driftIds
    // the LLM was actually shown (raw issueDrift sub-drifts have none).
    const validDriftIds = new Set((context.drifts || []).map((d) => d.driftId).filter(Boolean));
    const validated = this._validateRisks(llmResult.risks, validDriftIds);

    // 4. Select exactly one primary risk deterministically
    const risks = this._selectPrimary(validated);

    // 5. Flag-only audit — did a structural dependency signal get dropped?
    const missingDependencyRiskFlag = this._auditDependencyRisk(issueDrift.drifts || [], risks);
    if (missingDependencyRiskFlag) {
      logger.warn(
        `[Stage 3] ${issueDrift.repoOwner}/${issueDrift.repoName}#${issueDrift.entityNumber}: ` +
        `blocked/cross-repo drift present but no dependency_block risk produced (flagged, not fabricated)`
      );
    }

    // 6. Compute day-over-day status (per-ticket, tracks the primary risk)
    const previousRisk = context.previousRisk;
    const riskStatus = this._computeRiskStatus(risks, previousRisk);

    // 7. Persist
    const riskId = `risk_${issueDrift.sprintId}_${issueDrift.repoOwner}_${issueDrift.repoName}_${issueDrift.entityNumber}_${executionId}`;
    const doc = new IssueRisk({
      riskId,
      sprintId: issueDrift.sprintId,
      executionId,
      repoOwner: issueDrift.repoOwner,
      repoName: issueDrift.repoName,
      entityType: issueDrift.entityType,
      entityNumber: issueDrift.entityNumber,
      entityTitle: issueDrift.entityTitle,
      risks,
      riskStatus,
      detectedAt: new Date(),
      llmMetadata: {
        ...(llmResult.llmMetadata || {}),
        missingDependencyRiskFlag,
      },
      previousRiskId: previousRisk ? previousRisk.riskId : undefined,
    });

    await doc.save();
    return doc;
  }

  /**
   * Keep only the most recent IssueDrift per entity (allDrifts is pre-sorted
   * detectedAt desc, so the first seen per key wins).
   */
  _latestDriftPerEntity(allDrifts) {
    const seen = new Map();
    for (const d of allDrifts) {
      const key = `${d.repoOwner}/${d.repoName}/${d.entityType}/${d.entityNumber}`;
      if (!seen.has(key)) seen.set(key, d);
    }
    return Array.from(seen.values());
  }

  /**
   * Validate LLM-produced risks before trusting them. Drops risks that:
   *   - use an unknown riskType
   *   - cite no supporting drift that actually exists on the entity
   *   - fall below the confidence floor
   * Returns cleaned risk objects shaped for the IssueRisk schema.
   */
  _validateRisks(llmRisks, validDriftIds) {
    if (!Array.isArray(llmRisks)) return [];

    return llmRisks
      .filter((r) => {
        if (!VALID_RISK_TYPES.includes(r.riskType)) {
          logger.debug(`[Stage 3] Discarding risk with unknown type: ${r.riskType}`);
          return false;
        }
        // Traceability is non-negotiable: at least one cited drift must exist.
        const cited = Array.isArray(r.supportingDriftIds) ? r.supportingDriftIds : [];
        const hasValidCitation = validDriftIds.size === 0
          ? cited.length > 0 // no ids to match against (e.g. test) — accept any citation
          : cited.some((id) => validDriftIds.has(id));
        if (!hasValidCitation) {
          logger.debug(`[Stage 3] Discarding ${r.riskType} risk: no valid supporting driftId cited`);
          return false;
        }
        const conf = this._clamp(r.confidence, 0, 1, 0);
        if (conf < MIN_LLM_CONFIDENCE) {
          logger.debug(`[Stage 3] Discarding low-confidence ${r.riskType} (${conf})`);
          return false;
        }
        return true;
      })
      .map((r) => {
        const cited = Array.isArray(r.supportingDriftIds) ? r.supportingDriftIds : [];
        // Keep only citations that exist (when we have ids to check against).
        const supportingDriftIds = validDriftIds.size === 0
          ? cited
          : cited.filter((id) => validDriftIds.has(id));
        return {
          riskType: r.riskType,
          severity: ['high', 'medium', 'low'].includes(r.severity) ? r.severity : 'low',
          confidence: this._clamp(r.confidence, 0, 1, 0.5),
          deliveryImpact: r.deliveryImpact || 'Delivery impact not specified',
          reasoning: r.reasoning || 'LLM-assessed risk',
          supportingDriftIds,
          affectedEntities: Array.isArray(r.affectedEntities) ? r.affectedEntities : [],
          affectedRepos: Array.isArray(r.affectedRepos) ? r.affectedRepos : [],
          isPrimary: false, // (re)assigned by _selectPrimary
        };
      });
  }

  /**
   * Enforce exactly one isPrimary risk. The LLM proposes one, but we decide
   * deterministically so "the bold one" is never arbitrary:
   *   highest severity → highest confidence → riskType rank.
   * Returns the same array with isPrimary flags corrected.
   */
  _selectPrimary(risks) {
    if (!Array.isArray(risks) || risks.length === 0) return [];

    let best = null;
    for (const r of risks) {
      r.isPrimary = false;
      if (!best) { best = r; continue; }
      const sev = SEVERITY_RANK[r.severity] - SEVERITY_RANK[best.severity];
      if (sev > 0) { best = r; continue; }
      if (sev < 0) continue;
      const conf = (r.confidence || 0) - (best.confidence || 0);
      if (conf > 0) { best = r; continue; }
      if (conf < 0) continue;
      if ((RISK_TYPE_RANK[r.riskType] || 0) > (RISK_TYPE_RANK[best.riskType] || 0)) best = r;
    }
    if (best) best.isPrimary = true;
    return risks;
  }

  /**
   * Flag-only audit (pure-LLM safety net). Returns true when the entity has a
   * blocked/cross_repo_coordination_issue drift but the produced risks contain
   * no dependency_block risk — i.e. a structural signal the LLM may have dropped.
   * Nothing is fabricated; the caller records the flag + logs a warning.
   */
  _auditDependencyRisk(drifts, risks) {
    const hasDependencyDrift = (drifts || []).some(
      (d) => DEPENDENCY_DRIFT_TYPES.has(d.driftType) && d.driftStatus !== 'resolved'
    );
    if (!hasDependencyDrift) return false;
    const hasDependencyRisk = (risks || []).some((r) => r.riskType === 'dependency_block');
    return !hasDependencyRisk;
  }

  /**
   * Compute the entity's day-over-day riskStatus by comparing the PRIMARY risk
   * against the previous execution's risk for the same entity (per-ticket).
   *   - no risks today, but a risk existed yesterday → resolved
   *   - no previous risk → new
   *   - primary severity higher than before → escalated
   *   - otherwise → continuing
   */
  _computeRiskStatus(risks, previousRisk) {
    const primary = (risks || []).find((r) => r.isPrimary);

    // No active risk today
    if (!primary) {
      return previousRisk && (previousRisk.risks || []).length > 0 ? 'resolved' : 'new';
    }

    if (!previousRisk) return 'new';

    const prevPrimary = (previousRisk.risks || []).find((r) => r.isPrimary)
      || (previousRisk.risks || [])[0];
    if (!prevPrimary) return 'new';

    return SEVERITY_RANK[primary.severity] > SEVERITY_RANK[prevPrimary.severity]
      ? 'escalated'
      : 'continuing';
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
      logger.error(`[Stage 3] Failed to write execution log: ${err.message}`);
    }
  }
}

module.exports = Stage3RiskAssessment;
