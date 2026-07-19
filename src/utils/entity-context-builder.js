const NormalizedEvent = require('../models/NormalizedEvent');
const IssueDrift = require('../models/IssueDrift');
const logger = require('./logger');

/**
 * Entity Context Builder
 *
 * For a single entity (issue/PR), assembles all the context the drift
 * reasoning steps need without requiring them to query the database:
 *   - Chronological comments (from normalized events)
 *   - Yesterday's drift record (for day-over-day status comparison)
 *
 * This is Stage 2 component #1 from the design (Ticket Context Builder).
 */
class EntityContextBuilder {
  /**
   * Build full context for one entity.
   *
   * @param {Object} entity - A CurrentState document
   * @returns {Promise<Object>} { comments, previousDrift }
   */
  async build(entity) {
    const [comments, previousDrift] = await Promise.all([
      this.getComments(entity),
      this.getPreviousDrift(entity),
    ]);

    logger.debug(
      `[ContextBuilder] ${entity.repoOwner}/${entity.repoName}#${entity.entityNumber}: ` +
      `${comments.length} comments, previousDrift=${previousDrift ? 'yes' : 'no'}`
    );

    return { comments, previousDrift };
  }

  /**
   * Fetch comments for an entity from normalized events, sorted chronologically.
   * Shapes them to match what the LLM service expects: { user: { login }, body, created_at }.
   */
  async getComments(entity) {
    const events = await NormalizedEvent.find({
      sprintId: entity.sprintId,
      repoOwner: entity.repoOwner,
      repoName: entity.repoName,
      entityNumber: entity.entityNumber,
      eventType: { $in: ['comment_created', 'comment_updated'] },
    }).sort({ timestamp: 1 });

    return events.map((event) => ({
      // The LLM prompt reads c.user?.login and c.body and c.created_at
      id: event.eventId,
      user: { login: event.actor || 'unknown' },
      body: event.eventData?.body || '',
      created_at: event.timestamp,
    }));
  }

  /**
   * Fetch the most recent prior drift record for this entity, if any.
   * Used to compute driftStatus (new/continuing/resolved/escalated) and to
   * feed the LLM historical context.
   */
  async getPreviousDrift(entity) {
    return IssueDrift.getLatestForEntity(
      entity.sprintId,
      entity.repoOwner,
      entity.repoName,
      entity.entityType,
      entity.entityNumber
    );
  }
}

module.exports = EntityContextBuilder;
