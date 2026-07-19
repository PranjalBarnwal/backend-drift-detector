const OpenAI = require('openai');
const logger = require('../utils/logger');

/**
 * LLM Service for Drift Detection
 * Uses OpenAI GPT models to analyze comments and detect drift patterns
 */
class LLMService {
  constructor() {
    if (!process.env.OPENAI_API_KEY) {
      throw new Error('OPENAI_API_KEY not found in environment');
    }

    this.client = new OpenAI({
      apiKey: process.env.OPENAI_API_KEY,
    });

    this.modelCheap = process.env.OPENAI_MODEL_CHEAP || 'gpt-5.4-nano';
    this.modelSmart = process.env.OPENAI_MODEL_SMART || 'gpt-5.4-mini';
    this.maxRetries = parseInt(process.env.OPENAI_MAX_RETRIES) || 3;
    this.retryDelay = parseInt(process.env.OPENAI_RETRY_DELAY) || 1000;

    logger.info('[LLM] Service initialized');
    logger.info(`[LLM] Cheap model: ${this.modelCheap}`);
    logger.info(`[LLM] Smart model: ${this.modelSmart}`);
  }

  /**
   * Analyze entity comments to detect drifts
   * Uses cheap model (gpt-5.4-nano) for cost efficiency
   * 
   * @param {Object} entity - Current state of the issue/PR
   * @param {Array} comments - Comments on the entity
   * @param {Object} teamStandards - Team's execution standards
   * @param {Object} previousDrift - Yesterday's drift detection (Stage 2 output from Day N-1)
   * @param {Object} previousReport - Yesterday's final report (Stage 5 output from Day N-1)
   */
  async analyzeComments(entity, comments, teamStandards, previousDrift = null, previousReport = null) {
    const startTime = Date.now();
    
    try {
      logger.info(`[LLM] Analyzing comments for ${entity.repoOwner}/${entity.repoName}#${entity.entityNumber}`);
      
      if (previousDrift) {
        logger.debug(`[LLM] Including previous drift context from ${previousDrift.detectedAt || 'yesterday'}`);
      }
      
      // Build prompt with historical context
      const prompt = this._buildCommentAnalysisPrompt(
        entity, 
        comments, 
        teamStandards, 
        previousDrift, 
        previousReport
      );
      
      // Call LLM with retry logic
      const response = await this._callLLM(
        this.modelCheap,
        prompt,
        'analyzeComments'
      );

      const latencyMs = Date.now() - startTime;
      
      logger.info(`[LLM] Analysis complete (${latencyMs}ms, ${response.tokensUsed} tokens)`);
      
      return {
        drifts: response.data.drifts || [],
        reasoning: response.data.reasoning || '',
        confidence: response.data.confidence || 0,
        llmMetadata: {
          model: this.modelCheap,
          tokensUsed: response.tokensUsed,
          latencyMs,
        },
      };

    } catch (error) {
      logger.error(`[LLM] Failed to analyze comments:`, error.message);
      
      return {
        drifts: [],
        reasoning: 'LLM analysis failed',
        confidence: 0,
        llmMetadata: {
          model: this.modelCheap,
          tokensUsed: 0,
          latencyMs: Date.now() - startTime,
          error: error.message,
        },
      };
    }
  }

  /**
   * Analyze sprint-level drift patterns
   * Uses smart model (gpt-5.4-mini) for better aggregation
   * 
   * @param {Array} issueDrifts - Today's issue-level drifts
   * @param {Object} sprintMetadata - Sprint configuration
   * @param {Object} previousSprintDrift - Yesterday's sprint drift (Stage 2 output from Day N-1)
   * @param {Object} previousSprintReport - Yesterday's final sprint report (Stage 5 output from Day N-1)
   */
  async analyzeSprint(issueDrifts, sprintMetadata, previousSprintDrift = null, previousSprintReport = null) {
    const startTime = Date.now();
    
    try {
      logger.info(`[LLM] Analyzing sprint patterns for ${sprintMetadata.sprintId}`);
      
      if (previousSprintDrift) {
        logger.debug(`[LLM] Including previous sprint drift from ${previousSprintDrift.detectedAt || 'yesterday'}`);
      }
      
      // Build prompt with historical context
      const prompt = this._buildSprintAnalysisPrompt(
        issueDrifts, 
        sprintMetadata, 
        previousSprintDrift, 
        previousSprintReport
      );
      
      // Call LLM with retry logic
      const response = await this._callLLM(
        this.modelSmart,
        prompt,
        'analyzeSprint'
      );

      const latencyMs = Date.now() - startTime;
      
      logger.info(`[LLM] Sprint analysis complete (${latencyMs}ms, ${response.tokensUsed} tokens)`);
      
      return {
        patterns: response.data.patterns || [],
        overallHealth: response.data.overallHealth || 'unknown',
        crossRepoIssues: response.data.crossRepoIssues || [],
        confidence: response.data.confidence || 0,
        llmMetadata: {
          model: this.modelSmart,
          tokensUsed: response.tokensUsed,
          latencyMs,
        },
      };

    } catch (error) {
      logger.error(`[LLM] Failed to analyze sprint:`, error.message);
      
      return {
        patterns: [],
        overallHealth: 'unknown',
        crossRepoIssues: [],
        confidence: 0,
        llmMetadata: {
          model: this.modelSmart,
          tokensUsed: 0,
          latencyMs: Date.now() - startTime,
          error: error.message,
        },
      };
    }
  }

