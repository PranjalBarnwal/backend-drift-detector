const NormalizedEvent = require('../models/NormalizedEvent');
const CurrentState = require('../models/CurrentState');
const IssueRisk = require('../models/IssueRisk');
const logger = require('./logger');

/**
 * Risk Context Builder (Stage 3, component #1)
 *
 * For a single drifted entity, assembles the COMPLETE delivery context the risk
 * assessment LLM needs to answer "what happens to sprint delivery if this stays
 * unchanged?" — without the reasoning step having to query the database.
 *
 * Unlike Stage 2's EntityContextBuilder (comments + previous drift only), this
 * gathers the full picture: ALL drifts for the entity (they compound), entity
 * state from current_state, comments for continuity, sprint metadata/goal/
 * standards, sprint progress, and the previous risk for status reconciliation.
 */
class RiskContextBuilder {
  /**
   * Build the full delivery context for one entity.
   *
   * @param {Object} issueDrift - An IssueDrift document (has .drifts[], entity refs)
   * @param {Object} sprint - The Sprint document (goal, timeline, standards, team)
   * @param {Object} [previousRisk] - Previous IssueRisk for this entity (optional;
   *        if undefined it is fetched)
   * @returns {Promise<Object>} rich context object
   */
  async build(issueDrift, sprint, previousRisk = undefined) {
    const entityRef = {
      sprintId: issueDrift.sprintId,
      repoOwner: issueDrift.repoOwner,
      repoName: issueDrift.repoName,
      entityType: issueDrift.entityType,
      entityNumber: issueDrift.entityNumber,
    };

    const [entityState, comments, prevRisk] = await Promise.all([
      this.getEntityState(entityRef),
      this.getComments(entityRef),
      previousRisk === undefined ? this.getPreviousRisk(entityRef) : Promise.resolve(previousRisk),
    ]);

    const sprintProgress = this.computeSprintProgress(sprint);

    logger.debug(
      `[RiskContextBuilder] ${entityRef.repoOwner}/${entityRef.repoName}#${entityRef.entityNumber}: ` +
      `${(issueDrift.drifts || []).length} drifts, ${comments.length} comments, ` +
      `state=${entityState ? 'yes' : 'no'}, previousRisk=${prevRisk ? 'yes' : 'no'}`
    );

    return {
      entity: {
        repoOwner: entityRef.repoOwner,
        repoName: entityRef.repoName,
        entityType: entityRef.entityType,
        entityNumber: entityRef.entityNumber,
        title: issueDrift.entityTitle || entityState?.title || '',
        state: entityState?.state,
        labels: entityState?.labels || [],
        assignees: entityState?.assignees || [],
        author: entityState?.author,
        activity: entityState?.activity || {},
        prDetails: entityState?.prDetails || null,
        crossRepoReferences: entityState?.crossRepoReferences || [],
        blockers: entityState?.blockers || [],
        githubUrl: entityState?.githubUrl,
      },
      // ALL drifts for the entity — never sampled; they compound.
      // Sub-drifts have no persisted id, so synthesize a stable one
      // (docId::type[#i]) the LLM can cite and the validator can verify against.
      drifts: this._withDriftIds(issueDrift.drifts || [], issueDrift.driftId),
      driftDocId: issueDrift.driftId,
      comments,
      sprint: {
        sprintId: sprint.sprintId,
        name: sprint.name,
        goal: sprint.goal,
        startDate: sprint.startDate,
        endDate: sprint.endDate,
        repos: (sprint.repos || []).map(r => `${r.owner}/${r.repo}`),
        teamSize: (sprint.teamMembers || []).length,
      },
      teamStandards: sprint.teamStandards || {},
      sprintProgress,
      previousRisk: prevRisk || null,
    };
  }

  /**
   * Give each sub-drift a stable, unique id the LLM can cite and the Stage 3
   * validator can verify. Sub-drifts are not persisted with their own id, so we
   * derive one from the parent doc id + drift type (+ index to disambiguate
   * duplicate types). Uses an existing `driftId` if one is ever present.
   */
  _withDriftIds(drifts, driftDocId) {
    const seenTypes = {};
    return drifts.map((d) => {
      const obj = typeof d.toObject === 'function' ? d.toObject() : { ...d };
      if (obj.driftId) return obj;
      const n = seenTypes[obj.driftType] = (seenTypes[obj.driftType] || 0) + 1;
      const suffix = n > 1 ? `#${n}` : '';
      obj.driftId = `${driftDocId}::${obj.driftType}${suffix}`;
      return obj;
    });
  }

  /**
   * Fetch the entity's current state snapshot.
   */
  async getEntityState(entityRef) {
    return CurrentState.findOne({
      sprintId: entityRef.sprintId,
      repoOwner: entityRef.repoOwner,
      repoName: entityRef.repoName,
      entityType: entityRef.entityType,
      entityNumber: entityRef.entityNumber,
    });
  }

  /**
   * Fetch comments for an entity from normalized events, chronologically.
   * Shaped to match what the LLM prompt expects: { user: { login }, body, created_at }.
   */
  async getComments(entityRef) {
    const events = await NormalizedEvent.find({
      sprintId: entityRef.sprintId,
      repoOwner: entityRef.repoOwner,
      repoName: entityRef.repoName,
      entityNumber: entityRef.entityNumber,
      eventType: { $in: ['comment_created', 'comment_updated'] },
    }).sort({ timestamp: 1 });

    return events.map((event) => ({
      id: event.eventId,
      user: { login: event.actor || 'unknown' },
      body: event.eventData?.body || '',
      created_at: event.timestamp,
    }));
  }

  /**
   * Fetch the most recent prior IssueRisk for this entity, if any.
   * Used to compute riskStatus (new/continuing/escalated/resolved).
   */
  async getPreviousRisk(entityRef) {
    return IssueRisk.getLatestForEntity(
      entityRef.sprintId,
      entityRef.repoOwner,
      entityRef.repoName,
      entityRef.entityType,
      entityRef.entityNumber
    );
  }

  /**
   * Compute sprint progress from start/end dates. Pure function of the sprint —
   * safe when dates are missing (returns nulls rather than throwing).
   */
  computeSprintProgress(sprint) {
    const start = sprint.startDate ? new Date(sprint.startDate) : null;
    const end = sprint.endDate ? new Date(sprint.endDate) : null;
    if (!start || !end || Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
      return { daysElapsed: null, daysRemaining: null, percentComplete: null };
    }

    const now = Date.now();
    const msPerDay = 1000 * 60 * 60 * 24;
    const totalDays = Math.max(1, Math.ceil((end - start) / msPerDay));
    const daysElapsed = Math.max(0, Math.floor((now - start) / msPerDay));
    const daysRemaining = Math.max(0, Math.ceil((end - now) / msPerDay));
    const percentComplete = Math.min(100, Math.max(0, Math.round((daysElapsed / totalDays) * 100)));

    return { daysElapsed, daysRemaining, percentComplete, totalDays };
  }
}

module.exports = RiskContextBuilder;
