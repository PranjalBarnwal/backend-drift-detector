const Sprint = require('../models/Sprint');
const IssueRisk = require('../models/IssueRisk');
const Recommendation = require('../models/Recommendation');
const ExecutionLog = require('../models/ExecutionLog');
const RecommendationContextBuilder = require('../utils/recommendation-context-builder');
const LLMService = require('../services/llm-service');
const logger = require('../utils/logger');

const VALID_TYPES = [
  'expedite_review',
  'reassign_review',
  'assign_work',
  'unblock_dependency',
  'schedule_coordination',
  'escalate_blocker',
  'investigate_ci',
  'descope_work',
  'expedite_merge',
  'monitor',
];
const VALID_URGENCY = ['immediate', 'soon', 'monitor'];
const VALID_PRIORITIES = ['P1', 'P2', 'P3'];
const PRIORITY_RANK = { P1: 1, P2: 2, P3: 3 };

/**
 * Stage 4: Recommendation Engine
 *
 * Transforms prioritized delivery risks (Stage 3) into GENERIC, actionable
 * recommendations. Sprint-level, one holistic LLM call. Each recommendation is:
 *   - generic (role/skill-based, no person names — enforced by a name guard)
 *   - grounded (cites real risks, or is flagged `inferred`)
 *   - fully traceable (recommendation → risk → drift, resolved onto the rec)
 *
 * Idempotent per executionId (re-running overwrites the current execution).
 */
class Stage4Recommendations {
  constructor() {
    this.contextBuilder = new RecommendationContextBuilder();
    this.llmService = null;
    this.tokensUsed = 0;
    this.llmCalls = 0;
  }

  _getLLM() {
    if (this.llmService) return this.llmService;
    if (!process.env.OPENAI_API_KEY) {
      logger.warn('[Stage 4] OPENAI_API_KEY not set — no recommendations generated');
      return null;
    }
    this.llmService = new LLMService();
    return this.llmService;
  }

