const GitHubClient = require('../services/github-client');
const normalizer = require('../utils/github-normalizer');
const Sprint = require('../models/Sprint');
const RawGitHubData = require('../models/RawGitHubData');
const NormalizedEvent = require('../models/NormalizedEvent');
const CurrentState = require('../models/CurrentState');
const ExecutionLog = require('../models/ExecutionLog');
const logger = require('../utils/logger');

/**
 * Stage 1: Multi-repo Data Collection Pipeline
 * Collects data from GitHub, normalizes it, and stores current state
 */
class Stage1Collection {
  
  constructor() {
    this.githubClient = null;
  }

  /**
   * Main execution function
   */
  async execute(sprintId, options = {}) {
    // Accept a caller-supplied executionId (pipeline orchestrator threads one ID
    // through all stages); fall back to a fresh one for standalone runs.
    const executionId = options.executionId || `exec_${Date.now()}`;
    logger.info(`[Stage 1] Starting collection for sprint: ${sprintId}`);
    logger.info(`[Stage 1] Execution ID: ${executionId}`);

    const startTime = new Date();
    const metrics = {
      reposProcessed: 0,
      issuesCollected: 0,
      prsCollected: 0,
      commentsCollected: 0,
      eventsCreated: 0,
      statesUpdated: 0,
      errors: [],
    };

    try {
      // 1. Get sprint configuration
      const sprint = await Sprint.findOne({ sprintId });
      if (!sprint) {
        throw new Error(`Sprint ${sprintId} not found`);
      }

      logger.info(`[Stage 1] Sprint: ${sprint.name}`);
      logger.info(`[Stage 1] Repos: ${sprint.repos.length}`);

      // 2. Initialize GitHub client
      if (!process.env.GITHUB_TOKEN) {
        throw new Error('GITHUB_TOKEN not found in environment');
      }
      this.githubClient = new GitHubClient(process.env.GITHUB_TOKEN);

      // 3. Process each repository
      for (const repoConfig of sprint.repos) {
        try {
          logger.info(`[Stage 1] Processing ${repoConfig.owner}/${repoConfig.repo}...`);
          
          const repoMetrics = await this._processRepository(
            sprint,
            repoConfig,
            executionId
          );

          metrics.reposProcessed++;
          metrics.issuesCollected += repoMetrics.issues;
          metrics.prsCollected += repoMetrics.prs;
          metrics.commentsCollected += repoMetrics.comments;
          metrics.eventsCreated += repoMetrics.events;
          metrics.statesUpdated += repoMetrics.states;

          logger.info(`[Stage 1] ✓ ${repoConfig.owner}/${repoConfig.repo} complete`);

        } catch (error) {
          logger.error(`[Stage 1] Error processing ${repoConfig.owner}/${repoConfig.repo}:`, error.message);
          metrics.errors.push({
            repo: `${repoConfig.owner}/${repoConfig.repo}`,
            error: error.message,
          });
          // Continue with next repo
        }
      }

      // 4. Update sprint's last collection time
      sprint.lastCollectionRun = new Date();
      await sprint.save();

      // 5. Log success
      const endTime = new Date();
      const durationMs = endTime - startTime;

      await this._logExecution({
        executionId,
        sprintId,
        stage: 'stage1_collection',
        phase: 'complete',
        status: metrics.errors.length > 0 ? 'warning' : 'success',
        startTime,
        endTime,
        durationMs,
        metrics: {
          itemsProcessed: metrics.reposProcessed,
          apiCalls: metrics.issuesCollected + metrics.prsCollected + metrics.commentsCollected,
        },
        metadata: metrics,
      });

      logger.info(`[Stage 1] Collection complete!`);
      logger.info(`[Stage 1] Duration: ${(durationMs / 1000).toFixed(1)}s`);
      logger.info(`[Stage 1] Issues: ${metrics.issuesCollected}, PRs: ${metrics.prsCollected}`);

      return {
        success: true,
        executionId,
        sprintId,
        metrics,
        durationMs,
      };

    } catch (error) {
      // Log failure
      const endTime = new Date();
      await this._logExecution({
        executionId,
        sprintId,
        stage: 'stage1_collection',
        phase: 'failed',
        status: 'failed',
        startTime,
        endTime,
        durationMs: endTime - startTime,
        error: error.message,
        errorDetails: { stack: error.stack },
      });

      logger.error(`[Stage 1] Collection failed:`, error.message);
      throw error;
    }
  }

