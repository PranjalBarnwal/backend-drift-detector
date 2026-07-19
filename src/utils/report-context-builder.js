const Sprint = require('../models/Sprint');
const SprintDrift = require('../models/SprintDrift');
const SprintRisk = require('../models/SprintRisk');
const Recommendation = require('../models/Recommendation');
const Report = require('../models/Report');
const logger = require('./logger');

/**
 * Report Context Builder (Stage 5, component #1)
 *
 * Gathers the structured engineering intelligence produced by Stages 2-4 and
 * assembles it — DETERMINISTICALLY — into every section the final report needs.
 * This is the "prepare all the ingredients" step: no new analysis, no LLM here.
 * Each fact is copied verbatim from stored drift/risk/recommendation records.
 *
 * The LLM (Phase 5.3) later reads this same context and writes ONLY the prose
 * narrative (executive summary + outlook). Everything structured is already
 * finalized here so serving is a pure read.
 *
 * Grounding rule: the report's lens is DELIVERY, so `overallHealth` comes from
 * SprintRisk.overallRiskLevel. If SprintDrift.overallHealth disagrees we surface
 * the discrepancy (healthReconciliation) but never recompute it.
 */
class ReportContextBuilder {
  /**
   * Build the report context for a sprint.
   *
   * @param {string} sprintId
   * @returns {Promise<Object>} assembled context; { empty: true } when Stage 3
   *   output is missing (a report cannot be built without a risk assessment).
   */
  async build(sprintId) {
    const sprint = await Sprint.findOne({ sprintId });
    if (!sprint) throw new Error(`Sprint ${sprintId} not found`);

    // SprintRisk (Stage 3) is the required backbone — the report is a delivery
    // health report. No risk assessment → nothing to report on yet.
    const sprintRisk = await SprintRisk.getLatest(sprintId);
    if (!sprintRisk) {
      return {
        empty: true,
        reason: 'no_sprint_risk',
        sprintId,
        message: `No sprint risk found for ${sprintId} — run Stage 3 (risk assessment) first`,
      };
    }

    // SprintDrift (Stage 2) and Recommendations (Stage 4) are enriching, not
    // required: a healthy sprint may have drift patterns but no recommendations.
    const sprintDrift = await SprintDrift.getLatest(sprintId);
    const recommendations = await this._latestRecommendations(sprintId);

    // Previous report — for day-over-day linkage (previousReportId).
    const previousReport = await Report.getLatest(sprintId);

    // ---- Assemble sections deterministically (verbatim copies) --------------
    const keyChanges = this._buildKeyChanges(sprintDrift);
    const topRisks = this._buildTopRisks(sprintRisk);
    const recommendedActions = this._buildRecommendedActions(recommendations);
    const changesSinceLast = this._buildChangesSinceLast(sprintDrift, sprintRisk);

    // Health: delivery lens = SprintRisk.overallRiskLevel. Surface (don't fix)
    // a disagreement with the drift-level health.
    const overallHealth = sprintRisk.overallRiskLevel || 'unknown';
    const healthReconciliation = this._reconcileHealth(overallHealth, sprintDrift);

    const stats = {
      totalDrifts: sprintDrift?.summary?.totalDrifts || 0,
      totalRisks: (sprintRisk.sprintRisks || []).length,
      totalRecommendations: recommendations.length,
      p1Count: (sprintRisk.prioritizedRisks || []).filter((r) => r.priority === 'P1').length,
      inferredCount:
        (sprintRisk.summary?.inferredRiskCount || 0) +
        recommendations.filter((r) => r.inferred).length,
    };

    const context = {
      empty: false,
      sprintId,
      // Reports align to the risk assessment's execution (the analytical run).
      executionId: sprintRisk.executionId,

      sprint: {
        name: sprint.name,
        goal: sprint.goal,
        startDate: sprint.startDate,
        endDate: sprint.endDate,
        repos: (sprint.repos || []).map((r) => ({ repo: `${r.owner}/${r.repo}`, role: r.role })),
      },
      sprintContext: sprintRisk.sprintContext || {},

      overallHealth,
      healthReconciliation,
      topThreat: sprintRisk.topThreat || null,

      sections: {
        keyChanges,
        topRisks,
        recommendedActions,
        changesSinceLast,
      },
      stats,

      // Traceability: the exact upstream records this report is assembled from.
      sourceRefs: {
        sprintDriftId: sprintDrift?.sprintDriftId || null,
        sprintRiskId: sprintRisk.sprintRiskId,
        recommendationExecutionId: recommendations[0]?.executionId || null,
        recommendationIds: recommendations.map((r) => r.recommendationId),
      },

      previousReportId: previousReport?.reportId || null,
      isFirstReport: !previousReport,

      // Passed through so the orchestrator can name-guard the LLM narrative,
      // mirroring Stage 4. Upstream text (risk descriptions) has no name guard,
      // so a name could reach the narrative — we scrub it there.
      teamUsernames: (sprint.teamMembers || []).map((m) => m.githubUsername).filter(Boolean),
    };

    logger.info(
      `[Stage 5] Context built for ${sprintId}: health=${overallHealth}, ` +
      `${keyChanges.length} changes, ${topRisks.length} risks, ` +
      `${recommendedActions.length} recs, ${changesSinceLast.length} day-over-day`
    );

    return context;
  }

