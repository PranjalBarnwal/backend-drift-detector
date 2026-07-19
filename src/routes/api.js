const express = require('express');
const router = express.Router();
const logger = require('../utils/logger');
const Sprint = require('../models/Sprint');
const CurrentState = require('../models/CurrentState');
const NormalizedEvent = require('../models/NormalizedEvent');
const ExecutionLog = require('../models/ExecutionLog');
const Stage1Collection = require('../stages/stage1-collection');
const Stage2DriftDetection = require('../stages/stage2-drift-detection');
const Stage2SprintAggregation = require('../stages/stage2-sprint-aggregation');
const Stage3RiskAssessment = require('../stages/stage3-risk-assessment');
const Stage3SprintRiskAggregation = require('../stages/stage3-sprint-risk-aggregation');
const Stage4Recommendations = require('../stages/stage4-recommendations');
const Stage5Report = require('../stages/stage5-report');
const PipelineOrchestrator = require('../stages/pipeline-orchestrator');
const IssueDrift = require('../models/IssueDrift');
const SprintDrift = require('../models/SprintDrift');
const IssueRisk = require('../models/IssueRisk');
const SprintRisk = require('../models/SprintRisk');
const Recommendation = require('../models/Recommendation');
const Report = require('../models/Report');
const { renderMarkdown } = require('../utils/report-renderer');

// Welcome route
router.get('/', (req, res) => {
  res.json({
    message: 'Drift Detector API',
    version: '1.0.0',
    endpoints: {
      sprints: {
        create: 'POST /api/sprints',
        list: 'GET /api/sprints',
        get: 'GET /api/sprints/:id',
        update: 'PUT /api/sprints/:id',
      },
      pipeline: {
        stage1: 'POST /api/sprints/:id/collect',
        stage2: 'POST /api/sprints/:id/detect-drift',
        stage3: 'POST /api/sprints/:id/assess-risk',
        stage4: 'POST /api/sprints/:id/generate-recommendations',
        stage5: 'POST /api/sprints/:id/generate-report',
        fullPipeline: 'POST /api/sprints/:id/run',
        pipelineStatus: 'GET /api/sprints/:id/run/:executionId',
      },
      results: {
        events: 'GET /api/sprints/:id/events',
        state: 'GET /api/sprints/:id/state',
        drifts: 'GET /api/sprints/:id/drifts',
        driftSummary: 'GET /api/sprints/:id/drift-summary',
        risks: 'GET /api/sprints/:id/risks',
        riskSummary: 'GET /api/sprints/:id/risk-summary',
        recommendations: 'GET /api/sprints/:id/recommendations',
        recommendationSummary: 'GET /api/sprints/:id/recommendations/summary',
        report: 'GET /api/sprints/:id/report',
        reportHistory: 'GET /api/sprints/:id/report/history',
        logs: 'GET /api/sprints/:id/logs',
      },
    },
    status: 'operational',
  });
});

// ============================================================================
// SPRINT CRUD OPERATIONS
// ============================================================================

/**
 * POST /api/sprints
 * Create a new sprint
 */
router.post('/sprints', async (req, res, next) => {
  try {
    const { sprintId, name, goal, startDate, endDate, repos, teamMembers, teamStandards } = req.body;

    // Validation
    if (!sprintId || !name || !goal || !startDate || !endDate || !repos || repos.length === 0) {
      return res.status(400).json({
        success: false,
        error: 'Missing required fields: sprintId, name, goal, startDate, endDate, repos',
      });
    }

    // Check if sprint already exists
    const existing = await Sprint.findOne({ sprintId });
    if (existing) {
      return res.status(409).json({
        success: false,
        error: `Sprint ${sprintId} already exists`,
      });
    }

    // Create sprint
    const sprint = new Sprint({
      sprintId,
      name,
      goal,
      startDate: new Date(startDate),
      endDate: new Date(endDate),
      repos,
      teamMembers: teamMembers || [],
      teamStandards: teamStandards || {},
    });

    await sprint.save();

    logger.info(`Created sprint: ${sprintId}`);

    res.status(201).json({
      success: true,
      sprint,
    });

  } catch (error) {
    next(error);
  }
});