  /**
   * Process a single repository
   */
  async _processRepository(sprint, repoConfig, executionId) {
    const { owner, repo, milestoneName } = repoConfig;
    const metrics = { issues: 0, prs: 0, comments: 0, events: 0, states: 0 };

    // 1. Fetch milestone
    const milestone = await this.githubClient.fetchMilestone(owner, repo, milestoneName);
    if (!milestone) {
      logger.warn(`[Stage 1] Milestone "${milestoneName}" not found in ${owner}/${repo}`);
      return metrics;
    }

    // Store raw milestone data
    await this._storeRawData(sprint.sprintId, executionId, owner, repo, 'milestone', milestone.id, milestone);

    // 2. Fetch and process issues
    logger.info(`[Stage 1]   Fetching issues...`);
    const issues = await this.githubClient.fetchIssues(owner, repo, milestone.number);
    metrics.issues = issues.length;

    for (const issue of issues) {
      await this._processIssue(sprint, owner, repo, issue, executionId);
      metrics.events++;
      metrics.states++;
    }

    // 3. Fetch and process PRs
    logger.info(`[Stage 1]   Fetching PRs...`);
    const prs = await this.githubClient.fetchPullRequests(owner, repo, milestone.number);
    metrics.prs = prs.length;

    for (const pr of prs) {
      await this._processPullRequest(sprint, owner, repo, pr, executionId);
      metrics.events++;
      metrics.states++;
    }

    // 4. Fetch comments for issues and PRs
    logger.info(`[Stage 1]   Fetching comments...`);
    const allEntities = [...issues, ...prs];
    
    for (const entity of allEntities) {
      if (entity.comments > 0) {
        const comments = await this.githubClient.fetchComments(owner, repo, entity.number);
        metrics.comments += comments.length;
        
        // Store raw comments
        for (const comment of comments) {
          await this._storeRawData(
            sprint.sprintId, 
            executionId, 
            owner, 
            repo, 
            'comment', 
            comment.id, 
            comment
          );
        }
        
        // Update current state with comment data
        await this._updateStateWithComments(
          sprint.sprintId,
          owner,
          repo,
          entity.number,
          comments,
          sprint.teamStandards.blockerProtocol.blockerKeywords
        );
      }
    }

    return metrics;
  }

  /**
   * Process an issue
   */
  async _processIssue(sprint, owner, repo, rawIssue, executionId) {
    // Store raw issue data
    await this._storeRawData(sprint.sprintId, executionId, owner, repo, 'issue', rawIssue.id, rawIssue);

    // Normalize issue
    const normalized = normalizer.normalizeIssue(rawIssue, owner, repo, sprint.sprintId);

    // Extract cross-repo references
    const crossRepoRefs = normalizer.extractCrossRepoReferences(rawIssue.body || '');

    // Detect blockers from labels
    const blockers = normalizer.detectBlockers(
      [],
      normalized.labels,
      sprint.teamStandards.blockerProtocol.blockerKeywords
    );

    // Build and store current state
    const currentState = normalizer.buildCurrentState(
      normalized,
      [],
      null,
      null,
      crossRepoRefs,
      blockers
    );
    currentState.sprintId = sprint.sprintId;
    currentState.executionId = executionId;

    await CurrentState.findOneAndUpdate(
      { stateId: currentState.stateId },
      currentState,
      { upsert: true, new: true }
    );

    // Create normalized event
    const event = normalizer.createNormalizedEvent(
      'issue_created',
      rawIssue,
      owner,
      repo,
      'issue',
      rawIssue.number,
      sprint.sprintId,
      executionId
    );

    await NormalizedEvent.create(event);
  }

