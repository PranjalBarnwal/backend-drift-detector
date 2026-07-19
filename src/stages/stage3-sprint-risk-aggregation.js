const Sprint = require('../models/Sprint');
const IssueRisk = require('../models/IssueRisk');
const SprintRisk = require('../models/SprintRisk');
const ExecutionLog = require('../models/ExecutionLog');
const LLMService = require('../services/llm-service');
const logger = require('../utils/logger');

const VALID_RISK_TYPES = [
  'delivery_delay',
  'dependency_block',
  'capacity',
  'quality',
  'scope',
];

const VALID_PRIORITIES = ['P1', 'P2', 'P3'];
const SEVERITY_RANK = { none: 0, low: 1, medium: 2, high: 3 };

/**
 * Stage 3 (aggregation): Sprint-Level Risk Aggregation & Prioritization
 *
 * Rolls the per-entity IssueRisk records up into one SprintRisk:
 *   1. Query all IssueRisks for the execution (using each entity's primary risk)
 *   2. Deterministic summary stats (never trusted to the LLM)
 *   3. Smart-model LLM call → sprint-wide risks, topThreat, P1/P2/P3, level
 *   4. Validate LLM output; reconcile status vs previous SprintRisk
 *   5. Dependency-coverage audit (surface dropped signals — no fabrication)
 *   6. Persist SprintRisk (prioritizedRisks[] = source of truth)
 *   7. Denormalize each priority back onto the matching IssueRisk
 */
class Stage3SprintRiskAggregation {
  constructor() {
    this.llmService = null;
    this.tokensUsed = 0;
  }

  _getLLM() {
    if (this.llmService) return this.llmService;
    if (!process.env.OPENAI_API_KEY) {
      logger.warn('[Stage 3 Agg] OPENAI_API_KEY not set — deterministic summary only');
      return null;
    }
    this.llmService = new LLMService();
    return this.llmService;
  }

  async execute(sprintId, options = {}) {
    const executionId = options.executionId || `exec_${Date.now()}`;
    const startTime = new Date();
    logger.info(`[Stage 3 Agg] Starting sprint risk aggregation for: ${sprintId} (exec: ${executionId})`);

    await this._log({
      executionId, sprintId, stage: 'stage3_risk_assessment',
      phase: 'sprint_risk', status: 'started', startTime,
    });

    try {
      const sprint = await Sprint.findOne({ sprintId });
      if (!sprint) throw new Error(`Sprint ${sprintId} not found`);

      // Prefer this execution's risks; fall back to the latest per entity so the
      // aggregation is robust if run standalone.
      let issueRisks = await IssueRisk.find({ sprintId, executionId });
      if (issueRisks.length === 0) {
        const all = await IssueRisk.find({ sprintId }).sort({ detectedAt: -1 });
        issueRisks = this._latestPerEntity(all);
      }

      // Only entities with an active (non-resolved) risk feed the rollup.
      const activeRisks = issueRisks.filter((r) => r.riskStatus !== 'resolved' && (r.risks || []).length > 0);

      const summary = this._buildSummary(issueRisks);
      const previousSprintRisk = await SprintRisk.getLatest(sprintId);

      let sprintRisks = [];
      let prioritizedRisks = [];
      let topThreat = null;
      let overallRiskLevel = 'unknown';
      let llmMetadata = {};

      const llm = this._getLLM();
      if (llm && activeRisks.length > 0) {
        const result = await llm.aggregateSprintRisks(activeRisks, sprint, summary, previousSprintRisk);
        sprintRisks = this._validateSprintRisks(result.sprintRisks, issueRisks);
        sprintRisks = this._reconcileStatus(sprintRisks, previousSprintRisk);
        prioritizedRisks = this._validatePrioritized(result.prioritizedRisks, issueRisks);
        topThreat = result.topThreat || null;
        overallRiskLevel = result.overallRiskLevel || 'unknown';
        llmMetadata = result.llmMetadata || {};
        this.tokensUsed += llmMetadata.tokensUsed || 0;
      } else if (activeRisks.length === 0) {
        // Nothing active — healthy sprint (pre-save also enforces this).
        overallRiskLevel = 'healthy';
      }

      // Dependency-coverage audit — surface any dropped structural signal.
      if (summary.missingDependencyRiskCount > 0) {
        logger.warn(
          `[Stage 3 Agg] ${summary.missingDependencyRiskCount} entity risk(s) flagged a dropped ` +
          `dependency signal (missingDependencyRiskFlag) — surfaced in sprint summary`
        );
      }

      // Grounding audit — sprint risks the LLM surfaced with no issue-level
      // evidence are kept but flagged (inferred), never silently trusted.
      summary.inferredRiskCount = sprintRisks.filter((r) => r.inferred).length;
      if (summary.inferredRiskCount > 0) {
        logger.warn(
          `[Stage 3 Agg] ${summary.inferredRiskCount} sprint-wide risk(s) have NO issue-level ` +
          `evidence (inferred) — kept and flagged, not dropped`
        );
      }

      const sprintRiskId = `sprintrisk_${sprintId}_${executionId}`;
      const doc = new SprintRisk({
        sprintRiskId,
        sprintId,
        executionId,
        sprintRisks,
        prioritizedRisks,
        topThreat,
        overallRiskLevel, // pre-save may override from sprintRisks severities
        summary,
        sprintContext: this._buildSprintContext(sprint),
        detectedAt: new Date(),
        llmMetadata,
        previousSprintRiskId: previousSprintRisk ? previousSprintRisk.sprintRiskId : undefined,
      });
      await doc.save();

      // Denormalize priorities back onto IssueRisks (source of truth = prioritizedRisks).
      const prioritized = await this._writeBackPriorities(prioritizedRisks, sprintId, executionId);

      const endTime = new Date();
      const durationMs = endTime - startTime;
      logger.info(
        `[Stage 3 Agg] Aggregation complete: level=${doc.overallRiskLevel}, ` +
        `${sprintRisks.length} sprint risks, ${prioritizedRisks.length} prioritized, ` +
        `${prioritized} issue-risk priorities written (${durationMs}ms)`
      );

      await this._log({
        executionId, sprintId, stage: 'stage3_risk_assessment',
        phase: 'sprint_risk', status: 'success',
        startTime, endTime, durationMs,
        metrics: { itemsProcessed: issueRisks.length, llmCalls: llm && activeRisks.length > 0 ? 1 : 0, totalTokens: this.tokensUsed },
        metadata: { missingDependencyRiskCount: summary.missingDependencyRiskCount },
      });

      return {
        success: true,
        sprintId,
        executionId,
        sprintRiskId,
        overallRiskLevel: doc.overallRiskLevel,
        sprintRisksFound: sprintRisks.length,
        prioritizedCount: prioritizedRisks.length,
        topThreat: doc.topThreat,
        missingDependencyRiskCount: summary.missingDependencyRiskCount,
        inferredRiskCount: summary.inferredRiskCount,
        totalTokens: this.tokensUsed,
        durationMs,
      };
    } catch (error) {
      logger.error(`[Stage 3 Agg] Execution failed: ${error.message}`);
      await this._log({
        executionId, sprintId, stage: 'stage3_risk_assessment',
        phase: 'sprint_risk', status: 'failed', startTime,
        endTime: new Date(), error: error.message,
      });
      throw error;
    }
  }

