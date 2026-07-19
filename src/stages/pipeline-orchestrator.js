const Sprint = require('../models/Sprint');
const ExecutionLog = require('../models/ExecutionLog');
const Stage1Collection = require('./stage1-collection');
const Stage2DriftDetection = require('./stage2-drift-detection');
const Stage2SprintAggregation = require('./stage2-sprint-aggregation');
const Stage3RiskAssessment = require('./stage3-risk-assessment');
const Stage3SprintRiskAggregation = require('./stage3-sprint-risk-aggregation');
const Stage4Recommendations = require('./stage4-recommendations');
const Stage5Report = require('./stage5-report');
const logger = require('../utils/logger');

const MAX_ATTEMPTS = 3;
const RETRY_DELAY_MS = 2000;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Pipeline Orchestrator (Phase 6)
 *
 * Runs the full 5-stage pipeline (7 execute() calls) for a sprint in ONE go,
 * triggered by a single request. Trigger-agnostic: a cron, a button, or curl
 * all look identical — hit POST /sprints/:id/run with a sprintId and the whole
 * pipeline runs.
 *
 * Design decisions (locked with the user 2026-07-19):
 *  - ONE executionId minted at the top and threaded through all 7 calls, so every
 *    record from a run (drifts/risks/recs/report + all logs) shares an id. Stages
 *    read their input by sprintId (latest data), so the shared id is for OUTPUT
 *    correlation and history, not input wiring.
 *  - Async: the route kicks off run() without awaiting and returns 202; progress
 *    is tracked via ExecutionLog (GET /run/:executionId). "Background" = same Node
 *    process after responding (fine for POC; a real queue is a later concern).
 *  - Retry-within-stage: each stage gets up to 3 attempts (short backoff). If a
 *    stage still fails, we write a `full_pipeline` / `failed` log with full detail
 *    and STOP — no downstream stage runs on missing input.
 *
 * Each stage persists to Mongo as it completes, so a failed run leaves earlier
 * stages' output intact and the next run re-collects fresh.
 */
class PipelineOrchestrator {
  /**
   * @param {Object} [stages] - optional stage-class overrides (for tests). Each
   *   must be a class with an async execute(sprintId, { executionId }). Defaults
   *   to the real stage classes.
   */
  constructor(stages = {}) {
    this.stages = {
      Stage1Collection: stages.Stage1Collection || Stage1Collection,
      Stage2DriftDetection: stages.Stage2DriftDetection || Stage2DriftDetection,
      Stage2SprintAggregation: stages.Stage2SprintAggregation || Stage2SprintAggregation,
      Stage3RiskAssessment: stages.Stage3RiskAssessment || Stage3RiskAssessment,
      Stage3SprintRiskAggregation: stages.Stage3SprintRiskAggregation || Stage3SprintRiskAggregation,
      Stage4Recommendations: stages.Stage4Recommendations || Stage4Recommendations,
      Stage5Report: stages.Stage5Report || Stage5Report,
    };
  }

  /**
   * The 7 ordered steps. Each is a thin thunk over a stage's execute(), all
   * receiving the same executionId.
   */
  _steps(sprintId, executionId) {
    const S = this.stages;
    return [
      { key: 'stage1_collection', label: 'Stage 1: Collection',
        run: () => new S.Stage1Collection().execute(sprintId, { executionId }) },
      { key: 'stage2_drift_detection', label: 'Stage 2: Drift detection',
        run: () => new S.Stage2DriftDetection().execute(sprintId, { executionId }) },
      { key: 'stage2_sprint_aggregation', label: 'Stage 2: Sprint aggregation',
        run: () => new S.Stage2SprintAggregation().execute(sprintId, { executionId }) },
      { key: 'stage3_risk_assessment', label: 'Stage 3: Risk assessment',
        run: () => new S.Stage3RiskAssessment().execute(sprintId, { executionId }) },
      { key: 'stage3_sprint_risk_aggregation', label: 'Stage 3: Sprint risk aggregation',
        run: () => new S.Stage3SprintRiskAggregation().execute(sprintId, { executionId }) },
      { key: 'stage4_recommendations', label: 'Stage 4: Recommendations',
        run: () => new S.Stage4Recommendations().execute(sprintId, { executionId }) },
      { key: 'stage5_report_generation', label: 'Stage 5: Report',
        run: () => new S.Stage5Report().execute(sprintId, { executionId }) },
    ];
  }