  /**
   * Stage 3: Assess DELIVERY risk for a single entity (holistic, all drifts
   * together). Uses the cheap model. Answers "what happens to sprint delivery
   * if these drifts stay unchanged?" — NOT "what changed?".
   *
   * @param {Object} context - Output of RiskContextBuilder.build()
   * @returns {Object} { risks, reasoning, llmMetadata }
   */
  async assessIssueRisk(context) {
    const startTime = Date.now();
    const { entity } = context;

    try {
      logger.info(`[LLM] Assessing risk for ${entity.repoOwner}/${entity.repoName}#${entity.entityNumber}`);

      const prompt = this._buildIssueRiskPrompt(context);
      const response = await this._callLLM(this.modelCheap, prompt, 'assessIssueRisk');
      const latencyMs = Date.now() - startTime;

      logger.info(`[LLM] Risk assessment complete (${latencyMs}ms, ${response.tokensUsed} tokens)`);

      return {
        risks: response.data.risks || [],
        reasoning: response.data.reasoning || '',
        llmMetadata: {
          model: this.modelCheap,
          tokensUsed: response.tokensUsed,
          latencyMs,
        },
      };
    } catch (error) {
      logger.error(`[LLM] Failed to assess issue risk:`, error.message);
      return {
        risks: [],
        reasoning: 'LLM risk assessment failed',
        llmMetadata: {
          model: this.modelCheap,
          tokensUsed: 0,
          latencyMs: Date.now() - startTime,
          error: error.message,
        },
      };
    }
  }

  /**
   * Stage 3: Aggregate per-entity risks into sprint-wide risks + prioritization.
   * Uses the smart model. Identifies top patterns, the #1 threat, assigns
   * P1/P2/P3, and assesses overall delivery risk level.
   *
   * @param {Array} issueRisks - IssueRisk documents for the execution
   * @param {Object} sprintMetadata - Sprint doc
   * @param {Object} summary - Deterministic summary stats
   * @param {Object} previousSprintRisk - Yesterday's SprintRisk (optional)
   * @returns {Object} { sprintRisks, prioritizedRisks, topThreat, overallRiskLevel, llmMetadata }
   */
  async aggregateSprintRisks(issueRisks, sprintMetadata, summary, previousSprintRisk = null) {
    const startTime = Date.now();

    try {
      logger.info(`[LLM] Aggregating sprint risks for ${sprintMetadata.sprintId}`);

      const prompt = this._buildSprintRiskPrompt(issueRisks, sprintMetadata, summary, previousSprintRisk);
      const response = await this._callLLM(this.modelSmart, prompt, 'aggregateSprintRisks');
      const latencyMs = Date.now() - startTime;

      logger.info(`[LLM] Sprint risk aggregation complete (${latencyMs}ms, ${response.tokensUsed} tokens)`);

      return {
        sprintRisks: response.data.sprintRisks || [],
        prioritizedRisks: response.data.prioritizedRisks || [],
        topThreat: response.data.topThreat || null,
        overallRiskLevel: response.data.overallRiskLevel || 'unknown',
        llmMetadata: {
          model: this.modelSmart,
          tokensUsed: response.tokensUsed,
          latencyMs,
        },
      };
    } catch (error) {
      logger.error(`[LLM] Failed to aggregate sprint risks:`, error.message);
      return {
        sprintRisks: [],
        prioritizedRisks: [],
        topThreat: null,
        overallRiskLevel: 'unknown',
        llmMetadata: {
          model: this.modelSmart,
          tokensUsed: 0,
          latencyMs: Date.now() - startTime,
          error: error.message,
        },
      };
    }
  }

  /**
   * Stage 4: Generate GENERIC, actionable recommendations from prioritized risks.
   * Uses the smart model, one holistic call over all target (P1/P2) risks.
   * Recommendations are role/skill-based — never name people.
   *
   * @param {Object} context - from RecommendationContextBuilder.build()
   * @returns {Object} { recommendations[], llmMetadata }
   */
  async generateRecommendations(context) {
    const startTime = Date.now();

    try {
      logger.info(`[LLM] Generating recommendations for ${context.sprintId}`);

      const prompt = this._buildRecommendationPrompt(context);
      const response = await this._callLLM(this.modelSmart, prompt, 'generateRecommendations');
      const latencyMs = Date.now() - startTime;

      logger.info(`[LLM] Recommendations complete (${latencyMs}ms, ${response.tokensUsed} tokens)`);

      return {
        recommendations: response.data.recommendations || [],
        llmMetadata: {
          model: this.modelSmart,
          tokensUsed: response.tokensUsed,
          latencyMs,
        },
      };
    } catch (error) {
      logger.error(`[LLM] Failed to generate recommendations:`, error.message);
      return {
        recommendations: [],
        llmMetadata: {
          model: this.modelSmart,
          tokensUsed: 0,
          latencyMs: Date.now() - startTime,
          error: error.message,
        },
      };
    }
  }