  /**
   * The most recent recommendations for a sprint (single execution). Stage 4 is
   * idempotent per executionId, so we scope to the latest rec's executionId to
   * avoid mixing runs.
   */
  async _latestRecommendations(sprintId) {
    const latest = await Recommendation.getLatest(sprintId);
    if (!latest) return [];
    return Recommendation.find({ sprintId, executionId: latest.executionId }).sort({ priority: 1 });
  }

  /** Key engineering changes — verbatim from SprintDrift.patterns. */
  _buildKeyChanges(sprintDrift) {
    if (!sprintDrift) return [];
    return (sprintDrift.patterns || []).map((p) => ({
      description: p.description,
      severity: p.severity,
      status: p.patternStatus,
      affectedRepos: p.affectedRepos || [],
    }));
  }

  /** Top delivery risks — verbatim from SprintRisk.prioritizedRisks (source of truth). */
  _buildTopRisks(sprintRisk) {
    return (sprintRisk.prioritizedRisks || []).map((r) => ({
      priority: r.priority,
      riskType: r.riskType,
      description: r.description,
      rationale: r.rationale,
      inferred: !!r.inferred,
    }));
  }

  /** Recommended actions — verbatim from Stage 4 recommendations. */
  _buildRecommendedActions(recommendations) {
    return recommendations.map((rec) => ({
      priority: rec.priority,
      urgency: rec.urgency,
      title: rec.title,
      action: rec.action,
      expectedImpact: rec.expectedImpact,
      suggestedCriteria: rec.suggestedCriteria || [],
      recommendationId: rec.recommendationId,
      inferred: !!rec.inferred,
    }));
  }

  /**
   * Day-over-day changes — derived ENTIRELY from existing status fields on drift
   * patterns and sprint risks (new/continuing/resolved/escalated). No new
   * analysis: we only surface what Stages 2/3 already computed. On the first
   * report everything reads as "new", which is expected.
   */
  _buildChangesSinceLast(sprintDrift, sprintRisk) {
    const changes = [];

    (sprintDrift?.patterns || []).forEach((p) => {
      if (p.patternStatus && p.patternStatus !== 'continuing') {
        changes.push({ kind: 'pattern', change: p.patternStatus, description: p.description });
      }
    });

    (sprintRisk.sprintRisks || []).forEach((r) => {
      if (r.status && r.status !== 'continuing') {
        changes.push({ kind: 'risk', change: r.status, description: r.description });
      }
    });

    return changes;
  }

  /**
   * Surface (never fix) a disagreement between the delivery risk level and the
   * drift-level health. Both use the same enum, so equality is meaningful.
   */
  _reconcileHealth(riskLevel, sprintDrift) {
    const driftHealth = sprintDrift?.overallHealth || null;
    if (!driftHealth || driftHealth === 'unknown' || driftHealth === riskLevel) {
      return undefined;
    }
    return {
      riskLevel,
      driftHealth,
      note:
        `Delivery risk level (${riskLevel}) differs from drift health (${driftHealth}); ` +
        `report uses the delivery risk level.`,
    };
  }
}

module.exports = ReportContextBuilder;
