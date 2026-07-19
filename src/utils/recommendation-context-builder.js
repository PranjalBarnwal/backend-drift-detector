const Sprint = require('../models/Sprint');
const CurrentState = require('../models/CurrentState');
const IssueRisk = require('../models/IssueRisk');
const SprintRisk = require('../models/SprintRisk');
const logger = require('./logger');

const DEFAULT_PRIORITIES = ['P1', 'P2'];

/**
 * Recommendation Context Builder (Stage 4, component #1)
 *
 * Assembles the sprint-wide decision context the recommendation LLM needs to
 * answer "what should the TPM do, and why?" — in ONE object, so the reasoning
 * step never has to query the DB.
 *
 * The key join: each prioritized risk is enriched with its entity's current
 * state (PR/CI/labels/url from current_state) AND its repo ROLE (backend/
 * frontend/devops from sprint.repos[]). Repo role is what makes a SKILL-BASED
 * recommendation possible ("a frontend reviewer for the auth changes") without
 * a people directory.
 */
class RecommendationContextBuilder {
  /**
   * Build the sprint-wide recommendation context.
   *
   * @param {string} sprintId
   * @param {Object} [opts]
   * @param {string[]} [opts.priorities] - which priorities to address (default P1+P2)
   * @returns {Promise<Object>} rich context; { empty: true } when nothing to act on
   */
  async build(sprintId, opts = {}) {
    const priorities = opts.priorities || DEFAULT_PRIORITIES;

    const sprint = await Sprint.findOne({ sprintId });
    if (!sprint) throw new Error(`Sprint ${sprintId} not found`);

    const sprintRisk = await SprintRisk.getLatest(sprintId);
    if (!sprintRisk) {
      throw new Error(`No sprint risk found for ${sprintId} — run Stage 3 (risk assessment) first`);
    }

    // Address this SprintRisk's execution so recs align with the risks that produced them.
    const executionId = sprintRisk.executionId;
    const allRisks = await IssueRisk.find({ sprintId, executionId });

    // Only risks at a target priority, and never a resolved one.
    const targetRisks = allRisks.filter(
      (r) => priorities.includes(r.priority) && r.riskStatus !== 'resolved'
    );

    // Repo role lookup: "owner/name" -> role (backend/frontend/devops/...).
    const roleByRepo = new Map();
    (sprint.repos || []).forEach((r) => roleByRepo.set(`${r.owner}/${r.repo}`, r.role));

    const risksToAddress = await Promise.all(
      targetRisks.map((ir) => this._enrichRisk(ir, sprint, roleByRepo))
    );

    // Stable ordering: P1 before P2 before P3, then higher severity first.
    const rank = { P1: 1, P2: 2, P3: 3 };
    const sevRank = { high: 3, medium: 2, low: 1 };
    risksToAddress.sort((a, b) => {
      const p = (rank[a.priority] || 9) - (rank[b.priority] || 9);
      if (p !== 0) return p;
      return (sevRank[b.severity] || 0) - (sevRank[a.severity] || 0);
    });

    const context = {
      empty: risksToAddress.length === 0,
      sprintId,
      executionId,
      sprint: {
        name: sprint.name,
        goal: sprint.goal,
        startDate: sprint.startDate,
        endDate: sprint.endDate,
        repos: (sprint.repos || []).map((r) => ({ repo: `${r.owner}/${r.repo}`, role: r.role })),
      },
      sprintProgress: sprintRisk.sprintContext || {},
      sprintRisk: {
        overallRiskLevel: sprintRisk.overallRiskLevel,
        topThreat: sprintRisk.topThreat,
        sprintRisks: sprintRisk.sprintRisks || [],
        summary: sprintRisk.summary || {},
      },
      risksToAddress,
      // Passed through so the orchestrator's name guard can scrub these.
      teamUsernames: (sprint.teamMembers || []).map((m) => m.githubUsername).filter(Boolean),
    };

    logger.debug(
      `[RecContextBuilder] ${sprintId}: ${risksToAddress.length} risk(s) to address ` +
      `(priorities=${priorities.join('+')}), level=${sprintRisk.overallRiskLevel}`
    );

    return context;
  }

  /**
   * Enrich one IssueRisk with its primary risk fields, entity state, and repo role.
   */
  async _enrichRisk(issueRisk, sprint, roleByRepo) {
    const primary = (issueRisk.risks || []).find((r) => r.isPrimary) || (issueRisk.risks || [])[0] || {};
    const repoFullName = `${issueRisk.repoOwner}/${issueRisk.repoName}`;

    const state = await CurrentState.findOne({
      sprintId: issueRisk.sprintId,
      repoOwner: issueRisk.repoOwner,
      repoName: issueRisk.repoName,
      entityType: issueRisk.entityType,
      entityNumber: issueRisk.entityNumber,
    });

    return {
      riskId: issueRisk.riskId,
      priority: issueRisk.priority,
      repoFullName,
      repoRole: roleByRepo.get(repoFullName) || 'unknown',
      entityType: issueRisk.entityType,
      entityNumber: issueRisk.entityNumber,
      entityTitle: issueRisk.entityTitle || state?.title || '',
      // Primary risk (the decision-relevant one)
      riskType: primary.riskType,
      severity: primary.severity,
      deliveryImpact: primary.deliveryImpact,
      reasoning: primary.reasoning,
      // All supporting drifts across the entity's risks (for traceability roll-up)
      supportingDriftIds: this._collectDriftIds(issueRisk),
      // Entity state (enrichment; may be null if state missing)
      state: state ? {
        state: state.state,
        labels: state.labels || [],
        assignees: state.assignees || [],
        githubUrl: state.githubUrl,
        prDetails: state.prDetails || null,
      } : null,
    };
  }

  _collectDriftIds(issueRisk) {
    const ids = new Set();
    (issueRisk.risks || []).forEach((r) => {
      (r.supportingDriftIds || []).forEach((id) => ids.add(id));
    });
    return Array.from(ids);
  }
}

module.exports = RecommendationContextBuilder;
