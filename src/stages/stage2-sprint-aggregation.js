const Sprint = require('../models/Sprint');
const IssueDrift = require('../models/IssueDrift');
const SprintDrift = require('../models/SprintDrift');
const ExecutionLog = require('../models/ExecutionLog');
const LLMService = require('../services/llm-service');
const logger = require('../utils/logger');

const SEVERITY_RANK = { none: 0, low: 1, medium: 2, high: 3 };

// Must match the SprintDrift.patterns.patternType enum. LLM output outside
// this set would fail schema validation on save, so we discard it.
const VALID_PATTERN_TYPES = new Set([
  'review_bottleneck',
  'dependency_blocking',
  'ci_instability',
  'scope_creep',
  'team_capacity_issue',
  'coordination_failure',
  'stale_work_accumulation',
  'high_wip',
  'delivery_at_risk',
]);

/**
 * Stage 2.5: Sprint-Level Drift Aggregation
 *
 * Takes the per-entity IssueDrift records produced by issue-level detection
 * and rolls them up into a single SprintDrift:
 *   1. Compute summary statistics DETERMINISTICALLY (counts are never trusted
 *      to the LLM — it only narrates patterns).
 *   2. Ask the LLM for cross-cutting patterns + overall health assessment.
 *   3. Reconcile pattern/cross-repo status (new/continuing/escalated/resolved)
 *      against yesterday's SprintDrift.
 *   4. Persist one SprintDrift record.
 *
 * Runs LLM-optional: without OPENAI_API_KEY it still produces the deterministic
 * summary + a heuristic overall health, just no narrative patterns.
 */
class Stage2SprintAggregation {
  constructor() {
    this.llmService = null;
  }

  _getLLM() {
    if (this.llmService) return this.llmService;
    if (!process.env.OPENAI_API_KEY) {
      logger.warn('[Stage 2.5] OPENAI_API_KEY not set — deterministic summary only');
      return null;
    }
    this.llmService = new LLMService();
    return this.llmService;
  }