/**
 * GET /api/sprints
 * List all sprints
 */
router.get('/sprints', async (req, res, next) => {
  try {
    const sprints = await Sprint.find()
      .sort({ createdAt: -1 })
      .select('-__v');

    res.json({
      success: true,
      count: sprints.length,
      sprints,
    });

  } catch (error) {
    next(error);
  }
});

/**
 * GET /api/sprints/:id
 * Get sprint by ID
 */
router.get('/sprints/:id', async (req, res, next) => {
  try {
    const sprint = await Sprint.findOne({ sprintId: req.params.id });

    if (!sprint) {
      return res.status(404).json({
        success: false,
        error: 'Sprint not found',
      });
    }

    res.json({
      success: true,
      sprint,
    });

  } catch (error) {
    next(error);
  }
});

/**
 * PUT /api/sprints/:id
 * Update sprint configuration
 */
router.put('/sprints/:id', async (req, res, next) => {
  try {
    const sprint = await Sprint.findOne({ sprintId: req.params.id });

    if (!sprint) {
      return res.status(404).json({
        success: false,
        error: 'Sprint not found',
      });
    }

    // Update allowed fields
    const allowedUpdates = ['name', 'goal', 'startDate', 'endDate', 'repos', 'teamMembers', 'teamStandards', 'status'];
    Object.keys(req.body).forEach(key => {
      if (allowedUpdates.includes(key)) {
        sprint[key] = req.body[key];
      }
    });

    await sprint.save();

    logger.info(`Updated sprint: ${req.params.id}`);

    res.json({
      success: true,
      sprint,
    });

  } catch (error) {
    next(error);
  }
});

// ============================================================================
// STAGE 1: DATA COLLECTION
// ============================================================================

/**
 * POST /api/sprints/:id/collect
 * Run Stage 1 data collection
 */
router.post('/sprints/:id/collect', async (req, res, next) => {
  try {
    const sprintId = req.params.id;

    // Verify sprint exists
    const sprint = await Sprint.findOne({ sprintId });
    if (!sprint) {
      return res.status(404).json({
        success: false,
        error: 'Sprint not found',
      });
    }

    logger.info(`Starting Stage 1 collection for sprint: ${sprintId}`);

    // Execute Stage 1
    const stage1 = new Stage1Collection();
    const result = await stage1.execute(sprintId);

    res.json({
      success: true,
      message: 'Stage 1 collection completed',
      result,
    });

  } catch (error) {
    next(error);
  }
});

// ============================================================================
// STAGE 2: DRIFT DETECTION
// ============================================================================

/**
 * POST /api/sprints/:id/detect-drift
 * Run Stage 2 issue-level drift detection
 */
router.post('/sprints/:id/detect-drift', async (req, res, next) => {
  try {
    const sprintId = req.params.id;

    const sprint = await Sprint.findOne({ sprintId });
    if (!sprint) {
      return res.status(404).json({
        success: false,
        error: 'Sprint not found',
      });
    }

    logger.info(`Starting Stage 2 drift detection for sprint: ${sprintId}`);

    // Share one executionId across issue-level detection and aggregation
    const executionId = `exec_${Date.now()}`;

    const stage2 = new Stage2DriftDetection();
    const issueResult = await stage2.execute(sprintId, { executionId });

    // Roll issue-level drifts up into a sprint-level SprintDrift
    const aggregation = new Stage2SprintAggregation();
    const sprintResult = await aggregation.execute(sprintId, { executionId });

    res.json({
      success: true,
      message: 'Stage 2 drift detection completed',
      result: {
        issueLevel: issueResult,
        sprintLevel: sprintResult,
      },
    });

  } catch (error) {
    next(error);
  }
});

/**
 * GET /api/sprints/:id/drifts
 * Get detected issue-level drifts for a sprint
 */
router.get('/sprints/:id/drifts', async (req, res, next) => {
  try {
    const { severity, driftType, driftStatus, repo } = req.query;

    const drifts = await IssueDrift.getForSprint(req.params.id, {
      severity, driftType, driftStatus, repo,
    });

    res.json({
      success: true,
      count: drifts.length,
      drifts,
    });

  } catch (error) {
    next(error);
  }
});

