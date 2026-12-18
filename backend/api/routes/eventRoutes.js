import express from 'express';
import eventController from '../controllers/eventController.js';
import { cacheResponse, TTL } from '../middleware/cache.js';
import { errorEnvelope } from '../middleware/audit.js';
import { createModuleLogger } from '../../config/logger.js';

const log = createModuleLogger('eventRoutes');
const router = express.Router();

const requestIdOf = (req) => req.requestId ?? req.correlationId ?? req.id ?? null;
const actorOf = (req) => req.user?.address ?? req.user?.walletAddress ?? req.user?.id ?? 'anonymous';

/**
 * Authorization assertion: event data is public and append-only, so this router is
 * read-only. Any other method is rejected (standard envelope) and logged.
 */
router.use((req, res, next) => {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  log.warn({
    message: 'event_write_rejected',
    method: req.method,
    route: `${req.baseUrl}${req.path}`,
    actor: actorOf(req),
    requestId: requestIdOf(req),
  });
  res.set('Allow', 'GET, HEAD, OPTIONS');
  return res
    .status(405)
    .json(errorEnvelope('METHOD_NOT_ALLOWED', 'Event data is read-only', requestIdOf(req)));
});

/** Audit assertion: every event read is recorded with its actor, route and outcome. */
router.use((req, res, next) => {
  res.on('finish', () => {
    log.info({
      message: 'event_access_audit',
      method: req.method,
      route: `${req.baseUrl}${req.route?.path ?? req.path}`,
      escrowId: req.params?.escrowId ?? null,
      actor: actorOf(req),
      statusCode: res.statusCode,
      requestId: requestIdOf(req),
    });
  });
  next();
});

// Event data is append-only — short TTL is fine, no invalidation needed.

router.get(
  '/types',
  cacheResponse({ ttl: TTL.STATIC, tags: ['events:types'] }),
  eventController.listEventTypes,
);

router.get(
  '/stats',
  cacheResponse({ ttl: TTL.EVENTS, tags: ['events:stats'] }),
  eventController.getEventStats,
);

router.get(
  '/escrow/:escrowId',
  cacheResponse({
    ttl: TTL.EVENTS,
    tags: (req) => ['events', `events:escrow:${req.params.escrowId}`],
  }),
  eventController.listEscrowEvents,
);

router.get(
  '/:id',
  cacheResponse({
    ttl: TTL.STATIC,
    tags: (req) => [`event:${req.params.id}`],
  }),
  eventController.getEvent,
);

router.get('/', cacheResponse({ ttl: TTL.EVENTS, tags: ['events'] }), eventController.listEvents);

export default router;
