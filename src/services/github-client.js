const { Octokit } = require('@octokit/rest');
const logger = require('../utils/logger');

/**
 * GitHub API Client
 * Wrapper around Octokit for fetching sprint-related data
 */
class GitHubClient {
  constructor(token) {
    if (!token) {
      throw new Error('GitHub token is required');
    }

    this.octokit = new Octokit({
      auth: token,
      userAgent: 'drift-detector-v1',
      timeZone: 'UTC',
    });

    this.maxRetries = 3;
    this.retryDelay = 1000; // 1 second
  }

  /**
   * Fetch milestone by name from a repository
   */
  async fetchMilestone(owner, repo, milestoneName) {
    try {
      logger.info(`Fetching milestone "${milestoneName}" from ${owner}/${repo}`);

      // GitHub API: List milestones
      const { data: milestones } = await this._retryRequest(() =>
        this.octokit.issues.listMilestones({
          owner,
          repo,
          state: 'all', // Include open and closed
          per_page: 100,
        })
      );

      // Find milestone by name (case-insensitive)
      const milestone = milestones.find(
        m => m.title.toLowerCase() === milestoneName.toLowerCase()
      );

      if (!milestone) {
        logger.warn(`Milestone "${milestoneName}" not found in ${owner}/${repo}`);
        return null;
      }

      logger.info(`Found milestone: ${milestone.title} (#${milestone.number})`);
      return milestone;

    } catch (error) {
      logger.error(`Failed to fetch milestone from ${owner}/${repo}:`, error.message);
      throw error;
    }
  }

  /**
   * Fetch all issues in a milestone
   */
  async fetchIssues(owner, repo, milestoneNumber) {
    try {
      logger.info(`Fetching issues from ${owner}/${repo} milestone #${milestoneNumber}`);

      const issues = [];
      let page = 1;
      let hasMore = true;

      while (hasMore) {
        const { data } = await this._retryRequest(() =>
          this.octokit.issues.listForRepo({
            owner,
            repo,
            milestone: milestoneNumber,
            state: 'all', // Open and closed
            per_page: 100,
            page,
          })
        );

        // Filter out pull requests (GitHub API includes PRs in issues endpoint)
        const actualIssues = data.filter(issue => !issue.pull_request);
        issues.push(...actualIssues);

        hasMore = data.length === 100;
        page++;
      }

      logger.info(`Fetched ${issues.length} issues from ${owner}/${repo}`);
      return issues;

    } catch (error) {
      logger.error(`Failed to fetch issues from ${owner}/${repo}:`, error.message);
      throw error;
    }
  }

  /**
   * Fetch all pull requests in a milestone
   */
  async fetchPullRequests(owner, repo, milestoneNumber) {
    try {
      logger.info(`Fetching PRs from ${owner}/${repo} milestone #${milestoneNumber}`);

      const prs = [];
      let page = 1;
      let hasMore = true;

      while (hasMore) {
        const { data } = await this._retryRequest(() =>
          this.octokit.pulls.list({
            owner,
            repo,
            state: 'all', // Open, closed, merged
            per_page: 100,
            page,
          })
        );

        // Filter by milestone (pulls endpoint doesn't support milestone filter directly)
        const prsInMilestone = data.filter(pr => pr.milestone?.number === milestoneNumber);
        prs.push(...prsInMilestone);

        hasMore = data.length === 100;
        page++;
      }

      logger.info(`Fetched ${prs.length} PRs from ${owner}/${repo}`);
      return prs;

    } catch (error) {
      logger.error(`Failed to fetch PRs from ${owner}/${repo}:`, error.message);
      throw error;
    }
  }

  /**
   * Fetch all comments for an issue or PR
   */
  async fetchComments(owner, repo, issueNumber) {
    try {
      logger.debug(`Fetching comments for ${owner}/${repo}#${issueNumber}`);

      const comments = [];
      let page = 1;
      let hasMore = true;

      while (hasMore) {
        const { data } = await this._retryRequest(() =>
          this.octokit.issues.listComments({
            owner,
            repo,
            issue_number: issueNumber,
            per_page: 100,
            page,
          })
        );

        comments.push(...data);

        hasMore = data.length === 100;
        page++;
      }

      logger.debug(`Fetched ${comments.length} comments for ${owner}/${repo}#${issueNumber}`);
      return comments;

    } catch (error) {
      logger.error(`Failed to fetch comments for ${owner}/${repo}#${issueNumber}:`, error.message);
      throw error;
    }
  }