/**
 * GET /api/sprints/:id/drift-summary
 * Get the latest sprint-level drift aggregation (SprintDrift)
 */
router.get('/sprints/:id/drift-summary', async (req, res, next) => {
  try {
    const sprintDrift = await SprintDrift.getLatest(req.params.id);

    if (!sprintDrift) {
      return res.status(404).json({
        success: false,
        error: 'No sprint drift aggregation found. Run drift detection first.',
      });
    }

    res.json({
      success: true,
      sprintDrift,
    });

  } catch (error) {
    next(error);
  }
});

// ============================================================================
// STAGE 3: RISK ASSESSMENT
// ============================================================================

/**
 * POST /api/sprints/:id/assess-risk
 * Run Stage 3: issue-level delivery risk assessment + sprint-level aggregation.
 * Requires Stage 2 drifts to already exist.
 */
router.post('/sprints/:id/assess-risk', async (req, res, next) => {
  try {
    const sprintId = req.params.id;

    const sprint = await Sprint.findOne({ sprintId });
    if (!sprint) {
      return res.status(404).json({
        success: false,
        error: 'Sprint not found',
      });
    }

    logger.info(`Starting Stage 3 risk assessment for sprint: ${sprintId}`);

    // Share one executionId across issue-level assessment and aggregation
    const executionId = `exec_${Date.now()}`;

    const stage3 = new Stage3RiskAssessment();
    const issueResult = await stage3.execute(sprintId, { executionId });

    // Roll issue-level risks up into a sprint-level SprintRisk
    const aggregation = new Stage3SprintRiskAggregation();
    const sprintResult = await aggregation.execute(sprintId, { executionId });

    res.json({
      success: true,
      message: 'Stage 3 risk assessment completed',
      result: {
        issueLevel: issueResult,
        sprintLevel: sprintResult,
      },
    });

  } catch (error) {
    next(error);
  }
});

/**
 * GET /api/sprints/:id/risks
 * Get issue-level delivery risks for a sprint
 */
router.get('/sprints/:id/risks', async (req, res, next) => {
  try {
    const { severity, riskType, riskStatus, priority, repo } = req.query;

    const risks = await IssueRisk.getForSprint(req.params.id, {
      severity, riskType, riskStatus, priority, repo,
    });

    res.json({
      success: true,
      count: risks.length,
      risks,
    });

  } catch (error) {
    next(error);
  }
});

/**
 * GET /api/sprints/:id/risk-summary
 * Get the latest sprint-level risk aggregation (SprintRisk)
 */
router.get('/sprints/:id/risk-summary', async (req, res, next) => {
  try {
    const sprintRisk = await SprintRisk.getLatest(req.params.id);

    if (!sprintRisk) {
      return res.status(404).json({
        success: false,
        error: 'No sprint risk aggregation found. Run risk assessment first.',
      });
    }

    res.json({
      success: true,
      sprintRisk,
    });

  } catch (error) {
    next(error);
  }
});

// ============================================================================
// STAGE 4: RECOMMENDATIONS
// ============================================================================

/**
 * POST /api/sprints/:id/generate-recommendations
 * Run Stage 4: generate generic, actionable recommendations from prioritized
 * delivery risks. Requires Stage 3 risk assessment to already exist.
 * Optional body: { priorities: ['P1','P2'], includeP3: false }
 */
router.post('/sprints/:id/generate-recommendations', async (req, res, next) => {
  try {
    const sprintId = req.params.id;

    const sprint = await Sprint.findOne({ sprintId });
    if (!sprint) {
      return res.status(404).json({
        success: false,
        error: 'Sprint not found',
      });
    }

    logger.info(`Starting Stage 4 recommendations for sprint: ${sprintId}`);

    const { priorities, includeP3 } = req.body || {};
    const stage4 = new Stage4Recommendations();
    const result = await stage4.execute(sprintId, { priorities, includeP3 });

    res.json({
      success: true,
      message: 'Stage 4 recommendations completed',
      result,
    });

  } catch (error) {
    // A missing SprintRisk is a client-actionable state, not a server fault.
    if (/run Stage 3/i.test(error.message)) {
      return res.status(404).json({ success: false, error: error.message });
    }
    next(error);
  }
});