  async execute(sprintId, options = {}) {
    const executionId = options.executionId || `exec_${Date.now()}`;
    const startTime = new Date();
    logger.info(`[Stage 2.5] Starting sprint aggregation for: ${sprintId} (exec: ${executionId})`);

    await this._log({
      executionId, sprintId, stage: 'stage2_drift_detection',
      phase: 'sprint_aggregation', status: 'started', startTime,
    });

    try {
      const sprint = await Sprint.findOne({ sprintId });
      if (!sprint) throw new Error(`Sprint ${sprintId} not found`);

      // Only aggregate entities that actually have drift.
      const allDrifts = await IssueDrift.getForSprint(sprintId);
      const issueDrifts = allDrifts.filter((d) => d.drifts && d.drifts.length > 0);
      logger.info(`[Stage 2.5] Aggregating ${issueDrifts.length} entities with drift (of ${allDrifts.length} total)`);

      // 1. Deterministic summary
      const summary = this._computeSummary(issueDrifts);
      const affectedEntities = this._collectAffectedEntities(issueDrifts);

      // 2. Previous day's sprint drift (for status reconciliation + LLM context)
      const previousSprintDrift = await SprintDrift.getLatest(sprintId);

      // 3. LLM patterns + health (optional)
      let patterns = [];
      let crossRepoIssues = [];
      let overallHealth = this._heuristicHealth(summary);
      let llmMetadata = {};
      let tokensUsed = 0;

      // Deterministic cross-repo backbone: derived from issue-level
      // crossRepoImpact flags, so a flagged coordination issue is never missed.
      const deterministicCrossRepo = this._buildDeterministicCrossRepo(issueDrifts);

      const detReconciled = this._reconcileCrossRepoStatus(deterministicCrossRepo, previousSprintDrift);

      const llm = this._getLLM();
      if (llm && issueDrifts.length > 0) {
        const result = await llm.analyzeSprint(issueDrifts, sprint, previousSprintDrift, null);
        patterns = this._reconcilePatternStatus(result.patterns || [], previousSprintDrift);
        const llmReconciled = this._reconcileCrossRepoStatus(result.crossRepoIssues || [], previousSprintDrift);
        // Merge: deterministic guarantees coverage, LLM enriches narrative.
        crossRepoIssues = this._mergeCrossRepo(detReconciled, llmReconciled);
        overallHealth = result.overallHealth && result.overallHealth !== 'unknown'
          ? result.overallHealth
          : overallHealth;
        llmMetadata = result.llmMetadata || {};
        tokensUsed = llmMetadata.tokensUsed || 0;
      } else {
        // No LLM — deterministic cross-repo still applies.
        crossRepoIssues = detReconciled;
      }

      // 4. Persist
      const sprintDriftId = `sprintdrift_${sprintId}_${executionId}`;
      const doc = new SprintDrift({
        sprintDriftId,
        sprintId,
        executionId,
        patterns,
        crossRepoIssues,
        overallHealth,
        summary,
        sprintContext: this._buildSprintContext(sprint, allDrifts),
        affectedEntities,
        detectedAt: new Date(),
        llmAnalysis: llmMetadata,
        previousSprintDriftId: previousSprintDrift ? previousSprintDrift.sprintDriftId : undefined,
      });
      await doc.save();

      const endTime = new Date();
      const durationMs = endTime - startTime;
      logger.info(
        `[Stage 2.5] Aggregation complete: health=${overallHealth}, ` +
        `${patterns.length} patterns, ${crossRepoIssues.length} cross-repo issues (${durationMs}ms)`
      );

      await this._log({
        executionId, sprintId, stage: 'stage2_drift_detection',
        phase: 'sprint_aggregation', status: 'success',
        startTime, endTime, durationMs,
        metrics: {
          itemsProcessed: issueDrifts.length,
          llmCalls: llm ? 1 : 0,
          totalTokens: tokensUsed,
        },
      });

      return {
        success: true,
        sprintId,
        executionId,
        sprintDriftId,
        overallHealth,
        patternsFound: patterns.length,
        crossRepoIssuesFound: crossRepoIssues.length,
        summary,
        totalTokens: tokensUsed,
        durationMs,
      };
    } catch (error) {
      logger.error(`[Stage 2.5] Execution failed: ${error.message}`);
      await this._log({
        executionId, sprintId, stage: 'stage2_drift_detection',
        phase: 'sprint_aggregation', status: 'failed', startTime,
        endTime: new Date(), error: error.message,
      });
      throw error;
    }
  }

  /**
   * Deterministic summary statistics. Counts come from the actual drift
   * records — never from the LLM.
   */
  _computeSummary(issueDrifts) {
    const summary = {
      totalIssueDrifts: issueDrifts.length,
      totalDrifts: 0,
      driftsByType: {},
      driftsBySeverity: { high: 0, medium: 0, low: 0 },
      driftsByStatus: { new: 0, continuing: 0, resolved: 0, escalated: 0 },
      driftsByRepo: {},
      crossRepoImpactCount: 0,
    };

    issueDrifts.forEach((issue) => {
      const repo = `${issue.repoOwner}/${issue.repoName}`;
      issue.drifts.forEach((d) => {
        summary.totalDrifts++;
        summary.driftsByType[d.driftType] = (summary.driftsByType[d.driftType] || 0) + 1;
        if (summary.driftsBySeverity[d.severity] !== undefined) {
          summary.driftsBySeverity[d.severity]++;
        }
        const status = d.driftStatus || 'new';
        if (summary.driftsByStatus[status] !== undefined) {
          summary.driftsByStatus[status]++;
        }
        summary.driftsByRepo[repo] = (summary.driftsByRepo[repo] || 0) + 1;
        if (d.crossRepoImpact) summary.crossRepoImpactCount++;
      });
    });

    return summary;
  }

  /**
   * Heuristic health when the LLM is unavailable, driven purely by severity counts.
   */
  _heuristicHealth(summary) {
    if (summary.totalDrifts === 0) return 'healthy';
    if (summary.driftsBySeverity.high >= 3) return 'critical';
    if (summary.driftsBySeverity.high >= 1) return 'at_risk';
    if (summary.driftsBySeverity.medium >= 3) return 'at_risk';
    return 'healthy';
  }