  /**
   * Generate recommendations for a sprint.
   *
   * @param {string} sprintId
   * @param {Object} [options]
   * @param {string} [options.executionId]
   * @param {string[]} [options.priorities] - which risk priorities to address (default P1+P2)
   * @param {boolean} [options.includeP3] - convenience: add P3 to the default set
   */
  async execute(sprintId, options = {}) {
    const executionId = options.executionId || `exec_${Date.now()}`;
    const priorities = options.priorities || (options.includeP3 ? ['P1', 'P2', 'P3'] : ['P1', 'P2']);
    const startTime = new Date();
    logger.info(`[Stage 4] Starting recommendations for sprint: ${sprintId} (exec: ${executionId})`);

    await this._log({
      executionId, sprintId, stage: 'stage4_recommendations',
      phase: 'recommendation_generation', status: 'started', startTime,
    });

    try {
      // 1. Build sprint-wide decision context (joins risks → state + repo role)
      const context = await this.contextBuilder.build(sprintId, { priorities });

      // 2. Nothing at target priority → healthy, no recs needed (not an error)
      if (context.empty) {
        logger.info(`[Stage 4] No ${priorities.join('+')} risks to address — no recommendations needed`);
        const endTime = new Date();
        await this._log({
          executionId, sprintId, stage: 'stage4_recommendations',
          phase: 'recommendation_generation', status: 'success',
          startTime, endTime, durationMs: endTime - startTime,
          metrics: { itemsProcessed: 0, llmCalls: 0, totalTokens: 0 },
        });
        return {
          success: true, sprintId, executionId,
          recommendationsGenerated: 0, targetRisks: 0,
          inferredCount: 0, nameGuardHits: 0, totalTokens: 0,
          durationMs: endTime - startTime,
          message: 'No P1/P2 risks — no recommendations needed',
        };
      }

      // 3. Single holistic LLM call
      let llmResult = { recommendations: [], llmMetadata: {} };
      const llm = this._getLLM();
      if (llm) {
        llmResult = await llm.generateRecommendations(context);
        this.llmCalls++;
        this.tokensUsed += llmResult.llmMetadata?.tokensUsed || 0;
      }

      // 4. Validate + name-guard + resolve traceability
      const validRiskIds = new Set(context.risksToAddress.map((r) => r.riskId));
      const risksById = new Map(context.risksToAddress.map((r) => [r.riskId, r]));
      const teamUsernames = context.teamUsernames || [];

      let nameGuardHits = 0;
      let inferredCount = 0;

      const cleaned = this._validateRecommendations(llmResult.recommendations, validRiskIds, teamUsernames)
        .map((rec) => {
          if (rec._nameGuardHit) nameGuardHits++;
          if (rec.inferred) inferredCount++;
          // Resolve supporting drift ids from the cited risks (full backtrack).
          rec.supportingDriftIds = this._resolveSupportingDriftIds(rec, risksById);
          // Inherit priority + target entities from the cited risks.
          rec.priority = this._inheritPriority(rec, risksById);
          rec.targetEntities = this._buildTargetEntities(rec, risksById);
          delete rec._nameGuardHit;
          return rec;
        });

      // 5. Persist (idempotent per execution: clear this execution's recs first)
      await Recommendation.deleteMany({ sprintId, executionId });
      let saved = 0;
      for (const rec of cleaned) {
        const entityId = rec.title || rec.type;
        try {
          const recommendationId =
            `rec_${sprintId}_${executionId}_${saved + 1}`;
          const doc = new Recommendation({
            recommendationId,
            sprintId,
            executionId,
            ...rec,
            llmMetadata: llmResult.llmMetadata || {},
            generatedAt: new Date(),
          });
          await doc.save();
          saved++;
        } catch (err) {
          logger.error(`[Stage 4] Failed to save recommendation (${entityId}): ${err.message}`);
        }
      }

      const endTime = new Date();
      const durationMs = endTime - startTime;
      logger.info(
        `[Stage 4] Recommendations complete: ${saved} saved, ` +
        `${inferredCount} inferred, ${nameGuardHits} name-guard hits (${durationMs}ms)`
      );

      await this._log({
        executionId, sprintId, stage: 'stage4_recommendations',
        phase: 'recommendation_generation', status: 'success',
        startTime, endTime, durationMs,
        metrics: { itemsProcessed: context.risksToAddress.length, llmCalls: this.llmCalls, totalTokens: this.tokensUsed },
        metadata: { inferredCount, nameGuardHits },
      });

      return {
        success: true,
        sprintId,
        executionId,
        recommendationsGenerated: saved,
        targetRisks: context.risksToAddress.length,
        inferredCount,
        nameGuardHits,
        totalTokens: this.tokensUsed,
        durationMs,
      };
    } catch (error) {
      logger.error(`[Stage 4] Execution failed: ${error.message}`);
      await this._log({
        executionId, sprintId, stage: 'stage4_recommendations',
        phase: 'recommendation_generation', status: 'failed', startTime,
        endTime: new Date(), error: error.message,
      });
      throw error;
    }
  }