  /**
   * Build the recommendation prompt (Stage 4, smart model).
   * Hard rule: GENERIC output — roles/skills, never names. Every rec must cite
   * the riskId(s) it addresses so recommendations stay traceable.
   */
  _buildRecommendationPrompt(context) {
    const { sprint, overallRiskLevel, topThreat, sprintRisks, risksToAddress } = context;

    const sprintInfo = `
Sprint: ${sprint.name}
Goal: ${sprint.goal}
Timeline: ${sprint.startDate} to ${sprint.endDate} (${sprint.daysRemaining ?? 'n/a'} days remaining, ${sprint.percentComplete ?? 'n/a'}% elapsed)
Overall risk level: ${overallRiskLevel}
Repositories (with roles): ${(sprint.repos || []).map(r => `${r.repoFullName}=${r.role}`).join(', ') || 'n/a'}
`.trim();

    const threatInfo = topThreat
      ? `#1 THREAT: ${topThreat.riskType} (${topThreat.severity}) — ${topThreat.description}`
      : 'No single top threat identified.';

    const riskLines = (risksToAddress || []).map((r) => {
      const pr = r.entityState?.prDetails;
      const prBits = pr
        ? ` prState[draft=${pr.draft} review=${pr.reviewState} ci=${pr.ciStatus} mergeable=${pr.mergeable}]`
        : '';
      const labels = (r.entityState?.labels || []).join(',') || 'none';
      return `
- riskId=${r.riskId} priority=${r.priority} type=${r.primaryRiskType} severity=${r.entitySeverity}
  entity=${r.repoFullName}#${r.entityNumber} repoRole=${r.repoRole || 'unknown'} "${r.entityTitle}"
  labels=[${labels}]${prBits}
  deliveryImpact: ${r.deliveryImpact}
  driftIds: ${(r.supportingDriftIds || []).join(', ') || 'none'}`.trim();
    }).join('\n\n') || 'No P1/P2 risks to address.';

    return `
You are a Technical Program Manager advising on how to protect sprint delivery.

You are given the prioritized delivery risks for this sprint. Produce concrete,
GENERIC recommendations: tell the TPM WHAT to do and WHY, and describe the ROLE or
SKILLS of who should act — but NEVER name a person or use @mentions. You have no
people directory; give the TPM criteria to pick the right person themselves.

GOOD: "Route the frontend auth PR to a reviewer with authentication/security
       expertise so backend integration can proceed."
BAD:  "Ask Alice to review PR #4." (names a person — not allowed)

SPRINT CONTEXT:
${sprintInfo}

${threatInfo}

PRIORITIZED RISKS TO ADDRESS (P1/P2):
${riskLines}

YOUR TASK:
For the risks above, produce a FOCUSED, MINIMAL set of recommendations — aggressively
group related risks into one coordination recommendation. Prefer 3-4 strong actions
over many small ones. Each recommendation MUST:
- pick a "type" from: expedite_review, reassign_review, assign_work,
  unblock_dependency, schedule_coordination, escalate_blocker, investigate_ci,
  descope_work, expedite_merge, monitor
- give a short "title" (<=60 chars) and a generic "action" (role/skill-based),
  where "action" is ONE imperative sentence (<=20 words) — what to do, no preamble
- set "urgency" (immediate | soon | monitor)
- give "expectedImpact" (ONE short clause, <=12 words: what improves if acted on)
- give "suggestedCriteria": AT MOST 2 short role/skill descriptors (e.g.
  ["reviewer with frontend/auth expertise"]) — NO names, no full sentences
- give "reasoning" and "rationale" { whyThisAction, whySkills, whyUrgent }
- cite "addressesRiskIds": the riskId value(s) above this rec addresses — REQUIRED
- list "targetEntities": [{ repo, number }] the rec concerns
- give "confidence" (0.0-1.0) and "confidenceReasoning"

Respond in JSON:
{
  "recommendations": [
    {
      "type": "unblock_dependency",
      "title": "Unblock payments checkout on the /charge dependency",
      "action": "Escalate the cross-team dependency on the payments API /charge endpoint; get a committed ETA or a stub so integration can proceed.",
      "urgency": "immediate",
      "expectedImpact": "Unblocks the sprint's core checkout flow and its merge path.",
      "suggestedCriteria": ["backend engineer familiar with the payments API"],
      "reasoning": "...",
      "rationale": { "whyThisAction": "...", "whySkills": "...", "whyUrgent": "..." },
      "addressesRiskIds": ["risk_..."],
      "targetEntities": [{ "repo": "org/demo-repository", "number": 999 }],
      "confidence": 0.9,
      "confidenceReasoning": "..."
    }
  ]
}
`.trim();
  }

  /**
   * Stage 5: Generate the report NARRATIVE only (executive summary + outlook).
   * Uses the smart model, one call. This is the ONLY LLM step in Stage 5 — it
   * writes prose in a TPM's voice and MUST NOT introduce any risk, number, or
   * action not already present in the assembled context. All structured facts
   * are pre-computed; the LLM only communicates them.
   *
   * @param {Object} context - from ReportContextBuilder.build()
   * @returns {Object} { narrative: { executiveSummary, overallOutlook }, llmMetadata }
   */
  async generateReportNarrative(context) {
    const startTime = Date.now();

    try {
      logger.info(`[LLM] Generating report narrative for ${context.sprintId}`);

      const prompt = this._buildReportNarrativePrompt(context);
      const response = await this._callLLM(this.modelSmart, prompt, 'generateReportNarrative');
      const latencyMs = Date.now() - startTime;

      logger.info(`[LLM] Report narrative complete (${latencyMs}ms, ${response.tokensUsed} tokens)`);

      return {
        narrative: {
          executiveSummary: response.data.executiveSummary || '',
          overallOutlook: response.data.overallOutlook || '',
        },
        llmMetadata: {
          model: this.modelSmart,
          tokensUsed: response.tokensUsed,
          latencyMs,
        },
      };
    } catch (error) {
      logger.error(`[LLM] Failed to generate report narrative:`, error.message);
      return {
        narrative: { executiveSummary: '', overallOutlook: '' },
        llmMetadata: {
          model: this.modelSmart,
          tokensUsed: 0,
          latencyMs: Date.now() - startTime,
          error: error.message,
        },
      };
    }
  }