  _collectAffectedEntities(issueDrifts) {
    return issueDrifts.map((issue) => ({
      repo: `${issue.repoOwner}/${issue.repoName}`,
      type: issue.entityType,
      number: issue.entityNumber,
      title: issue.entityTitle,
      severity: issue.overallSeverity,
    }));
  }

  _buildSprintContext(sprint, allDrifts) {
    const now = new Date();
    const start = sprint.startDate ? new Date(sprint.startDate) : null;
    const end = sprint.endDate ? new Date(sprint.endDate) : null;
    const dayMs = 24 * 60 * 60 * 1000;

    let daysElapsed, daysRemaining, percentComplete;
    if (start && end) {
      const total = Math.max(1, Math.round((end - start) / dayMs));
      daysElapsed = Math.max(0, Math.round((now - start) / dayMs));
      daysRemaining = Math.max(0, Math.round((end - now) / dayMs));
      percentComplete = Math.min(100, Math.round((daysElapsed / total) * 100));
    }

    return {
      sprintName: sprint.name,
      sprintGoal: sprint.goal,
      startDate: sprint.startDate,
      endDate: sprint.endDate,
      daysElapsed,
      daysRemaining,
      percentComplete,
      repos: sprint.repos.map((r) => `${r.owner}/${r.repo}`),
      teamSize: sprint.teamMembers?.length || 0,
    };
  }

  /**
   * Reconcile LLM-reported pattern status against yesterday's patterns.
   * We trust the deterministic comparison over the LLM's self-reported status:
   * a pattern type present yesterday is "continuing" (or "escalated" if severity
   * rose); absent yesterday is "new". Patterns present yesterday but gone today
   * are emitted as "resolved".
   */
  _reconcilePatternStatus(llmPatterns, previousSprintDrift) {
    const prevByType = new Map();
    if (previousSprintDrift && Array.isArray(previousSprintDrift.patterns)) {
      previousSprintDrift.patterns.forEach((p) => prevByType.set(p.patternType, p));
    }

    const todayTypes = new Set();
    const reconciled = llmPatterns
      .filter((p) => {
        if (!p || !p.patternType || !p.description) return false;
        if (!VALID_PATTERN_TYPES.has(p.patternType)) {
          logger.debug(`[Stage 2.5] Discarding pattern with unknown type: ${p.patternType}`);
          return false;
        }
        return true;
      })
      .map((p) => {
        todayTypes.add(p.patternType);
        const prev = prevByType.get(p.patternType);
        let patternStatus = 'new';
        if (prev) {
          patternStatus = SEVERITY_RANK[p.severity] > SEVERITY_RANK[prev.severity]
            ? 'escalated'
            : 'continuing';
        }
        return {
          patternType: p.patternType,
          description: p.description,
          severity: ['high', 'medium', 'low'].includes(p.severity) ? p.severity : 'low',
          patternStatus,
          affectedCount: p.affectedCount,
          affectedRepos: Array.isArray(p.affectedRepos) ? p.affectedRepos : [],
          trend: p.trend,
          confidence: typeof p.confidence === 'number' ? p.confidence : undefined,
        };
      });

    // Emit resolved patterns (present yesterday, gone today)
    prevByType.forEach((prev, type) => {
      if (!todayTypes.has(type)) {
        reconciled.push({
          patternType: type,
          description: `Previously detected pattern no longer present: ${prev.description}`,
          severity: prev.severity,
          patternStatus: 'resolved',
          affectedRepos: prev.affectedRepos || [],
          trend: 'Resolved since previous analysis',
        });
      }
    });

    return reconciled;
  }

