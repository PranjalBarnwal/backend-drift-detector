/**
 * Report Renderer (Stage 5)
 *
 * Turns a stored Report document into a presentable markdown view. This is the
 * "combine on serve" step: it performs NO analysis and makes NO LLM call — it
 * only formats already-finalized fields. It mimics what a future frontend
 * (Stage 6) will do when it renders the same document into a dashboard card.
 *
 * Keeping this deterministic and separate means the GET route and the test
 * script render identically, and swapping in a real UI later changes nothing
 * upstream.
 */

const HEALTH_BADGE = {
  healthy: '🟢 Healthy',
  at_risk: '🟡 At Risk',
  critical: '🔴 Critical',
  unknown: '⚪ Unknown',
};

const CHANGE_LABEL = {
  new: 'NEW',
  escalated: 'ESCALATED',
  resolved: 'RESOLVED',
  continuing: 'continuing',
};

/**
 * Render a Report document (or plain object) to markdown.
 * @param {Object} report - a stored Report
 * @returns {string} markdown
 */
function renderMarkdown(report) {
  if (!report) return '# Report\n\n_No report available._';

  const lines = [];
  const ctx = report.sprintContext || {};
  const sections = report.sections || {};
  const stats = report.stats || {};

  // Header
  lines.push(`# Sprint Health Report — ${ctx.sprintName || report.sprintId}`);
  if (ctx.sprintGoal) lines.push(`**Goal:** ${ctx.sprintGoal}`);
  lines.push('');
  lines.push(`**Overall Health:** ${HEALTH_BADGE[report.overallHealth] || report.overallHealth}`);

  const gen = report.generatedAt ? new Date(report.generatedAt).toISOString() : 'n/a';
  const timeline =
    ctx.daysRemaining != null || ctx.percentComplete != null
      ? ` · ${ctx.daysRemaining ?? '?'} days remaining · ${ctx.percentComplete ?? '?'}% elapsed`
      : '';
  lines.push(`**Generated:** ${gen}${timeline}`);

  if (report.healthReconciliation?.note) {
    lines.push('');
    lines.push(`> ⚠️ ${report.healthReconciliation.note}`);
  }

  // Executive summary (LLM narrative)
  if (report.narrative?.executiveSummary) {
    lines.push('');
    lines.push('## Summary');
    lines.push(report.narrative.executiveSummary);
  }

  // Key engineering changes
  lines.push('');
  lines.push('## Key Engineering Changes');
  const changes = sections.keyChanges || [];
  if (changes.length === 0) {
    lines.push('_No engineering changes detected._');
  } else {
    changes.forEach((c) => {
      const repos = (c.affectedRepos || []).length ? ` (${c.affectedRepos.join(', ')})` : '';
      lines.push(`- **[${c.severity}]** ${c.description}${repos}`);
    });
  }

  // Top delivery risks
  lines.push('');
  lines.push('## Top Delivery Risks');
  const risks = sections.topRisks || [];
  if (risks.length === 0) {
    lines.push('_No prioritized delivery risks._');
  } else {
    risks.forEach((r, i) => {
      const inferred = r.inferred ? ' _(inferred)_' : '';
      lines.push(`${i + 1}. **${r.priority} · ${r.riskType}** — ${r.description}${inferred}`);
    });
  }

  // Recommended actions
  lines.push('');
  lines.push('## Recommended Actions');
  const actions = sections.recommendedActions || [];
  if (actions.length === 0) {
    lines.push('_No recommended actions._');
  } else {
    actions.forEach((a) => {
      lines.push(`- **[${a.priority} · ${a.urgency}] ${a.title}**`);
      lines.push(`  - ${a.action}`);
      if (a.expectedImpact) lines.push(`  - _Impact:_ ${a.expectedImpact}`);
      if ((a.suggestedCriteria || []).length) {
        lines.push(`  - _Who:_ ${a.suggestedCriteria.join('; ')}`);
      }
    });
  }

  // Changes since last execution (day-over-day)
  const dod = sections.changesSinceLast || [];
  lines.push('');
  lines.push('## Changes Since Last Report');
  if (dod.length === 0) {
    lines.push('_First report (no prior execution to compare) or no status changes._');
  } else {
    dod.forEach((c) => {
      lines.push(`- **${CHANGE_LABEL[c.change] || c.change}** (${c.kind}): ${c.description}`);
    });
  }

  // Overall outlook (LLM narrative)
  if (report.narrative?.overallOutlook) {
    lines.push('');
    lines.push('## Overall Outlook');
    lines.push(report.narrative.overallOutlook);
  }

  // Footer stats
  lines.push('');
  lines.push('---');
  lines.push(
    `_${stats.totalRisks || 0} risks · ${stats.p1Count || 0} P1 · ` +
    `${stats.totalRecommendations || 0} recommendations · ${stats.inferredCount || 0} inferred._`
  );

  return lines.join('\n');
}

module.exports = { renderMarkdown };