  /**
   * Build the report-narrative prompt (Stage 5, smart model).
   * Hard rule: COMMUNICATE ONLY the facts given. No new risks, numbers, or
   * actions. Two prose fields, TPM voice, concise.
   */
  _buildReportNarrativePrompt(context) {
    const { sprint, sprintContext, overallHealth, topThreat, sections, stats } = context;

    const changesLine = (sections.keyChanges || [])
      .map((c) => `- [${c.severity}/${c.status}] ${c.description}`)
      .join('\n') || '- No engineering changes detected.';

    const risksLine = (sections.topRisks || [])
      .map((r) => `- ${r.priority} ${r.riskType}: ${r.description}${r.inferred ? ' (inferred)' : ''}`)
      .join('\n') || '- No prioritized delivery risks.';

    const actionsLine = (sections.recommendedActions || [])
      .map((a) => `- [${a.priority}/${a.urgency}] ${a.title}: ${a.action}`)
      .join('\n') || '- No recommended actions.';

    const dayOverDay = (sections.changesSinceLast || [])
      .map((c) => `- ${c.kind} ${c.change}: ${c.description}`)
      .join('\n') || '- First report (no prior execution to compare).';

    const threatInfo = topThreat
      ? `#1 THREAT: ${topThreat.riskType} (${topThreat.severity}) — ${topThreat.description}`
      : 'No single top threat identified.';

    return `
You are a Technical Program Manager writing the narrative for a daily sprint
health report. The report's structured sections are ALREADY finalized and shown
below. Your ONLY job is to write two short prose fields that help a busy TPM
understand the state of the sprint in under two minutes.

STRICT RULES:
- Communicate ONLY the facts below. Do NOT invent risks, numbers, percentages,
  ticket references, or actions that are not present here.
- Do NOT name people or use @mentions.
- Be concise, plain, and factual. No hype, no filler, no preamble.
- Lead with the bottom line. Short sentences. Cut every word that isn't load-bearing.

SPRINT: ${sprint.name}
GOAL: ${sprint.goal}
PROGRESS: ${sprintContext.percentComplete ?? 'n/a'}% elapsed, ${sprintContext.daysRemaining ?? 'n/a'} days remaining
OVERALL DELIVERY HEALTH: ${overallHealth}
${threatInfo}

KEY ENGINEERING CHANGES:
${changesLine}

TOP DELIVERY RISKS (prioritized):
${risksLine}

RECOMMENDED ACTIONS:
${actionsLine}

CHANGES SINCE LAST EXECUTION:
${dayOverDay}

STATS: ${stats.totalRisks} risks, ${stats.p1Count} P1, ${stats.totalRecommendations} recommendations, ${stats.inferredCount} inferred.

YOUR TASK — respond in JSON with exactly two fields:
{
  "executiveSummary": "MAX 2 sentences (~40 words total). The single most important thing a TPM must know right now. No restating stats already shown; just the headline.",
  "overallOutlook": "ONE sentence (~20 words): on track / recoverable / at serious risk, and the one thing it hinges on."
}
`.trim();
  }

  /**
   * Call LLM with retry logic and exponential backoff
   */
  async _callLLM(model, prompt, operation, attempt = 1) {
    try {
      logger.debug(`[LLM] Calling ${model} (attempt ${attempt}/${this.maxRetries})`);

      const response = await this.client.chat.completions.create({
        model,
        messages: [
          {
            role: 'system',
            content: 'You are an expert software engineering analyst specialized in detecting project drift and execution issues. Always respond with valid JSON.',
          },
          {
            role: 'user',
            content: prompt,
          },
        ],
        temperature: 0.3, // Lower temperature for more consistent analysis
        response_format: { type: 'json_object' },
      });

      // Extract response
      const content = response.choices[0].message.content;
      const data = JSON.parse(content);

      // Track token usage
      const tokensUsed = response.usage?.total_tokens || 0;
      
      logger.debug(`[LLM] Response received (${tokensUsed} tokens)`);

      return {
        data,
        tokensUsed,
        model,
      };

    } catch (error) {
      // Check if we should retry
      const shouldRetry = 
        attempt < this.maxRetries &&
        (error.status === 429 || // Rate limit
         error.status === 500 || // Server error
         error.status === 502 || // Bad gateway
         error.status === 503 || // Service unavailable
         error.status === 504 || // Gateway timeout
         error.code === 'ECONNRESET' ||
         error.code === 'ETIMEDOUT');

      if (shouldRetry) {
        const delay = this.retryDelay * Math.pow(2, attempt - 1); // Exponential backoff
        logger.warn(`[LLM] ${operation} failed (attempt ${attempt}/${this.maxRetries}). Retrying in ${delay}ms...`);
        logger.warn(`[LLM] Error: ${error.message}`);
        
        await this._sleep(delay);
        return this._callLLM(model, prompt, operation, attempt + 1);
      }

      // Don't retry, throw error
      logger.error(`[LLM] ${operation} failed after ${attempt} attempts`);
      throw error;
    }
  }