  /**
   * Reconcile cross-repo issue status against yesterday, keyed by sorted repo set.
   */
  _reconcileCrossRepoStatus(llmIssues, previousSprintDrift) {
    const key = (repos) => (Array.isArray(repos) ? [...repos].sort().join('|') : '');
    const prevByKey = new Map();
    if (previousSprintDrift && Array.isArray(previousSprintDrift.crossRepoIssues)) {
      previousSprintDrift.crossRepoIssues.forEach((i) => prevByKey.set(key(i.affectedRepos), i));
    }

    return llmIssues
      .filter((i) => i && i.description && Array.isArray(i.affectedRepos) && i.affectedRepos.length)
      .map((i) => {
        const prev = prevByKey.get(key(i.affectedRepos));
        let status = 'new';
        if (prev) {
          status = SEVERITY_RANK[i.severity] > SEVERITY_RANK[prev.severity]
            ? 'escalated'
            : 'continuing';
        }
        return {
          description: i.description,
          affectedRepos: i.affectedRepos,
          severity: ['high', 'medium', 'low'].includes(i.severity) ? i.severity : 'low',
          status,
          blockedEntities: Array.isArray(i.blockedEntities) ? i.blockedEntities : [],
        };
      });
  }

  /**
   * Deterministic cross-repo backbone (Option A). Scans issue-level drifts for
   * the authoritative crossRepoImpact flag and groups them by their affectedRepos
   * set. This guarantees a flagged coordination issue is always represented at the
   * sprint level, regardless of LLM sampling or attention. Severity is the max
   * across contributing drifts.
   */
  _buildDeterministicCrossRepo(issueDrifts) {
    const groups = new Map(); // key: sorted repo set -> aggregate
    const keyOf = (repos) => [...repos].sort().join('|');

    issueDrifts.forEach((issue) => {
      issue.drifts.forEach((d) => {
        if (!d.crossRepoImpact) return;
        const repos = Array.isArray(d.affectedRepos) && d.affectedRepos.length
          ? d.affectedRepos
          : [`${issue.repoOwner}/${issue.repoName}`];
        const key = keyOf(repos);
        if (!groups.has(key)) {
          groups.set(key, {
            affectedRepos: [...repos].sort(),
            severity: d.severity,
            blockedEntities: [],
            count: 0,
          });
        }
        const g = groups.get(key);
        if (SEVERITY_RANK[d.severity] > SEVERITY_RANK[g.severity]) g.severity = d.severity;
        g.count++;
        g.blockedEntities.push({
          repo: `${issue.repoOwner}/${issue.repoName}`,
          type: issue.entityType,
          number: issue.entityNumber,
        });
      });
    });

    return Array.from(groups.values()).map((g) => ({
      description:
        `${g.count} ${g.count === 1 ? 'entity' : 'entities'} flagged with cross-repo dependencies ` +
        `across: ${g.affectedRepos.join(', ')}`,
      affectedRepos: g.affectedRepos,
      severity: g.severity,
      blockedEntities: g.blockedEntities,
    }));
  }

  /**
   * Merge the deterministic cross-repo backbone with the LLM's cross-repo issues.
   * Deterministic entries guarantee coverage; when the LLM reports the same repo
   * set, its richer description is adopted (and higher severity wins). LLM-only
   * entries (repo sets the flags did not surface) are appended.
   */
  _mergeCrossRepo(deterministic, llmIssues) {
    const keyOf = (repos) => (Array.isArray(repos) ? [...repos].sort().join('|') : '');
    const byKey = new Map();
    deterministic.forEach((d) => byKey.set(keyOf(d.affectedRepos), { ...d }));

    llmIssues.forEach((l) => {
      const key = keyOf(l.affectedRepos);
      const existing = byKey.get(key);
      if (existing) {
        // Same coordination issue — enrich with the LLM narrative, keep worst severity.
        existing.description = l.description || existing.description;
        if (SEVERITY_RANK[l.severity] > SEVERITY_RANK[existing.severity]) {
          existing.severity = l.severity;
        }
        if (Array.isArray(l.blockedEntities) && l.blockedEntities.length && !existing.blockedEntities.length) {
          existing.blockedEntities = l.blockedEntities;
        }
      } else {
        // LLM surfaced a coordination issue the flags didn't — keep it.
        byKey.set(key, l);
      }
    });

    return Array.from(byKey.values());
  }

  async _log(logData) {
    try {
      await new ExecutionLog(logData).save();
    } catch (err) {
      logger.error(`[Stage 2.5] Failed to write execution log: ${err.message}`);
    }
  }
}

module.exports = Stage2SprintAggregation;
