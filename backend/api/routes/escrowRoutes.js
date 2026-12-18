import express from 'express';
import thresholdRoutes from './thresholdRoutes.js';
import escrowController, {
  validateBroadcast,
  validateEscrowId,
  validatePagination,
} from '../controllers/escrowController.js';
import ownershipRoutes from './ownershipRoutes.js';
import { cacheResponse, invalidateOn, TTL } from '../middleware/cache.js';
import { conditionalGet } from '../middleware/conditionalGet.js';
import authMiddleware from '../middleware/auth.js';
import {
  createNote,
  listNotes,
  updateNote,
  deleteNote,
} from '../controllers/escrowNoteController.js';
import { exportBundle } from '../controllers/auditController.js';
import escrowMessageController, {
  validateSendMessage,
} from '../controllers/escrowMessageController.js';
import { createSlidingWindowRateLimiter } from '../middleware/rateLimiter.js';
import { auditTransitionMiddleware } from '../../services/escrowAuditService.js';
import { errorEnvelope } from '../middleware/audit.js';
import { createModuleLogger } from '../../config/logger.js';

const log = createModuleLogger('escrowRoutes');
const router = express.Router();
router.use(authMiddleware);

const requestIdOf = (req) => req.requestId ?? req.correlationId ?? req.id ?? null;
const actorOf = (req) => req.user?.address ?? req.user?.walletAddress ?? req.user?.id ?? null;

// ── Ledger settlement boundary (#1132) ────────────────────────────────────────

/**
 * Request validation for settlement endpoints: the body must be a JSON object.
 * Rejections are logged with the request context and use the standard envelope.
 */
function validateSettlementRequest(req, res, next) {
  const body = req.body;
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    log.warn({
      message: 'escrow_settlement_rejected',
      reason: 'body_not_object',
      method: req.method,
      route: `${req.baseUrl}${req.path}`,
      actor: actorOf(req),
      requestId: requestIdOf(req),
    });
    return res
      .status(400)
      .json(errorEnvelope('VALIDATION_ERROR', 'Request body must be a JSON object', requestIdOf(req)));
  }
  return next();
}

/**
 * Failure telemetry for settlement endpoints: logs every 4xx/5xx response and every
 * connection closed before a response was sent, with escrow, tenant and request ids.
 */
function settlementFailureTelemetry(req, res, next) {
  const context = () => ({
    method: req.method,
    route: `${req.baseUrl}${req.path}`,
    escrowId: req.params?.id ?? req.body?.escrowId ?? null,
    tenantId: req.tenant?.id ?? null,
    actor: actorOf(req),
    requestId: requestIdOf(req),
  });
  res.on('finish', () => {
    if (res.statusCode >= 400) {
      log.warn({ message: 'escrow_settlement_failure', statusCode: res.statusCode, ...context() });
    }
  });
  res.on('close', () => {
    if (!res.writableFinished) {
      log.warn({ message: 'escrow_settlement_aborted', ...context() });
    }
  });
  next();
}

// ── Escrow state transition authorization and audit (#1133) ───────────────────

/**
 * Authorization assertion: state-changing routes require an identified actor so the
 * audit trail can attribute the transition. Rejections use the standard envelope.
 */
function assertAuthorizedActor(req, res, next) {
  if (!actorOf(req)) {
    log.warn({
      message: 'escrow_authorization_rejected',
      method: req.method,
      route: `${req.baseUrl}${req.path}`,
      requestId: requestIdOf(req),
    });
    return res
      .status(403)
      .json(
        errorEnvelope('FORBIDDEN', 'An authenticated actor is required for this action', requestIdOf(req)),
      );
  }
  return next();
}

/**
 * Audit assertion: a successful state transition must leave an audit entry
 * (`res.locals.auditEntry`, consumed by auditTransitionMiddleware). A missing entry
 * is logged as `escrow_audit_missing` so the gap is visible instead of silent.
 */
function assertAuditRecorded(req, res, next) {
  res.on('finish', () => {
    if (res.statusCode >= 200 && res.statusCode < 300 && !res.locals?.auditEntry) {
      log.warn({
        message: 'escrow_audit_missing',
        method: req.method,
        route: `${req.baseUrl}${req.path}`,
        escrowId: req.params?.id ?? req.body?.escrowId ?? null,
        actor: actorOf(req),
        requestId: requestIdOf(req),
      });
    }
  });
  next();
}

// Stricter rate limit for batch endpoints — 10 requests per minute per user
const batchRateLimit = createSlidingWindowRateLimiter({
  windowMs: 60_000,
  max: 10,
  prefix: 'batch-escrow',
  message: 'Too many batch requests. Please wait before retrying.',
});

/**
 * @route  POST /api/escrows/batch-status
 */
router.post('/batch-status', batchRateLimit, escrowController.batchStatus);

/**
 * @route  POST /api/escrows/batch-release
 */
router.post(
  '/batch-release',
  batchRateLimit,
  assertAuthorizedActor,
  settlementFailureTelemetry,
  validateSettlementRequest,
  assertAuditRecorded,
  escrowController.batchRelease,
);

/**
 * @route  GET /api/escrows/search
 * @desc   Full-text + filter search over escrows with cursor-based pagination.
 * @query  q           {string}  free-text — matches client/freelancer address and brief hash
 * @query  status      {string}  single or comma-separated: Active,Completed,Disputed,Cancelled
 * @query  from        {string}  ISO date — createdAt >= from
 * @query  to          {string}  ISO date — createdAt <= to
 * @query  min_amount  {number}  minimum totalAmount
 * @query  max_amount  {number}  maximum totalAmount
 * @query  party       {string}  Stellar address matching either client or freelancer
 * @query  cursor      {string}  cursor id from previous page (for cursor pagination)
 * @query  limit       {number}  page size, default 20, max 100
 * @returns { data, nextCursor, hasNextPage }
 */