  /**
   * Build prompt for comment analysis with historical context
   */
  _buildCommentAnalysisPrompt(entity, comments, teamStandards, previousDrift = null, previousReport = null) {
    const entityInfo = `
Repository: ${entity.repoOwner}/${entity.repoName}
Type: ${entity.entityType}
Number: #${entity.entityNumber}
Title: ${entity.title}
State: ${entity.state}
Author: ${entity.author}
Assignees: ${entity.assignees.join(', ') || 'None'}
Labels: ${entity.labels.join(', ') || 'None'}
Age: ${entity.activity?.ageInDays || 0} days
Last activity: ${entity.activity?.staleSinceDays || 0} days ago
`.trim();

    const prInfo = entity.prDetails ? `
PR Details:
- Draft: ${entity.prDetails.draft}
- Review State: ${entity.prDetails.reviewState}
- CI Status: ${entity.prDetails.ciStatus}
- Merged: ${entity.prDetails.merged}
- Changes: +${entity.prDetails.additions || 0}/-${entity.prDetails.deletions || 0}
- Files Changed: ${entity.prDetails.changedFiles || 0}
`.trim() : '';

    const commentsText = comments.length > 0
      ? comments.map((c, i) => `
[C${i + 1}] [${new Date(c.created_at).toISOString()}] ${c.user?.login || 'Unknown'}:
${c.body}
`.trim()).join('\n\n')
      : 'No comments available.';

    // Historical context from previous day
    const historicalContext = previousDrift ? `
Previous Drift Detection (from ${previousDrift.detectedAt || 'yesterday'}):
${previousDrift.drifts && previousDrift.drifts.length > 0 
  ? previousDrift.drifts.map(d => `  - ${d.driftType} (${d.severity}): ${d.reasoning}`).join('\n')
  : '  No drifts detected previously'}
Confidence: ${((previousDrift.confidence || 0) * 100).toFixed(0)}%
`.trim() : 'No previous drift data available (this may be the first day).';

    const reportContext = previousReport ? `
Previous Final Report Summary (from ${previousReport.detectedAt || 'yesterday'}):
  Risk Level: ${previousReport.riskLevel || 'N/A'}
  Summary: ${previousReport.summary || 'N/A'}
`.trim() : '';

    const standards = `
Team Standards:
- Max review wait time: ${teamStandards.reviewProcess?.maxReviewWaitTime || 24} ${teamStandards.reviewProcess?.maxReviewWaitTimeUnit || 'hours'}
- Max time in progress: ${teamStandards.progressExpectations?.maxTimeInProgress || 5} ${teamStandards.progressExpectations?.maxTimeInProgressUnit || 'days'}
- Blocker keywords: ${teamStandards.blockerProtocol?.blockerKeywords?.join(', ') || 'blocked, blocker, waiting for'}
- Max blocker duration: ${teamStandards.blockerProtocol?.maxBlockerDuration || 48} ${teamStandards.blockerProtocol?.maxBlockerDurationUnit || 'hours'}
`.trim();

    return `
You are a Technical Program Manager analyzing engineering execution drift.

CONTEXT:
${entityInfo}

${prInfo}

HISTORICAL CONTEXT:
${historicalContext}
${reportContext}

CURRENT COMMENTS:
${commentsText}

TEAM STANDARDS:
${standards}

YOUR TASK:
Analyze the current state and comments to detect drift from expected execution.
Compare with previous drift (if available) to determine if drift is NEW, CONTINUING, RESOLVED, or ESCALATED.

Detect any of the following drift types:
1. **blocked** - Work is explicitly blocked (mentioned in comments)
2. **review_delay** - PR waiting too long for review
3. **stale_work** - No activity for extended period
4. **cross_repo_coordination_issue** - Dependencies on other repos causing issues
5. **unassigned_work** - Work in progress but no assignees
6. **ci_failure** - CI/CD failing and blocking progress

For each drift detected:
- Identify the drift type
- Assess severity (high/medium/low)
- Determine drift status: "new" (first time), "continuing" (same as yesterday), "resolved" (was present, now fixed), "escalated" (was lower severity, now higher)
- Provide clear reasoning with evidence from comments/state
- Calculate confidence (0.0-1.0)
- Cite the comment labels (e.g. "C1", "C2") that support this drift in evidenceCommentIds
- Note affected repositories (for cross-repo issues)

IMPORTANT:
- Focus ONLY on detection, NOT recommendations
- Compare with previous drift to track status changes
- If no previous drift data, mark all as "new"
- Be precise about what changed since yesterday
- Every drift derived from a comment MUST cite the supporting comment label(s) in evidenceCommentIds
- Do NOT report review_delay or stale_work unless the state/metrics clearly exceed the stated thresholds; if it is only "close to" a threshold, do not report it
- Only report a drift you are genuinely confident in; omit weak or speculative drifts

Respond in JSON format:
{
  "drifts": [
    {
      "driftType": "blocked",
      "severity": "high",
      "driftStatus": "continuing",
      "reasoning": "Still blocked by backend API. Comment C1 confirms blocker persists.",
      "confidence": 0.95,
      "evidenceCommentIds": ["C1"],
      "affectedRepos": ["owner/other-repo"]
    }
  ],
  "reasoning": "Overall drift analysis. Compare current state with previous day.",
  "confidence": 0.90
}

If no drift detected, return empty drifts array.
`.trim();
  }