  /**
   * Fetch timeline events for an issue
   */
  async fetchIssueTimeline(owner, repo, issueNumber) {
    try {
      logger.debug(`Fetching timeline for ${owner}/${repo}#${issueNumber}`);

      const timeline = [];
      let page = 1;
      let hasMore = true;

      while (hasMore) {
        const { data } = await this._retryRequest(() =>
          this.octokit.issues.listEventsForTimeline({
            owner,
            repo,
            issue_number: issueNumber,
            per_page: 100,
            page,
          })
        );

        timeline.push(...data);

        hasMore = data.length === 100;
        page++;
      }

      logger.debug(`Fetched ${timeline.length} timeline events for ${owner}/${repo}#${issueNumber}`);
      return timeline;

    } catch (error) {
      logger.error(`Failed to fetch timeline for ${owner}/${repo}#${issueNumber}:`, error.message);
      throw error;
    }
  }

  /**
   * Fetch reviews for a pull request
   */
  async fetchPRReviews(owner, repo, prNumber) {
    try {
      logger.debug(`Fetching reviews for ${owner}/${repo}#${prNumber}`);

      const reviews = [];
      let page = 1;
      let hasMore = true;

      while (hasMore) {
        const { data } = await this._retryRequest(() =>
          this.octokit.pulls.listReviews({
            owner,
            repo,
            pull_number: prNumber,
            per_page: 100,
            page,
          })
        );

        reviews.push(...data);

        hasMore = data.length === 100;
        page++;
      }

      logger.debug(`Fetched ${reviews.length} reviews for ${owner}/${repo}#${prNumber}`);
      return reviews;

    } catch (error) {
      logger.error(`Failed to fetch reviews for ${owner}/${repo}#${prNumber}:`, error.message);
      throw error;
    }
  }

  /**
   * Fetch CI status for a pull request
   */
  async fetchPRStatus(owner, repo, ref) {
    try {
      logger.debug(`Fetching CI status for ${owner}/${repo} ref ${ref}`);

      const { data } = await this._retryRequest(() =>
        this.octokit.repos.getCombinedStatusForRef({
          owner,
          repo,
          ref,
        })
      );

      logger.debug(`CI status for ${owner}/${repo}@${ref}: ${data.state}`);
      return data;

    } catch (error) {
      // Not all repos have CI - this is not fatal
      logger.debug(`No CI status for ${owner}/${repo}@${ref}`);
      return null;
    }
  }

  /**
   * Retry wrapper for API requests with exponential backoff
   */
  async _retryRequest(requestFn, attempt = 1) {
    try {
      return await requestFn();

    } catch (error) {
      // Check if we should retry
      const shouldRetry = 
        attempt < this.maxRetries &&
        (error.status === 429 || // Rate limit
         error.status === 502 || // Bad gateway
         error.status === 503 || // Service unavailable
         error.status === 504);  // Gateway timeout

      if (shouldRetry) {
        const delay = this.retryDelay * Math.pow(2, attempt - 1); // Exponential backoff
        logger.warn(`Request failed (attempt ${attempt}/${this.maxRetries}). Retrying in ${delay}ms...`);
        
        await this._sleep(delay);
        return this._retryRequest(requestFn, attempt + 1);
      }

      // Don't retry, throw error
      throw error;
    }
  }

  /**
   * Sleep utility
   */
  _sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  /**
   * Get rate limit status
   */
  async getRateLimit() {
    try {
      const { data } = await this.octokit.rateLimit.get();
      return {
        limit: data.rate.limit,
        remaining: data.rate.remaining,
        reset: new Date(data.rate.reset * 1000),
      };
    } catch (error) {
      logger.error('Failed to get rate limit:', error.message);
      return null;
    }
  }
}

module.exports = GitHubClient;