  /**
   * Process a pull request
   */
  async _processPullRequest(sprint, owner, repo, rawPR, executionId) {
    // Store raw PR data
    await this._storeRawData(sprint.sprintId, executionId, owner, repo, 'pull_request', rawPR.id, rawPR);

    // Normalize PR
    const normalized = normalizer.normalizePullRequest(rawPR, owner, repo, sprint.sprintId);

    // Fetch PR reviews
    const reviews = await this.githubClient.fetchPRReviews(owner, repo, rawPR.number);

    // Fetch CI status
    const ciStatus = await this.githubClient.fetchPRStatus(owner, repo, rawPR.head.sha);

    // Extract cross-repo references
    const crossRepoRefs = normalizer.extractCrossRepoReferences(rawPR.body || '');

    // Detect blockers
    const blockers = normalizer.detectBlockers(
      [],
      normalized.labels,
      sprint.teamStandards.blockerProtocol.blockerKeywords
    );

    // Add CI failure as blocker if present
    if (ciStatus && ciStatus.state === 'failure') {
      blockers.push({
        type: 'ci_failure',
        description: 'CI checks failing',
        detectedAt: new Date(),
        source: 'ci_status',
      });
    }

    // Build and store current state
    const currentState = normalizer.buildCurrentState(
      normalized,
      [],
      reviews,
      ciStatus,
      crossRepoRefs,
      blockers
    );
    currentState.sprintId = sprint.sprintId;
    currentState.executionId = executionId;

    await CurrentState.findOneAndUpdate(
      { stateId: currentState.stateId },
      currentState,
      { upsert: true, new: true }
    );

    // Create normalized event
    const event = normalizer.createNormalizedEvent(
      'pr_created',
      rawPR,
      owner,
      repo,
      'pull_request',
      rawPR.number,
      sprint.sprintId,
      executionId
    );

    await NormalizedEvent.create(event);
  }

  /**
   * Update current state with comment data
   */
  async _updateStateWithComments(sprintId, owner, repo, entityNumber, comments, blockerKeywords) {
    const stateId = `${owner}_${repo}_issue_${entityNumber}`;
    
    // Detect blockers from comments
    const commentBlockers = normalizer.detectBlockers(comments, [], blockerKeywords);

    // Extract cross-repo references from all comments
    const allRefs = [];
    comments.forEach(comment => {
      const refs = normalizer.extractCrossRepoReferences(comment.body || '');
      allRefs.push(...refs);
    });

    // Update state
    await CurrentState.findOneAndUpdate(
      { stateId },
      {
        $addToSet: {
          blockers: { $each: commentBlockers },
          crossRepoReferences: { $each: allRefs },
        },
        $set: {
          'activity.lastCommentAt': comments.length > 0
            ? new Date(Math.max(...comments.map(c => new Date(c.created_at))))
            : null,
        },
      }
    );
  }

  /**
   * Store raw GitHub data
   */
  async _storeRawData(sprintId, executionId, owner, repo, dataType, githubId, rawData) {
    await RawGitHubData.findOneAndUpdate(
      {
        sprintId,
        repoOwner: owner,
        repoName: repo,
        dataType,
        githubId,
      },
      {
        sprintId,
        executionId,
        repoOwner: owner,
        repoName: repo,
        dataType,
        githubId,
        rawData,
        fetchedAt: new Date(),
      },
      { upsert: true, new: true }
    );
  }

  /**
   * Log execution status
   */
  async _logExecution(logData) {
    const log = new ExecutionLog(logData);
    await log.save();
  }
}

module.exports = Stage1Collection;