  /**
   * Build prompt for sprint analysis with historical context
   */
  _buildSprintAnalysisPrompt(issueDrifts, sprintMetadata, previousSprintDrift = null, previousSprintReport = null) {
    const driftSummary = `
Total Issues/PRs with Drift: ${issueDrifts.length}

Drifts by Type:
${this._groupByType(issueDrifts)}

Drifts by Severity:
${this._groupBySeverity(issueDrifts)}

Drifts by Status:
${this._groupByStatus(issueDrifts)}

Drifts by Repository:
${this._groupByRepo(issueDrifts)}
`.trim();

    // Send samples (3 per drift type) to reduce token usage, but always keep
    // every cross-repo-flagged entity so coordination signal is never sampled out.
    const sampledDrifts = this._sampleDriftsByType(issueDrifts, 3);
    const crossRepoEntities = issueDrifts.filter(d =>
      d.drifts.some(drift => drift.crossRepoImpact === true)
    );
    const seen = new Set(sampledDrifts.map(d => `${d.repoName}#${d.entityNumber}`));
    crossRepoEntities.forEach(d => {
      if (!seen.has(`${d.repoName}#${d.entityNumber}`)) {
        sampledDrifts.push(d);
        seen.add(`${d.repoName}#${d.entityNumber}`);
      }
    });

    const detailedDrifts = sampledDrifts.map(d => `
${d.repoOwner}/${d.repoName}#${d.entityNumber}:
${d.drifts.map(drift => {
  const base = `  - ${drift.driftType} (${drift.severity}, ${drift.driftStatus})`;
  if (drift.crossRepoImpact) {
    const repos = (drift.affectedRepos || []).join(', ') || 'unspecified';
    return `${base} [CROSS-REPO — affects: ${repos}]\n    reason: ${(drift.reasoning || '').slice(0, 200)}`;
  }
  return base;
}).join('\n')}
`.trim()).join('\n\n');

    const sprintInfo = `
Sprint: ${sprintMetadata.name}
Goal: ${sprintMetadata.goal}
Duration: ${sprintMetadata.startDate} to ${sprintMetadata.endDate}
Repositories: ${sprintMetadata.repos.map(r => `${r.owner}/${r.repo}`).join(', ')}
Team Size: ${sprintMetadata.teamMembers?.length || 0}
`.trim();

    // Historical context from previous sprint analysis
    const historicalSprintContext = previousSprintDrift ? `
Previous Sprint Drift (from ${previousSprintDrift.detectedAt || 'yesterday'}):
  Overall Health: ${previousSprintDrift.overallHealth || 'N/A'}
  Patterns Detected: ${previousSprintDrift.patterns?.length || 0}
${previousSprintDrift.patterns && previousSprintDrift.patterns.length > 0
  ? previousSprintDrift.patterns.map(p => `    - ${p.patternType} (${p.severity}): ${p.description}`).join('\n')
  : '    None'}
  Cross-Repo Issues: ${previousSprintDrift.crossRepoIssues?.length || 0}
`.trim() : 'No previous sprint drift data available (this may be the first day).';

    const reportSprintContext = previousSprintReport ? `
Previous Sprint Report Summary (from ${previousSprintReport.detectedAt || 'yesterday'}):
  Overall Risk: ${previousSprintReport.overallRisk || 'N/A'}
  Blocked Work Count: ${previousSprintReport.blockedWork?.length || 0}
`.trim() : '';

    return `
You are a Technical Program Manager analyzing sprint-level execution drift across multiple repositories.

SPRINT CONTEXT:
${sprintInfo}

HISTORICAL CONTEXT:
${historicalSprintContext}
${reportSprintContext}

TODAY'S DRIFT SUMMARY:
${driftSummary}

SAMPLE DRIFTS (representative examples):
${detailedDrifts}

YOUR TASK:
Analyze TODAY's drift patterns and compare with YESTERDAY's sprint drift (if available).
Focus on DETECTION only, NOT recommendations.

Identify:
1. **Patterns** - Common drift themes across multiple issues/PRs (e.g., review_bottleneck, dependency_blocking, ci_instability)
2. **Cross-repo coordination issues** - Dependencies causing delays between repositories
3. **Overall sprint health** - (healthy/at_risk/critical)
4. **Pattern status** - Is this pattern NEW, CONTINUING, RESOLVED, or ESCALATED compared to yesterday?

IMPORTANT:
- Focus ONLY on pattern detection, NOT recommendations or actions
- Compare with previous sprint drift to track trend changes
- If no previous data, mark all patterns as "new"
- Be precise about what changed since yesterday

Respond in JSON format:
{
  "patterns": [
    {
      "patternType": "review_bottleneck",
      "description": "Multiple PRs waiting for review across repos",
      "severity": "high",
      "patternStatus": "escalated",
      "affectedCount": 5,
      "affectedRepos": ["owner/repo1", "owner/repo2"],
      "trend": "Yesterday had 3 blocked PRs, today has 5 - pattern is worsening"
    }
  ],
  "overallHealth": "at_risk",
  "crossRepoIssues": [
    {
      "description": "Frontend blocked by backend API changes",
      "affectedRepos": ["owner/frontend", "owner/backend"],
      "severity": "high",
      "status": "continuing"
    }
  ],
  "confidence": 0.85
}
`.trim();
  }

