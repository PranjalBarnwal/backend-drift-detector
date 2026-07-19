const ExecutionLog = require('../models/ExecutionLog');
const Report = require('../models/Report');
const ReportContextBuilder = require('../utils/report-context-builder');
const LLMService = require('../services/llm-service');
const logger = require('../utils/logger');

/**
 * Stage 5: Report Generation
 *
 * Transforms the structured outputs of Stages 2-4 into a concise, TPM-ready
 * sprint health report. Stage 5 performs NO new analysis:
 *   - every structured section is copied verbatim from stored drift/risk/rec data
 *     (assembled by ReportContextBuilder)
 *   - the ONLY LLM step writes the prose narrative (executive summary + outlook)
 *   - the assembled report (narrative included) is PERSISTED so serving is a pure
 *     read/combine — no recompute, no repeat LLM cost
 *
 * Idempotent per executionId (re-running overwrites the current execution).
 */
class Stage5Report {
  constructor() {
    this.contextBuilder = new ReportContextBuilder();
    this.llmService = null;
    this.tokensUsed = 0;
    this.llmCalls = 0;
  }

  _getLLM() {
    if (this.llmService) return this.llmService;
    if (!process.env.OPENAI_API_KEY) {
      logger.warn('[Stage 5] OPENAI_API_KEY not set — report will have an empty narrative');
      return null;
    }
    this.llmService = new LLMService();
    return this.llmService;
  }

  /**
   * Generate the sprint health report.
   *
   * @param {string} sprintId
   * @param {Object} [options]
   * @param {string} [options.executionId] - defaults to the risk assessment's execution
   */
  async execute(sprintId, options = {}) {
    const startTime = new Date();
    logger.info(`[Stage 5] Starting report generation for sprint: ${sprintId}`);

    // 1. Assemble every structured ingredient (no LLM, no new analysis).
    const context = await this.contextBuilder.build(sprintId);

    // A report requires a Stage 3 risk assessment. Missing → client-actionable.
    if (context.empty) {
      logger.info(`[Stage 5] ${context.message}`);
      const err = new Error(context.message);
      err.code = context.reason;
      throw err;
    }

    // Align the report to the risk assessment's execution unless overridden.
    const executionId = options.executionId || context.executionId || `exec_${Date.now()}`;

    await this._log({
      executionId, sprintId, stage: 'stage5_report_generation',
      phase: 'report_generation', status: 'started', startTime,
    });

    try {
      // 2. LLM narrative — the ONLY generative step. Falls back to empty prose.
      let narrativeResult = { narrative: { executiveSummary: '', overallOutlook: '' }, llmMetadata: {} };
      const llm = this._getLLM();
      if (llm) {
        narrativeResult = await llm.generateReportNarrative(context);
        this.llmCalls++;
        this.tokensUsed += narrativeResult.llmMetadata?.tokensUsed || 0;
      }

      // 3. Name guard: the narrative is LLM prose and could echo a person name
      // from an upstream risk description (Stage 3 has no name guard). Scrub it
      // to honour the "no names" product decision, mirroring Stage 4.
      const rawNarrative = narrativeResult.narrative || { executiveSummary: '', overallOutlook: '' };
      const teamUsernames = context.teamUsernames || [];
      const narrative = {
        executiveSummary: this._scrubNames(rawNarrative.executiveSummary, teamUsernames),
        overallOutlook: this._scrubNames(rawNarrative.overallOutlook, teamUsernames),
      };

      // 4. Assemble + persist the fully-formed report (idempotent per execution).
      await Report.deleteMany({ sprintId, executionId });

      const reportId = `report_${sprintId}_${executionId}`;
      const doc = new Report({
        reportId,
        sprintId,
        executionId,
        overallHealth: context.overallHealth,
        healthReconciliation: context.healthReconciliation || undefined,
        narrative,
        sections: context.sections,
        stats: context.stats,
        sprintContext: context.sprintContext,
        sourceRefs: context.sourceRefs,
        llmMetadata: narrativeResult.llmMetadata || {},
        previousReportId: context.previousReportId || undefined,
        generatedAt: new Date(),
      });
      await doc.save();

      const endTime = new Date();
      const durationMs = endTime - startTime;
      logger.info(
        `[Stage 5] Report complete: ${reportId} (health=${context.overallHealth}, ` +
        `${context.sections.recommendedActions.length} actions, ${durationMs}ms)`
      );

      await this._log({
        executionId, sprintId, stage: 'stage5_report_generation',
        phase: 'report_generation', status: 'success',
        startTime, endTime, durationMs,
        metrics: { itemsProcessed: 1, llmCalls: this.llmCalls, totalTokens: this.tokensUsed },
        metadata: {
          overallHealth: context.overallHealth,
          narrativeEmpty: !narrative.executiveSummary,
        },
      });

      return {
        success: true,
        sprintId,
        executionId,
        reportId,
        overallHealth: context.overallHealth,
        sectionsCount: {
          keyChanges: context.sections.keyChanges.length,
          topRisks: context.sections.topRisks.length,
          recommendedActions: context.sections.recommendedActions.length,
          changesSinceLast: context.sections.changesSinceLast.length,
        },
        narrativeGenerated: !!narrative.executiveSummary,
        totalTokens: this.tokensUsed,
        durationMs,
      };
    } catch (error) {
      logger.error(`[Stage 5] Execution failed: ${error.message}`);
      await this._log({
        executionId, sprintId, stage: 'stage5_report_generation',
        phase: 'report_generation', status: 'failed', startTime,
        endTime: new Date(), error: error.message,
      });
      throw error;
    }
  }

  /**
   * Remove @mentions and any known team usernames from narrative prose, replacing
   * them with a generic placeholder. Mirrors Stage 4's guard so no person name
   * reaches the report. Returns the scrubbed string.
   */
  _scrubNames(text, teamUsernames = []) {
    if (typeof text !== 'string' || text.length === 0) return text || '';
    let out = text.replace(/@[A-Za-z0-9_-]+/g, 'the appropriate person');
    for (const name of teamUsernames) {
      if (!name) continue;
      const re = new RegExp(`\\b${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'gi');
      out = out.replace(re, 'an engineer');
    }
    return out;
  }

  async _log(logData) {
    try {
      await new ExecutionLog(logData).save();
    } catch (err) {
      logger.error(`[Stage 5] Failed to write execution log: ${err.message}`);
    }
  }
}

module.exports = Stage5Report;