  _latestPerEntity(risks) {
    const seen = new Map();
    for (const r of risks) {
      const key = `${r.repoOwner}/${r.repoName}/${r.entityType}/${r.entityNumber}`;
      if (!seen.has(key)) seen.set(key, r);
    }
    return Array.from(seen.values());
  }

  /**
   * Deterministic summary statistics over the entity risks. These are trusted;
   * the LLM is told not to recompute them.
   */
  _buildSummary(issueRisks) {
    const risksByType = {};
    const risksBySeverity = { high: 0, medium: 0, low: 0 };
    const risksByStatus = { new: 0, continuing: 0, resolved: 0, escalated: 0 };
    const risksByRepo = {};
    let missingDependencyRiskCount = 0;

    for (const ir of issueRisks) {
      const primary = (ir.risks || []).find((r) => r.isPrimary) || (ir.risks || [])[0];
      if (primary) {
        risksByType[primary.riskType] = (risksByType[primary.riskType] || 0) + 1;
        if (ir.riskStatus !== 'resolved' && risksBySeverity[primary.severity] !== undefined) {
          risksBySeverity[primary.severity]++;
        }
      }
      if (risksByStatus[ir.riskStatus] !== undefined) risksByStatus[ir.riskStatus]++;
      const repo = `${ir.repoOwner}/${ir.repoName}`;
      risksByRepo[repo] = (risksByRepo[repo] || 0) + 1;
      if (ir.llmMetadata?.missingDependencyRiskFlag) missingDependencyRiskCount++;
    }

    return {
      totalIssueRisks: issueRisks.length,
      risksByType,
      risksBySeverity,
      risksByStatus,
      risksByRepo,
      missingDependencyRiskCount,
      inferredRiskCount: 0, // set after sprint-risk validation in execute()
    };
  }

  /**
   * Validate LLM sprint-wide risks: known type + severity, keep only citations
   * to IssueRisk ids that exist.
   */
  _validateSprintRisks(llmRisks, issueRisks) {
    if (!Array.isArray(llmRisks)) return [];
    const validIds = new Set(issueRisks.map((r) => r.riskId));

    return llmRisks
      .filter((r) => VALID_RISK_TYPES.includes(r.riskType))
      .map((r) => {
        const cited = Array.isArray(r.supportingRiskIds) ? r.supportingRiskIds : [];
        const supportingRiskIds = cited.filter((id) => validIds.has(id));
        return {
          riskType: r.riskType,
          description: r.description || 'Sprint-wide risk',
          severity: ['high', 'medium', 'low'].includes(r.severity) ? r.severity : 'low',
          status: ['new', 'continuing', 'resolved', 'escalated'].includes(r.status) ? r.status : 'new',
          affectedRepos: Array.isArray(r.affectedRepos) ? r.affectedRepos : [],
          supportingRiskIds,
          // Flag-only grounding: no valid issue-level evidence => inferred.
          inferred: supportingRiskIds.length === 0,
        };
      });
  }