/**
 * GET /api/sprints/:id/recommendations
 * Get recommendations for a sprint (filters: priority, urgency, type)
 */
router.get('/sprints/:id/recommendations', async (req, res, next) => {
  try {
    const { priority, urgency, type } = req.query;

    const recommendations = await Recommendation.getForSprint(req.params.id, {
      priority, urgency, type,
    });

    res.json({
      success: true,
      count: recommendations.length,
      recommendations,
    });

  } catch (error) {
    next(error);
  }
});

/**
 * GET /api/sprints/:id/recommendations/summary
 * Aggregate counts by priority / urgency / type for the latest execution.
 */
router.get('/sprints/:id/recommendations/summary', async (req, res, next) => {
  try {
    const sprintId = req.params.id;
    const latest = await Recommendation.getLatest(sprintId);

    if (!latest) {
      return res.status(404).json({
        success: false,
        error: 'No recommendations found. Run recommendation generation first.',
      });
    }

    // Summarize only the latest execution's recommendations.
    const recs = await Recommendation.find({ sprintId, executionId: latest.executionId });

    const byPriority = {};
    const byUrgency = {};
    const byType = {};
    let inferredCount = 0;
    let confidenceSum = 0;
    recs.forEach((r) => {
      byPriority[r.priority] = (byPriority[r.priority] || 0) + 1;
      byUrgency[r.urgency] = (byUrgency[r.urgency] || 0) + 1;
      byType[r.type] = (byType[r.type] || 0) + 1;
      if (r.inferred) inferredCount++;
      confidenceSum += r.confidence || 0;
    });

    res.json({
      success: true,
      summary: {
        executionId: latest.executionId,
        total: recs.length,
        byPriority,
        byUrgency,
        byType,
        inferredCount,
        avgConfidence: recs.length ? +(confidenceSum / recs.length).toFixed(2) : 0,
      },
    });

  } catch (error) {
    next(error);
  }
});

/**
 * POST /api/sprints/:id/generate-report
 * Run Stage 5: assemble the sprint health report from Stage 2-4 outputs and
 * generate the executive narrative. Requires Stage 3 risk assessment to exist.
 * Optional body: { executionId }
 */
router.post('/sprints/:id/generate-report', async (req, res, next) => {
  try {
    const sprintId = req.params.id;

    const sprint = await Sprint.findOne({ sprintId });
    if (!sprint) {
      return res.status(404).json({ success: false, error: 'Sprint not found' });
    }

    logger.info(`Starting Stage 5 report generation for sprint: ${sprintId}`);

    const { executionId } = req.body || {};
    const stage5 = new Stage5Report();
    const result = await stage5.execute(sprintId, { executionId });

    res.json({
      success: true,
      message: 'Stage 5 report generated',
      result,
    });
  } catch (error) {
    // Missing Stage 3 output is a client-actionable state, not a server fault.
    if (error.code === 'no_sprint_risk' || /run Stage 3/i.test(error.message)) {
      return res.status(404).json({ success: false, error: error.message });
    }
    next(error);
  }
});

/**
 * GET /api/sprints/:id/report
 * Serve the latest stored report. Combines the stored ingredients into a
 * presentable view (mimics what a frontend will do) — no recompute, no LLM.
 * ?format=markdown returns only the rendered markdown string.
 */
router.get('/sprints/:id/report', async (req, res, next) => {
  try {
    const sprintId = req.params.id;
    const report = await Report.getLatest(sprintId);

    if (!report) {
      return res.status(404).json({
        success: false,
        error: 'No report found. Run report generation first.',
      });
    }

    const markdown = renderMarkdown(report);

    if (req.query.format === 'markdown') {
      res.type('text/markdown').send(markdown);
      return;
    }

    res.json({
      success: true,
      report,
      markdown,
    });
  } catch (error) {
    next(error);
  }
});

/**
 * GET /api/sprints/:id/report/history
 * Historical reports (audit trail of sprint health across executions).
 */