  /**
   * Validate LLM recommendations: coerce enums, keep only citations to risks that
   * exist (flag `inferred` if none remain), and scrub person names.
   */
  _validateRecommendations(recs, validRiskIds, teamUsernames) {
    if (!Array.isArray(recs)) return [];

    return recs
      .filter((r) => r && (r.action || r.title))
      .map((r) => {
        const cited = Array.isArray(r.addressesRiskIds) ? r.addressesRiskIds : [];
        const kept = validRiskIds.size === 0 ? cited : cited.filter((id) => validRiskIds.has(id));
        const inferred = kept.length === 0;

        // Name guard on every free-text field the LLM produced.
        const guard = this._scrubNames.bind(this);
        let hit = false;
        const scrub = (s) => {
          const { text, changed } = guard(s, teamUsernames);
          if (changed) hit = true;
          return text;
        };

        const action = scrub(r.action || '');
        const title = scrub(r.title || (action.slice(0, 76)));
        const expectedImpact = scrub(r.expectedImpact || '');
        const reasoning = scrub(r.reasoning || 'Generated from prioritized sprint risk');
        const suggestedCriteria = (Array.isArray(r.suggestedCriteria) ? r.suggestedCriteria : []).map(scrub);
        const rationale = {
          whyThisAction: scrub(r.rationale?.whyThisAction || ''),
          whySkills: scrub(r.rationale?.whySkills || ''),
          whyUrgent: scrub(r.rationale?.whyUrgent || ''),
        };

        return {
          type: VALID_TYPES.includes(r.type) ? r.type : 'monitor',
          title: (title || 'Recommendation').slice(0, 80),
          action: action || 'Review and address the associated risk.',
          urgency: VALID_URGENCY.includes(r.urgency) ? r.urgency : 'soon',
          expectedImpact: expectedImpact || 'Reduces the associated delivery risk.',
          suggestedCriteria,
          reasoning,
          rationale,
          addressesRiskIds: kept,
          confidence: this._clamp(r.confidence, 0, 1, 0.6),
          confidenceReasoning: scrub(r.confidenceReasoning || ''),
          inferred,
          _nameGuardHit: hit,
          // priority / supportingDriftIds / targetEntities filled in by caller
          priority: 'P2',
        };
      });
  }

  /**
   * Remove @mentions and any known team usernames from free text, replacing them
   * with a generic role placeholder. Returns { text, changed }.
   */
  _scrubNames(text, teamUsernames = []) {
    if (typeof text !== 'string' || text.length === 0) return { text: text || '', changed: false };
    let changed = false;
    let out = text;

    // @mentions → "the appropriate person"
    out = out.replace(/@[A-Za-z0-9_-]+/g, () => { changed = true; return 'the appropriate person'; });

    // Known team usernames as whole words (case-insensitive) → "an engineer"
    for (const name of teamUsernames) {
      if (!name) continue;
      const re = new RegExp(`\\b${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'gi');
      out = out.replace(re, () => { changed = true; return 'an engineer'; });
    }

    return { text: out, changed };
  }

  /**
   * Union of supportingDriftIds across all risks a recommendation addresses.
   */
  _resolveSupportingDriftIds(rec, risksById) {
    const ids = new Set();
    for (const riskId of rec.addressesRiskIds || []) {
      const risk = risksById.get(riskId);
      if (risk) (risk.supportingDriftIds || []).forEach((d) => ids.add(d));
    }
    return Array.from(ids);
  }

  /**
   * Inherit the strongest (P1 < P2 < P3) priority among the addressed risks.
   * Inferred recs (no cited risk) default to P2.
   */
  _inheritPriority(rec, risksById) {
    let best = null;
    for (const riskId of rec.addressesRiskIds || []) {
      const risk = risksById.get(riskId);
      if (!risk || !VALID_PRIORITIES.includes(risk.priority)) continue;
      if (!best || PRIORITY_RANK[risk.priority] < PRIORITY_RANK[best]) best = risk.priority;
    }
    return best || 'P2';
  }

  /**
   * Build the targetEntities list (for report context) from the cited risks.
   */
  _buildTargetEntities(rec, risksById) {
    const out = [];
    const seen = new Set();
    for (const riskId of rec.addressesRiskIds || []) {
      const risk = risksById.get(riskId);
      if (!risk) continue;
      const key = `${risk.repoFullName}#${risk.entityNumber}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        repo: risk.repoFullName,
        type: risk.entityType,
        number: risk.entityNumber,
        title: risk.entityTitle,
        githubUrl: risk.state?.githubUrl,
      });
    }
    return out;
  }

  _clamp(v, min, max, dflt) {
    const n = typeof v === 'number' ? v : parseFloat(v);
    if (Number.isNaN(n)) return dflt;
    return Math.min(max, Math.max(min, n));
  }

  async _log(logData) {
    try {
      await new ExecutionLog(logData).save();
    } catch (err) {
      logger.error(`[Stage 4] Failed to write execution log: ${err.message}`);
    }
  }
}

module.exports = Stage4Recommendations;