  /**
   * Build the issue-level risk assessment prompt (Stage 3, cheap model).
   * Presents ALL drifts on the entity so the LLM reasons about how they compound
   * into delivery risk against the sprint goal/timeline.
   */
  _buildIssueRiskPrompt(context) {
    const { entity, drifts, comments, sprint, sprintProgress, previousRisk } = context;

    const entityInfo = `
Repository: ${entity.repoOwner}/${entity.repoName}
Type: ${entity.entityType}
Number: #${entity.entityNumber}
Title: ${entity.title}
State: ${entity.state || 'unknown'}
Assignees: ${(entity.assignees || []).join(', ') || 'None'}
Labels: ${(entity.labels || []).join(', ') || 'None'}
Age: ${entity.activity?.ageInDays || 0} days
Last activity: ${entity.activity?.staleSinceDays || 0} days ago
`.trim();

    const prInfo = entity.prDetails ? `
PR Details:
- Draft: ${entity.prDetails.draft}
- Review State: ${entity.prDetails.reviewState}
- CI Status: ${entity.prDetails.ciStatus}
- Merged: ${entity.prDetails.merged}
`.trim() : '';

    const driftList = (drifts || []).length > 0
      ? drifts.map((d, i) => `
[D${i + 1}] driftId=${d.driftId || 'n/a'} type=${d.driftType} severity=${d.severity} status=${d.driftStatus || 'new'}
     crossRepoImpact=${!!d.crossRepoImpact} affectedRepos=${(d.affectedRepos || []).join(', ') || 'none'}
     reasoning: ${d.reasoning}`.trim()).join('\n\n')
      : 'No drifts (should not happen — entities without drift are skipped).';

    const commentsText = (comments || []).length > 0
      ? comments.slice(-8).map((c, i) => `[C${i + 1}] ${c.user?.login || 'Unknown'}: ${c.body}`).join('\n')
      : 'No comments available.';

    const sprintInfo = `
Sprint: ${sprint.name}
Goal: ${sprint.goal}
Timeline: ${sprint.startDate} to ${sprint.endDate}
Progress: ${sprintProgress.percentComplete ?? 'n/a'}% complete, ${sprintProgress.daysRemaining ?? 'n/a'} days remaining
Repositories: ${(sprint.repos || []).join(', ')}
`.trim();

    const historicalContext = previousRisk ? `
Previous Risk Assessment (from ${previousRisk.detectedAt || 'yesterday'}):
  Primary risk: ${previousRisk.primaryRiskType || 'n/a'} (severity ${previousRisk.entitySeverity || 'n/a'}, status ${previousRisk.riskStatus || 'n/a'})
${(previousRisk.risks || []).map(r => `    - ${r.riskType} (${r.severity}): ${r.deliveryImpact}`).join('\n') || '    None'}
`.trim() : 'No previous risk data (this may be the first assessment).';

    return `
You are a Technical Program Manager assessing DELIVERY RISK for a sprint work item.

The drifts below were already detected (Stage 2 answered "what changed?"). Your job
is DIFFERENT: determine what happens to SPRINT DELIVERY if these drifts stay unchanged.
Evaluate ALL drifts together — they compound.

ENTITY:
${entityInfo}

${prInfo}

DETECTED DRIFTS (evaluate holistically):
${driftList}

RECENT COMMENTS:
${commentsText}

SPRINT CONTEXT:
${sprintInfo}

HISTORICAL CONTEXT:
${historicalContext}

YOUR TASK:
Produce one or more delivery risks for this entity. Each risk MUST be one of exactly
these 5 types:
- delivery_delay: the item is likely to miss the sprint timeline
- dependency_block: blocked by / blocking other work (incl. cross-repo dependencies)
- capacity: insufficient/unavailable people to complete the work
- quality: defects, failing CI, or rework threatening a reliable delivery
- scope: work grew or changed such that sprint commitment is threatened

For EACH risk provide:
- riskType (one of the 5 above)
- severity (high | medium | low)
- confidence (0.0–1.0)
- deliveryImpact (concrete: what happens to sprint delivery if unchanged)
- reasoning (why the drift(s) create this risk)
- supportingDriftIds (cite the driftId values above that justify this risk — REQUIRED)
- affectedRepos (array; include other repos if cross-repo)
- isPrimary (true for exactly ONE risk: the one that most threatens sprint completion)

IMPORTANT:
- Focus on DELIVERY impact, not restating engineering state.
- Every risk must cite at least one supporting driftId.
- Mark exactly one risk isPrimary=true.
- BE TERSE: deliveryImpact and reasoning are ONE short sentence each (<=20 words).
  No preamble, no restating the drift, no hedging.

Respond in JSON format:
{
  "risks": [
    {
      "riskType": "dependency_block",
      "severity": "high",
      "confidence": 0.9,
      "deliveryImpact": "PAY-145 cannot ship until the backend PR merges; blocks the sprint goal",
      "reasoning": "Cross-repo dependency on backend is unresolved with 3 days left",
      "supportingDriftIds": ["drift_..."],
      "affectedRepos": ["org/backend"],
      "isPrimary": true
    }
  ],
  "reasoning": "Overall assessment of how the drifts compound"
}
`.trim();
  }