router.get('/sprints/:id/report/history', async (req, res, next) => {
  try {
    const limit = parseInt(req.query.limit, 10) || 10;
    const reports = await Report.getHistory(req.params.id, limit);

    res.json({
      success: true,
      count: reports.length,
      reports,
    });
  } catch (error) {
    next(error);
  }
});

// ============================================================================
// FULL PIPELINE (Stages 1-5, one call)
// ============================================================================

/**
 * POST /api/sprints/:id/run
 * Trigger the FULL pipeline (Stages 1→5) for a sprint. Trigger-agnostic: a cron,
 * a button, or curl all hit this. Async: mints an executionId, kicks off the run
 * in the background, and returns 202 immediately. Poll status at
 * GET /sprints/:id/run/:executionId.
 */
router.post('/sprints/:id/run', async (req, res, next) => {
  try {
    const sprintId = req.params.id;

    const sprint = await Sprint.findOne({ sprintId });
    if (!sprint) {
      return res.status(404).json({ success: false, error: 'Sprint not found' });
    }

    const executionId = `exec_${Date.now()}`;
    logger.info(`Triggering full pipeline for sprint: ${sprintId} (executionId=${executionId})`);

    // Fire-and-forget: run in the background. run() never throws (failures are
    // captured in ExecutionLog + the result), so this cannot become an
    // unhandled rejection. The caller polls status separately.
    const orchestrator = new PipelineOrchestrator();
    orchestrator.run(sprintId, { executionId }).catch((err) => {
      logger.error(`[Pipeline] Unexpected background error for ${sprintId}: ${err.message}`);
    });

    res.status(202).json({
      success: true,
      message: 'Pipeline started',
      sprintId,
      executionId,
      statusUrl: `/api/sprints/${sprintId}/run/${executionId}`,
    });
  } catch (error) {
    next(error);
  }
});

/**
 * GET /api/sprints/:id/run/:executionId
 * Poll the status of a pipeline run (per-stage status from ExecutionLog).
 */
router.get('/sprints/:id/run/:executionId', async (req, res, next) => {
  try {
    const { id: sprintId, executionId } = req.params;
    const status = await PipelineOrchestrator.getRunStatus(sprintId, executionId);

    if (!status) {
      return res.status(404).json({
        success: false,
        error: 'No pipeline run found for that executionId.',
      });
    }

    res.json({ success: true, status });
  } catch (error) {
    next(error);
  }
});

// ============================================================================
// RESULTS & DATA RETRIEVAL
// ============================================================================

/**
 * GET /api/sprints/:id/events
 * Get normalized events for a sprint
 */
router.get('/sprints/:id/events', async (req, res, next) => {
  try {
    const { limit = 100, skip = 0, eventType } = req.query;

    const query = { sprintId: req.params.id };
    if (eventType) {
      query.eventType = eventType;
    }

    const events = await NormalizedEvent.find(query)
      .sort({ timestamp: -1 })
      .limit(parseInt(limit))
      .skip(parseInt(skip))
      .select('-__v');

    const total = await NormalizedEvent.countDocuments(query);

    res.json({
      success: true,
      count: events.length,
      total,
      events,
    });

  } catch (error) {
    next(error);
  }
});

/**
 * GET /api/sprints/:id/state
 * Get current state for all entities in a sprint
 */
router.get('/sprints/:id/state', async (req, res, next) => {
  try {
    const { entityType, state } = req.query;

    const query = { sprintId: req.params.id };
    if (entityType) query.entityType = entityType;
    if (state) query.state = state;

    const states = await CurrentState.find(query)
      .sort({ 'activity.lastActivityAt': -1 })
      .select('-__v');

    res.json({
      success: true,
      count: states.length,
      states,
    });

  } catch (error) {
    next(error);
  }
});

/**
 * GET /api/sprints/:id/logs
 * Get execution logs for a sprint
 */
router.get('/sprints/:id/logs', async (req, res, next) => {
  try {
    const logs = await ExecutionLog.find({ sprintId: req.params.id })
      .sort({ timestamp: -1 })
      .limit(50)
      .select('-__v');

    res.json({
      success: true,
      count: logs.length,
      logs,
    });

  } catch (error) {
    next(error);
  }
});

module.exports = router;