  /**
   * Run the full pipeline for a sprint.
   *
   * @param {string} sprintId
   * @param {Object} [options]
   * @param {string} [options.executionId] - pre-minted id (route mints it so it can
   *   return it in the 202 before run() resolves). Falls back to a fresh one.
   * @returns {Promise<Object>} run summary (also fully reflected in ExecutionLog)
   */
  async run(sprintId, options = {}) {
    const executionId = options.executionId || `exec_${Date.now()}`;
    const startTime = new Date();

    logger.info(`[Pipeline] Starting full run for sprint: ${sprintId} (exec: ${executionId})`);

    // Fail fast on an unknown sprint — nothing downstream can run.
    const sprint = await Sprint.findOne({ sprintId });
    if (!sprint) {
      await this._log({
        executionId, sprintId, stage: 'full_pipeline', phase: 'orchestration',
        status: 'failed', startTime, endTime: new Date(),
        error: `Sprint ${sprintId} not found`,
      });
      const err = new Error(`Sprint ${sprintId} not found`);
      err.code = 'sprint_not_found';
      throw err;
    }

    await this._log({
      executionId, sprintId, stage: 'full_pipeline', phase: 'orchestration',
      status: 'started', startTime,
    });

    const steps = this._steps(sprintId, executionId);
    const stageResults = {};
    let totalTokens = 0;

    for (const step of steps) {
      const outcome = await this._runStageWithRetry(step, { executionId, sprintId });

      stageResults[step.key] = {
        status: outcome.ok ? 'success' : 'failed',
        attempts: outcome.attempts,
        durationMs: outcome.durationMs,
        result: outcome.ok ? outcome.result : undefined,
        error: outcome.ok ? undefined : outcome.error,
      };

      // Stages report tokens in slightly different shapes; check all known spots.
      const r = outcome.result || {};
      totalTokens += r.totalTokens || r.tokensUsed || r.metrics?.totalTokens || r.summary?.totalTokens || 0;

      // Stop-on-failure: a failed stage starves everything downstream.
      if (!outcome.ok) {
        const endTime = new Date();
        logger.error(
          `[Pipeline] Halted at ${step.label} after ${outcome.attempts} attempts: ${outcome.error}`
        );
        await this._log({
          executionId, sprintId, stage: 'full_pipeline', phase: 'orchestration',
          status: 'failed', startTime, endTime, durationMs: endTime - startTime,
          error: `Halted at ${step.key}: ${outcome.error}`,
          errorDetails: { failedStage: step.key, attempts: outcome.attempts, stageResults },
          metrics: { totalTokens },
        });
        return {
          success: false,
          sprintId,
          executionId,
          failedStage: step.key,
          stageResults,
          totalTokens,
          durationMs: endTime - startTime,
        };
      }
    }

    const endTime = new Date();
    const durationMs = endTime - startTime;
    const reportId = stageResults.stage5_report_generation?.result?.reportId;

    logger.info(`[Pipeline] Full run complete for ${sprintId}: report=${reportId} (${durationMs}ms, ${totalTokens} tokens)`);

    await this._log({
      executionId, sprintId, stage: 'full_pipeline', phase: 'orchestration',
      status: 'success', startTime, endTime, durationMs,
      metrics: { totalTokens },
      metadata: { reportId, stagesRun: steps.length },
    });

    return {
      success: true,
      sprintId,
      executionId,
      reportId,
      stageResults,
      totalTokens,
      durationMs,
    };
  }

  /**
   * Run a single stage with up to MAX_ATTEMPTS attempts and short backoff.
   * Returns { ok, result?, error?, attempts, durationMs } — never throws.
   */
  async _runStageWithRetry(step, ctx) {
    const startTime = new Date();
    let lastError = null;

    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      try {
        logger.info(`[Pipeline] ${step.label} (attempt ${attempt}/${MAX_ATTEMPTS})`);
        const result = await step.run();
        return {
          ok: true,
          result,
          attempts: attempt,
          durationMs: new Date() - startTime,
        };
      } catch (error) {
        lastError = error;
        logger.warn(`[Pipeline] ${step.label} failed (attempt ${attempt}/${MAX_ATTEMPTS}): ${error.message}`);

        // Record each failed attempt against the stage for auditability.
        await this._log({
          executionId: ctx.executionId, sprintId: ctx.sprintId, stage: step.key,
          phase: 'pipeline_retry', status: 'failed',
          startTime, endTime: new Date(), attempts: attempt,
          error: error.message, errorDetails: { stack: error.stack },
        });

        if (attempt < MAX_ATTEMPTS) await sleep(RETRY_DELAY_MS * attempt);
      }
    }

    return {
      ok: false,
      error: lastError?.message || 'unknown error',
      attempts: MAX_ATTEMPTS,
      durationMs: new Date() - startTime,
    };
  }

  async _log(logData) {
    try {
      await new ExecutionLog(logData).save();
    } catch (err) {
      logger.error(`[Pipeline] Failed to write execution log: ${err.message}`);
    }
  }

  /**
   * Read the status of a pipeline run from ExecutionLog (for the status endpoint).
   * Returns per-stage status + the overall full_pipeline record.
   */
  static async getRunStatus(sprintId, executionId) {
    const logs = await ExecutionLog.find({ sprintId, executionId }).sort({ timestamp: 1 }).lean();
    if (!logs.length) return null;

    const pipeline = logs.filter((l) => l.stage === 'full_pipeline').pop() || null;

    // Latest status per stage (excluding the orchestration meta-record).
    const STAGE_ORDER = [
      'stage1_collection',
      'stage2_drift_detection',
      'stage2_sprint_aggregation',
      'stage3_risk_assessment',
      'stage3_sprint_risk_aggregation',
      'stage4_recommendations',
      'stage5_report_generation',
    ];
    const byStage = {};
    for (const l of logs) {
      if (l.stage === 'full_pipeline') continue;
      byStage[l.stage] = {
        status: l.status,
        attempts: l.attempts,
        durationMs: l.durationMs,
        error: l.error,
        timestamp: l.timestamp,
      };
    }

    const overall = pipeline
      ? pipeline.status
      : (Object.values(byStage).some((s) => s.status === 'failed') ? 'failed' : 'running');

    return {
      sprintId,
      executionId,
      overall, // running | success | failed
      reportId: pipeline?.metadata?.reportId,
      failedStage: pipeline?.errorDetails?.failedStage,
      totalTokens: pipeline?.metrics?.totalTokens,
      durationMs: pipeline?.durationMs,
      stages: STAGE_ORDER.map((key) => ({ stage: key, ...(byStage[key] || { status: 'pending' }) })),
    };
  }
}

module.exports = PipelineOrchestrator;