  /**
   * Validate prioritized risks: known priority, keep valid citations. This is
   * the source of truth for P1/P2/P3.
   */
  _validatePrioritized(llmPrioritized, issueRisks) {
    if (!Array.isArray(llmPrioritized)) return [];
    const validIds = new Set(issueRisks.map((r) => r.riskId));

    return llmPrioritized
      .filter((p) => VALID_PRIORITIES.includes(p.priority))
      .map((p) => {
        const cited = Array.isArray(p.supportingRiskIds) ? p.supportingRiskIds : [];
        const supportingRiskIds = cited.filter((id) => validIds.has(id));
        return {
          priority: p.priority,
          riskType: VALID_RISK_TYPES.includes(p.riskType) ? p.riskType : undefined,
          description: p.description || '',
          rationale: p.rationale || '',
          supportingRiskIds,
          // Flag-only grounding: no valid issue-level evidence => inferred.
          inferred: supportingRiskIds.length === 0,
        };
      });
  }

  /**
   * Reconcile sprint-risk status against the previous SprintRisk. If the LLM
   * omitted a status, infer new/continuing by matching riskType; also emit
   * resolved for previous risk types absent today.
   */
  _reconcileStatus(sprintRisks, previousSprintRisk) {
    const prevByType = new Map();
    if (previousSprintRisk && Array.isArray(previousSprintRisk.sprintRisks)) {
      previousSprintRisk.sprintRisks.forEach((r) => prevByType.set(r.riskType, r));
    }

    const todayTypes = new Set();
    const out = sprintRisks.map((r) => {
      todayTypes.add(r.riskType);
      const prev = prevByType.get(r.riskType);
      let status = r.status;
      if (!prev) {
        status = 'new';
      } else if (SEVERITY_RANK[r.severity] > SEVERITY_RANK[prev.severity]) {
        status = 'escalated';
      } else if (status === 'new') {
        status = 'continuing';
      }
      return { ...r, status };
    });

    // Emit resolved for previous types gone today.
    prevByType.forEach((prev, type) => {
      if (!todayTypes.has(type) && prev.status !== 'resolved') {
        out.push({
          riskType: type,
          description: `Previously flagged ${type} is no longer present — resolved since last assessment.`,
          severity: prev.severity,
          status: 'resolved',
          affectedRepos: prev.affectedRepos || [],
          supportingRiskIds: [],
        });
      }
    });

    return out;
  }

  /**
   * Write the assigned priority back onto each cited IssueRisk. Later entries
   * win on conflict, but we apply the strongest (P1 < P2 < P3) priority per id
   * so an entity cited by both a P1 and a P3 ends up P1.
   */
  async _writeBackPriorities(prioritizedRisks, sprintId, executionId) {
    const rank = { P1: 1, P2: 2, P3: 3 };
    const best = new Map(); // riskId -> priority
    for (const p of prioritizedRisks) {
      for (const id of p.supportingRiskIds || []) {
        const current = best.get(id);
        if (!current || rank[p.priority] < rank[current]) best.set(id, p.priority);
      }
    }

    let count = 0;
    for (const [riskId, priority] of best.entries()) {
      const res = await IssueRisk.updateOne({ riskId, sprintId }, { priority });
      if (res.modifiedCount > 0 || res.matchedCount > 0) count++;
    }
    return count;
  }

  _buildSprintContext(sprint) {
    const now = Date.now();
    const day = 1000 * 60 * 60 * 24;
    const start = sprint.startDate ? new Date(sprint.startDate) : null;
    const end = sprint.endDate ? new Date(sprint.endDate) : null;
    let daysElapsed = null, daysRemaining = null, percentComplete = null;
    if (start && end) {
      const total = Math.max(1, Math.ceil((end - start) / day));
      daysElapsed = Math.max(0, Math.floor((now - start) / day));
      daysRemaining = Math.max(0, Math.ceil((end - now) / day));
      percentComplete = Math.min(100, Math.max(0, Math.round((daysElapsed / total) * 100)));
    }
    return {
      sprintName: sprint.name,
      sprintGoal: sprint.goal,
      startDate: sprint.startDate,
      endDate: sprint.endDate,
      daysElapsed,
      daysRemaining,
      percentComplete,
      repos: (sprint.repos || []).map((r) => `${r.owner}/${r.repo}`),
      teamSize: (sprint.teamMembers || []).length,
    };
  }

  async _log(logData) {
    try {
      await new ExecutionLog(logData).save();
    } catch (err) {
      logger.error(`[Stage 3 Agg] Failed to write execution log: ${err.message}`);
    }
  }
}

module.exports = Stage3SprintRiskAggregation;