  /**
   * Build the sprint-level risk aggregation prompt (Stage 3, smart model).
   * Consumes per-entity risks (not raw drifts) and asks for sprint-wide patterns,
   * the #1 threat, and P1/P2/P3 prioritization.
   */
  _buildSprintRiskPrompt(issueRisks, sprintMetadata, summary, previousSprintRisk = null) {
    const repos = (sprintMetadata.repos || []).map(r =>
      typeof r === 'string' ? r : `${r.owner}/${r.repo}`
    );

    const sprintInfo = `
Sprint: ${sprintMetadata.name}
Goal: ${sprintMetadata.goal}
Timeline: ${sprintMetadata.startDate} to ${sprintMetadata.endDate}
Repositories: ${repos.join(', ')}
Team Size: ${(sprintMetadata.teamMembers || []).length}
`.trim();

    // Present each entity's primary risk (the decision-relevant one) with its id.
    const riskLines = (issueRisks || []).map((ir) => {
      const primary = (ir.risks || []).find(r => r.isPrimary) || (ir.risks || [])[0];
      if (!primary) return null;
      return `- riskId=${ir.riskId} entity=${ir.repoOwner}/${ir.repoName}#${ir.entityNumber} ` +
        `type=${primary.riskType} severity=${primary.severity} status=${ir.riskStatus} ` +
        `impact="${primary.deliveryImpact}"`;
    }).filter(Boolean).join('\n') || 'No entity risks.';

    const summaryText = `
Total entity risks: ${summary.totalIssueRisks || 0}
By type: ${JSON.stringify(summary.risksByType || {})}
By severity: ${JSON.stringify(summary.risksBySeverity || {})}
By status: ${JSON.stringify(summary.risksByStatus || {})}
`.trim();

    const historical = previousSprintRisk ? `
Previous Sprint Risk (from ${previousSprintRisk.detectedAt || 'yesterday'}):
  Overall level: ${previousSprintRisk.overallRiskLevel || 'n/a'}
  Top threat: ${previousSprintRisk.topThreat?.description || 'n/a'}
`.trim() : 'No previous sprint risk data (this may be the first assessment).';

    return `
You are a Technical Program Manager prioritizing DELIVERY RISKS for a sprint.

You are given the per-ticket delivery risks already assessed for each work item.
Do NOT re-derive risks from raw engineering data — aggregate and prioritize THESE.

SPRINT CONTEXT:
${sprintInfo}

DETERMINISTIC SUMMARY (trusted — do not recompute counts):
${summaryText}

PER-TICKET RISKS:
${riskLines}

HISTORICAL CONTEXT:
${historical}

YOUR TASK:
1. Identify the top 3–5 sprint-wide risk patterns (group related ticket risks).
2. Name the single #1 threat to sprint delivery (topThreat).
3. Prioritize ALL sprint-wide risks as P1/P2/P3 with a rationale, considering the
   sprint goal, dependencies/critical path, number of tickets affected, and severity.
4. Assess overallRiskLevel (healthy | at_risk | critical).

Each sprint-wide risk MUST use one of these 5 riskTypes: delivery_delay,
dependency_block, capacity, quality, scope. Cite supportingRiskIds (the riskId values
above) for traceability.

BE TERSE. Every "description" and "rationale" is ONE short sentence (<=18 words):
state the risk directly, no preamble or restating context. These render as cards a
TPM scans in seconds.

GROUNDING: Prefer risks backed by the ticket risks above and cite them. You MAY
surface an emergent sprint-scope risk that no single ticket shows (e.g. overall team
capacity), but if so leave its supportingRiskIds empty — do NOT cite unrelated riskIds
to make it look grounded. Ungrounded risks are kept but flagged as inferred.

Respond in JSON format:
{
  "sprintRisks": [
    { "riskType": "dependency_block", "description": "...", "severity": "high",
      "status": "new", "affectedRepos": ["org/backend"], "supportingRiskIds": ["risk_..."] }
  ],
  "prioritizedRisks": [
    { "priority": "P1", "riskType": "dependency_block", "description": "...",
      "rationale": "Blocks the sprint goal with 3 days left", "supportingRiskIds": ["risk_..."] }
  ],
  "topThreat": { "riskType": "dependency_block", "description": "...", "severity": "high",
      "rationale": "..." },
  "overallRiskLevel": "critical"
}
`.trim();
  }

  /**
   * Group drifts by type for summary
   */
  _groupByType(issueDrifts) {
    const counts = {};
    issueDrifts.forEach(issue => {
      issue.drifts.forEach(drift => {
        counts[drift.driftType] = (counts[drift.driftType] || 0) + 1;
      });
    });
    return Object.entries(counts)
      .map(([type, count]) => `- ${type}: ${count}`)
      .join('\n') || 'None';
  }

  /**
   * Group drifts by severity for summary
   */
  _groupBySeverity(issueDrifts) {
    const counts = { high: 0, medium: 0, low: 0 };
    issueDrifts.forEach(issue => {
      issue.drifts.forEach(drift => {
        counts[drift.severity] = (counts[drift.severity] || 0) + 1;
      });
    });
    return Object.entries(counts)
      .map(([severity, count]) => `- ${severity}: ${count}`)
      .join('\n');
  }

  /**
   * Group drifts by status for summary (new/continuing/resolved/escalated)
   */
  _groupByStatus(issueDrifts) {
    const counts = { new: 0, continuing: 0, resolved: 0, escalated: 0 };
    issueDrifts.forEach(issue => {
      issue.drifts.forEach(drift => {
        const status = drift.driftStatus || 'new';
        counts[status] = (counts[status] || 0) + 1;
      });
    });
    return Object.entries(counts)
      .map(([status, count]) => `- ${status}: ${count}`)
      .join('\n');
  }

  /**
   * Group drifts by repository for summary
   */
  _groupByRepo(issueDrifts) {
    const counts = {};
    issueDrifts.forEach(issue => {
      const repo = `${issue.repoOwner}/${issue.repoName}`;
      counts[repo] = (counts[repo] || 0) + issue.drifts.length;
    });
    return Object.entries(counts)
      .map(([repo, count]) => `- ${repo}: ${count}`)
      .join('\n') || 'None';
  }

  /**
   * Sample drifts by type (N examples per drift type)
   * Reduces token usage while providing representative examples
   */
  _sampleDriftsByType(issueDrifts, samplesPerType = 3) {
    const driftsByType = {};
    
    // Group drifts by type
    issueDrifts.forEach(issue => {
      issue.drifts.forEach(drift => {
        if (!driftsByType[drift.driftType]) {
          driftsByType[drift.driftType] = [];
        }
        driftsByType[drift.driftType].push(issue);
      });
    });
    
    // Sample N from each type
    const sampled = [];
    Object.keys(driftsByType).forEach(type => {
      const items = driftsByType[type].slice(0, samplesPerType);
      sampled.push(...items);
    });
    
    // Remove duplicates (an issue might have multiple drift types)
    const uniqueSampled = Array.from(
      new Map(sampled.map(item => [item.entityNumber + item.repoName, item])).values()
    );
    
    return uniqueSampled;
  }

  /**
   * Sleep utility
   */
  _sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  /**
   * Get total token usage (for monitoring)
   */
  getTotalTokenUsage() {
    // This would be tracked in a real implementation
    // For now, just a placeholder
    return {
      totalTokens: 0,
      totalCost: 0,
    };
  }
}

module.exports = LLMService;
