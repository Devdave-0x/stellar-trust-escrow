/**
 * Admin Escrow Routes
 *
 * Admin-only endpoints for inspecting, freezing, force-transitioning,
 * and annotating escrows across all tenants. Stricter rate limits than
 * the standard per-user tier because these are sensitive operations.
 *
 * @module routes/adminEscrowRoutes
 */

import express from 'express';
const router = express.Router();
import requireAdmin from '../middleware/requireAdmin.js';
import adminEscrowController from '../controllers/adminEscrowController.js';
import { createSlidingWindowRateLimiter } from '../middleware/rateLimiter.js';
import { RATE_LIMIT_WINDOW_MS } from '../../config/rateLimits.js';
import { getLogger } from '../../config/logger.js';
import { adminEscrowBoundaryFailuresTotal } from '../../lib/metrics.js';

const log = getLogger();
const MAX_ESCROW_ID = 9_223_372_036_854_775_807n;
const MAX_ADMIN_REASON_LENGTH = 1_000;
const MAX_ADMIN_NOTE_LENGTH = 4_000;
const ESCROW_STATUSES = new Set(['Draft', 'Active', 'Completed', 'Disputed', 'Cancelled']);

const adminSlidingLimiter = createSlidingWindowRateLimiter({
  windowMs: RATE_LIMIT_WINDOW_MS,
  max: 30,
  burstMax: 5,
  prefix: 'admin-escrow',
  message: 'Admin rate limit exceeded. Please retry later.',
});

function operationForRequest(req) {
  if (req.path.endsWith('/freeze')) return 'freeze';
  if (req.path.endsWith('/restore')) return 'restore';
  if (req.path.endsWith('/force-transition')) return 'force_transition';
  if (req.path.endsWith('/notes')) return 'add_note';
  return 'list';
}

function rejectBoundaryRequest(req, res, reason, message) {
  req.adminEscrowBoundaryFailure = reason;
  return res.status(400).json({ error: message, code: 'ADMIN_ESCROW_REQUEST_INVALID' });
}

function validateEscrowId(req, res, next) {
  const raw = req.params.id;
  if (typeof raw !== 'string' || !/^[1-9]\d{0,18}$/.test(raw)) {
    return rejectBoundaryRequest(req, res, 'invalid_escrow_id', 'Escrow id must be a positive integer.');
  }
  if (BigInt(raw) > MAX_ESCROW_ID) {
    return rejectBoundaryRequest(req, res, 'invalid_escrow_id', 'Escrow id is outside the supported range.');
  }
  return next();
}

function validateTextField(field, maxLength, required = false) {
  return (req, res, next) => {
    const value = req.body?.[field];
    if (value === undefined && !required) return next();
    if (typeof value !== 'string' || (required && value.trim().length === 0)) {
      return rejectBoundaryRequest(req, res, `invalid_${field}`, `${field} must be a non-empty string.`);
    }
    if (value.trim().length > maxLength) {
      return rejectBoundaryRequest(req, res, `invalid_${field}`, `${field} must be at most ${maxLength} characters.`);
    }
    return next();
  };
}

function validateForceTransition(req, res, next) {
  const status = req.body?.status;
  if (typeof status !== 'string' || !ESCROW_STATUSES.has(status)) {
    return rejectBoundaryRequest(
      req,
      res,
      'invalid_status',
      `status must be one of: ${[...ESCROW_STATUSES].join(', ')}.`,
    );
  }
  return validateTextField('reason', MAX_ADMIN_REASON_LENGTH)(req, res, next);
}

function observeBoundaryFailure(req, res, next) {
  const operation = operationForRequest(req);
  res.once('finish', () => {
    if (res.statusCode < 400) return;
    const reason = req.adminEscrowBoundaryFailure
      || (res.statusCode === 401 || res.statusCode === 403 ? 'authorization' : null)
      || (res.statusCode === 429 ? 'rate_limit' : null)
      || (res.statusCode >= 500 ? 'internal_error' : 'request_rejected');
    adminEscrowBoundaryFailuresTotal.inc({ operation, reason });
    log.warn({
      message: 'admin_escrow_boundary_rejected',
      operation,
      reason,
      statusCode: res.statusCode,
      requestId: req.id,
    });
  });
  next();
}

// Apply admin auth and stricter rate limiting to all routes in this file
router.use(observeBoundaryFailure);
router.use(requireAdmin);
router.use(adminSlidingLimiter);

// ── Read ───────────────────────────────────────────────────────────────────────

/**
 * @route  GET /api/admin/escrows
 * @desc   List all escrows across tenants with full filter support
 * @query  status, client, freelancer, search, minAmount, maxAmount,
 *         dateFrom, dateTo, include_deleted, page, limit, sortBy, sortOrder
 */
router.get('/', adminEscrowController.listAdminEscrows);

// ── Mutations ─────────────────────────────────────────────────────────────────

/**
 * @route  POST /api/admin/escrows/:id/freeze
 * @desc   Prevent any state changes on the escrow
 * @body   { reason: string }
 */
router.post(
  '/:id/freeze',
  validateEscrowId,
  validateTextField('reason', MAX_ADMIN_REASON_LENGTH, true),
  adminEscrowController.freezeEscrow,
);

/**
 * @route  POST /api/admin/escrows/:id/restore
 * @desc   Clear deletedAt on a soft-deleted escrow
 */
router.post('/:id/restore', validateEscrowId, adminEscrowController.restoreEscrow);

/**
 * @route  POST /api/admin/escrows/:id/force-transition
 * @desc   Manually move escrow to a specified state with reason
 * @body   { status: EscrowStatus, reason: string }
 */
router.post('/:id/force-transition', validateEscrowId, validateForceTransition, adminEscrowController.forceTransition);

/**
 * @route  POST /api/admin/escrows/:id/notes
 * @desc   Add an internal note visible only to admins
 * @body   { note: string }
 */
router.post(
  '/:id/notes',
  validateEscrowId,
  validateTextField('note', MAX_ADMIN_NOTE_LENGTH, true),
  adminEscrowController.addNote,
);

export default router;