router.get('/search', escrowController.searchEscrows);

/**
 * @route  GET /api/escrows/export.csv
 * @desc   Streams a CSV of the authenticated user's escrows.
 * @query  from  {string}  ISO date — createdAt >= from
 * @query  to    {string}  ISO date — createdAt <= to
 */
router.get('/export.csv', escrowController.exportEscrowsCsv);

/**
 * @route  GET /api/escrows
 * @desc   Cursor-paginated list of escrows.
 *         Query params: cursor, limit, status, client, freelancer, sortBy, sortOrder
 */
router.get(
  '/',
  validatePagination,
  cacheResponse({
    ttl: TTL.LIST,
    tags: (req) => ['escrows', `escrow:list:${req.query.cursor || 'first'}`],
  }),
  conditionalGet(),
  escrowController.listEscrows,
);

/**
 * @route  POST /api/escrows/broadcast
 * @desc   Broadcast a signed XDR transaction to create/fund an escrow.
 *         Logs the CREATE transition to the audit trail.
 *         Invalidates escrow list and dashboard stats caches.
 */
router.post(
  '/broadcast',
  assertAuthorizedActor,
  settlementFailureTelemetry,
  validateSettlementRequest,
  validateBroadcast,
  assertAuditRecorded,
  invalidateOn({ tags: ['escrows', 'stats:volume', 'stats:active', 'stats:success'] }),
  auditTransitionMiddleware(),
  escrowController.broadcastCreateEscrow,
);

/**
 * @route  POST /api/escrows/:id/clone
 * @desc   Duplicate an escrow's title/description/milestones/participant addresses
 *         into a new Draft escrow owned by the requesting user.
 * @body   { title?, amount?, deadline? } optional overrides
 */
router.post(
  '/:id/clone',
  assertAuthorizedActor,
  validateEscrowId,
  assertAuditRecorded,
  invalidateOn({ tags: ['escrows'] }),
  escrowController.cloneEscrow,
);

/**
 * @route  PATCH /api/escrows/:id/metadata
 * @desc   Merge-update the escrow's custom metadata object (client/freelancer/admin only).
 */
router.patch(
  '/:id/metadata',
  assertAuthorizedActor,
  validateEscrowId,
  assertAuditRecorded,
  invalidateOn({ tags: (req) => ['escrows', `escrow:${req.params.id}`] }),
  escrowController.updateEscrowMetadata,
);

/**
 * @route  GET /api/escrows/:id/audit
 * @desc   Immutable audit trail of state transitions for a specific escrow.
 *         Accessible by the escrow parties (client/freelancer) and admins.
 */
router.get('/:id/audit', validateEscrowId, escrowController.getEscrowAudit);

/**
 * @route  GET /api/escrows/:id/milestones
 */
router.get(
  '/:id/milestones',
  validateEscrowId,
  validatePagination,
  cacheResponse({
    ttl: TTL.DETAIL,
    tags: (req) => [`escrow:${req.params.id}`, 'milestones'],
  }),
  escrowController.getMilestones,
);

/**
 * @route  GET /api/escrows/:id/milestones/:milestoneId
 */
router.get(
  '/:id/milestones/:milestoneId',
  validateEscrowId,
  cacheResponse({
    ttl: TTL.DETAIL,
    tags: (req) => [
      `escrow:${req.params.id}`,
      `milestone:${req.params.id}:${req.params.milestoneId}`,
    ],
  }),
  escrowController.getMilestone,
);

/**
 * @route  GET /api/escrows/:id/milestones/:milestoneId/history
 * @desc   Paginated (oldest-first) status-change history for a milestone.
 *         Accessible by escrow participants (client/freelancer/arbiter) and admins.
 */
router.get(
  '/:id/milestones/:milestoneId/history',
  validateEscrowId,
  validatePagination,
  escrowController.getMilestoneHistory,
);

/**
 * @route  POST /api/escrows/:id/messages
 */
router.post(
  '/:id/messages',
  validateEscrowId,
  validateSendMessage,
  escrowMessageController.sendMessage,
);

/**
 * @route  GET /api/escrows/:id/messages
 */
router.get(
  '/:id/messages',
  validateEscrowId,
  validatePagination,
  escrowMessageController.listMessages,
);

/**
 * @route  POST /api/escrows/:id/messages/read
 */
router.post('/:id/messages/read', validateEscrowId, escrowMessageController.markRead);

/**
 * @route  GET /api/escrows/:id
 */
router.get(
  '/:id',
  validateEscrowId,
  cacheResponse({
    ttl: TTL.DETAIL,
    tags: (req) => ['escrows', `escrow:${req.params.id}`],
  }),
  escrowController.getEscrow,
);

/**
 * @route  GET /api/escrows/:id/audit/export
 */
router.get('/:id/audit/export', validateEscrowId, exportBundle);
router.use('/:id/approvals', thresholdRoutes);
router.use('/:id/ownership', ownershipRoutes);

/**
 * @route  GET  /api/escrows/:id/notes
 * @route  POST /api/escrows/:id/notes
 */
router.get('/:id/notes', validateEscrowId, listNotes);
router.post('/:id/notes', validateEscrowId, createNote);

/**
 * @route  PATCH  /api/escrows/:id/notes/:noteId
 * @route  DELETE /api/escrows/:id/notes/:noteId
 */
router.patch('/:id/notes/:noteId', validateEscrowId, updateNote);
router.delete('/:id/notes/:noteId', validateEscrowId, deleteNote);

export default router;
