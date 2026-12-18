/**
 * Admin Routes
 *
 * All routes here require the adminAuth middleware (x-admin-api-key header).
 *
 * @module routes/adminRoutes
 */

import express from 'express';
const router = express.Router();
import adminAuth, { issueAdminToken, ADMIN_TOKEN_TTL } from '../middleware/adminAuth.js';
import { requireMfa } from '../middleware/mfaAuth.js';
import adminController from '../controllers/adminController.js';
import tenantController from '../controllers/tenantController.js';
import * as featureFlagController from '../controllers/featureFlagController.js';
import announcementController from '../controllers/announcementController.js';
import disputeCategoryController from '../controllers/disputeCategoryController.js';
import { getAuditLog, rotateSecrets } from '../../lib/secrets.js';
import cache from '../../lib/cache.js';
import auditRoutes from './auditRoutes.js';
import { idempotencyMiddleware } from '../middleware/idempotency.js';
import { getLogger } from '../../config/logger.js';
import { adminOperationTimeoutSignalsTotal } from '../../lib/metrics.js';

const log = getLogger();
const DEFAULT_ADMIN_OPERATION_TIMEOUT_MS = 15_000;
const MAX_ADMIN_OPERATION_TIMEOUT_MS = 60_000;

function adminOperationTimeoutMs(value = process.env.ADMIN_OPERATION_TIMEOUT_MS) {
  const parsed = Number(value ?? DEFAULT_ADMIN_OPERATION_TIMEOUT_MS);
  if (!Number.isSafeInteger(parsed) || parsed < 1_000 || parsed > MAX_ADMIN_OPERATION_TIMEOUT_MS) {
    return DEFAULT_ADMIN_OPERATION_TIMEOUT_MS;
  }
  return parsed;
}

function adminOperationName(req) {
  const path = req.path;
  if (path.startsWith('/users/')) return 'user_management';
  if (path.startsWith('/arbiters/')) return 'arbiter_management';
  if (path.startsWith('/disputes/')) return 'dispute_resolution';
  if (path.startsWith('/tenants/')) return 'tenant_management';
  if (path.startsWith('/announcements')) return 'announcements';
  if (path.startsWith('/feature-flags') || path.startsWith('/flags')) return 'feature_flags';
  if (path.startsWith('/escrows/')) return 'escrow_management';
  if (path.startsWith('/stellar/')) return 'stellar_reconciliation';
  if (path.startsWith('/keys/') || path.startsWith('/secrets/')) return 'key_management';
  if (path.startsWith('/rate-limits/')) return 'rate_limits';
  if (path === '/settings') return 'settings';
  return 'admin_mutation';
}

/**
 * Privileged mutations must not be retried blindly: callers may retry only
 * with an Idempotency-Key, and controllers that call external services can
 * opt into `req.adminOperationSignal` for cancellation. The timer does not
 * manufacture a response, because an operation without abort support could
 * otherwise commit after a timeout response was sent to the caller.
 */
function adminMutationPolicy(req, res, next) {
  if (!['POST', 'PATCH', 'DELETE'].includes(req.method)) return next();

  const timeoutMs = adminOperationTimeoutMs();
  const operation = adminOperationName(req);
  const controller = new AbortController();
  req.adminOperationSignal = controller.signal;
  res.setHeader('X-Retry-Policy', 'retry-with-idempotency-key');
  res.setHeader('X-Operation-Timeout-Ms', String(timeoutMs));

  const timer = setTimeout(() => {
    controller.abort();
    adminOperationTimeoutSignalsTotal.inc({ operation });
    log.warn({
      message: 'admin_operation_timeout_signal',
      operation,
      timeoutMs,
      requestId: req.id,
    });
  }, timeoutMs);
  const clearTimer = () => clearTimeout(timer);
  res.once('finish', clearTimer);
  res.once('close', clearTimer);
  return next();
}

// Apply admin authentication to all routes in this file
router.use(adminAuth);
// Successful admin mutations with an Idempotency-Key are replay-safe for 24h;
// requests without a key retain the existing backwards-compatible behavior.
router.use(idempotencyMiddleware());
router.use(adminMutationPolicy);

router.use('/audit', auditRoutes);

// ── Auth ─────────────────────────────────────────────────────────────────────
/**
 * @route  POST /api/admin/auth/login
 * @desc   Exchange a valid admin API key (validated by adminAuth) for a
 *         short-lived HMAC-signed admin session token. Subsequent requests
 *         should send `Authorization: Bearer <token>` instead of the raw key.
 */
router.post('/auth/login', (req, res) => {
  const token = issueAdminToken(req.admin.adminId);
  res.json({
    token,
    tokenType: 'Bearer',
    expiresIn: ADMIN_TOKEN_TTL,
    adminId: req.admin.adminId,
  });
});

// ── Metrics ───────────────────────────────────────────────────────────────────
/**
 * @route  GET /api/admin/metrics
 * @desc   Platform-wide metrics with deltas
 */
router.get('/metrics', adminController.getMetrics);

// ── Stats ──────────────────────────────────────────────────────────────────────
/**
 * @route  GET /api/admin/stats
 * @desc   Platform-wide statistics (total escrows, users, disputes)
 */
router.get('/stats', adminController.getStats);

// ── Arbiters ──────────────────────────────────────────────────────────────────
/**
 * @route  GET /api/admin/arbiters
 * @desc   List all registered arbiters
 */
router.get('/arbiters', adminController.listArbiters);

/**
 * @route  POST /api/admin/arbiters
 * @desc   Register a new arbiter
 * @body   { address: string }
 * @security Requires MFA verification
 */
router.post('/arbiters', requireMfa, adminController.registerArbiter);

/**
 * @route  DELETE /api/admin/arbiters/:address
 * @desc   Remove an arbiter
 * @security Requires MFA verification
 */
router.delete('/arbiters/:address', requireMfa, adminController.removeArbiter);

// ── Users ──────────────────────────────────────────────────────────────────────
/**
 * @route  GET /api/admin/users
 * @desc   List all users with pagination & search
 * @query  page, limit, search
 */
router.get('/users', adminController.listUsers);

/**
 * @route  GET /api/admin/users/:address
 * @desc   Get detailed profile for a single user
 */
router.get('/users/:address', adminController.getUserDetail);

/**
 * @route  POST /api/admin/users/:address/suspend
 * @desc   Suspend a user; logs action to admin audit log
 * @body   { reason: string }
 * @security Requires MFA verification
 */
router.post('/users/:address/suspend', requireMfa, adminController.suspendUser);

/**
 * @route  POST /api/admin/users/:address/unsuspend
 * @desc   Lift a user suspension; restores status to active
 * @body   { reason?: string }
 * @security Requires MFA verification
 */
router.post('/users/:address/unsuspend', requireMfa, adminController.unsuspendUser);

/**
 * @route  POST /api/admin/users/:address/ban
 * @desc   Permanently ban a user; logs action to admin audit log
 * @body   { reason: string }
 * @security Requires MFA verification
 */
router.post('/users/:address/ban', requireMfa, adminController.banUser);

/**
 * @route  GET /api/admin/users/:address/login-history
 * @desc   Full login history (including IP + user agent) for a single wallet address
 * @query  page, limit
 */
router.get('/users/:address/login-history', adminController.getUserLoginHistory);

// ── Disputes ───────────────────────────────────────────────────────────────────
/**
 * @route  GET /api/admin/disputes
 * @desc   List all disputes with pagination or open disputes sorted by escalation risk
 * @query  page, limit, resolved (true|false), status, orderBy
 */
router.get('/disputes', (req, res, next) => {
  if (req.query.status === 'open' && req.query.orderBy === 'escalationRisk') {
    return adminController.getDisputeQueue(req, res, next);
  }
  return adminController.listDisputes(req, res, next);
});

/**
 * @route  GET /api/admin/arbiters/workload
 * @desc   Per-arbiter weekly dispute load, open disputes, resolution latency, reputation
 * @query  weeks (1-12, default 8), tenantId (optional filter)
 */
router.get('/arbiters/workload', adminController.getArbiterWorkload);

/**
 * @route  POST /api/admin/disputes/:id/resolve
 * @desc   Resolve an open dispute
 * @body   { clientAmount: string, freelancerAmount: string, notes: string }
 * @security Requires MFA verification
 */
router.post('/disputes/:id/resolve', requireMfa, adminController.resolveDispute);

// ── Settings & Fees ────────────────────────────────────────────────────────────
/**
 * @route  GET /api/admin/settings
 * @desc   Read current platform settings
 */
router.get('/settings', adminController.getSettings);

/**
 * @route  PATCH /api/admin/settings
 * @desc   Update platform settings (fee percentage, etc.)
 * @body   { platformFeePercent: number }
 * @security Requires MFA verification
 */
router.patch('/settings', requireMfa, adminController.updateSettings);

// ── Key Management ─────────────────────────────────────────────────────────────
/**
 * @route  POST /api/admin/keys/rotate
 * @desc   Trigger a manual JWT signing key rotation
 * @security Requires MFA verification
 */
router.post('/keys/rotate', requireMfa, adminController.rotateKeys);

/**
 * @route  GET /api/admin/keys
 * @desc   List active key versions with metadata (no private keys)
 */
router.get('/keys', adminController.listKeys);

// ── Audit Logs ─────────────────────────────────────────────────────────────────
/**
 * @route  GET /api/admin/audit-logs
 * @desc   Paginated audit log of all admin actions
 * @query  page, limit
 */
router.get('/audit-logs', adminController.getAuditLogs);

// ── Rate Limits ────────────────────────────────────────────────────────────────
/**
 * @route  GET /api/admin/rate-limits
 * @desc   List all tier rate limit configurations
 */
router.get('/rate-limits', adminController.getRateLimits);

/**
 * @route  PATCH /api/admin/rate-limits/:tier
 * @desc   Update rate limit max for a specific tier
 * @body   { max: number }
 * @security Requires MFA verification
 */
router.patch('/rate-limits/:tier', requireMfa, adminController.updateRateLimit);

/**
 * @route  GET /api/admin/rate-limits/usage/:userId
 * @desc   Get current usage analytics for a specific user
 */
router.get('/rate-limits/usage/:userId', adminController.getUserRateLimitUsage);

// ── Escrow Archive ─────────────────────────────────────────────────────────────
/**
 * @route  POST /api/admin/escrows/archive
 * @desc   Manually trigger archival of completed/cancelled escrows older than 90 days
 * @security Requires MFA verification
 */
router.post('/escrows/archive', requireMfa, adminController.triggerEscrowArchive);

/**
 * @route  PATCH /api/admin/escrows/bulk-status
 * @desc   Bulk-update the status of up to 50 escrows; partial failures are
 *         reported per-id and do not roll back successful updates
 * @body   { escrow_ids: string[], status: string, reason?: string }
 * @security Requires MFA verification
 */
router.patch('/escrows/bulk-status', requireMfa, adminController.bulkUpdateEscrowStatus);

// ── Stellar Monitor ────────────────────────────────────────────────────────────
/**
 * @route  POST /api/admin/stellar/reconcile
 * @desc   Trigger a manual Horizon reconciliation for monitored accounts
 * @body   { accounts?: string[] }  — omit to reconcile all MONITOR_ACCOUNTS
 */
router.post('/stellar/reconcile', adminController.reconcileStellar);

// ── Tenants ───────────────────────────────────────────────────────────────────
/**
 * @route  GET /api/admin/tenants
 * @desc   Paginated tenant list
 * @query  page, limit, search, plan, status
 */
router.get('/tenants', tenantController.listTenants);
router.post('/tenants', tenantController.createTenant);
/**
 * @route  GET /api/admin/tenants/:tenantId
 * @desc   Tenant detail: plan, limits, usage stats (escrow/user counts, API calls this month)
 */
router.get('/tenants/:tenantId', tenantController.getTenant);
/**
 * @route  PATCH /api/admin/tenants/:tenantId
 * @desc   Update plan, maxUsers, maxEscrowsPerMonth (and other tenant fields)
 */
router.patch('/tenants/:tenantId', tenantController.updateTenant);
/**
 * @route  POST /api/admin/tenants/:tenantId/suspend
 * @desc   Suspend a tenant; all of its users get 403 "Tenant suspended"
 * @body   { reason: string }
 */
router.post('/tenants/:tenantId/suspend', requireMfa, tenantController.suspendTenant);
/**
 * @route  POST /api/admin/tenants/:tenantId/unsuspend
 */
router.post('/tenants/:tenantId/unsuspend', requireMfa, tenantController.unsuspendTenant);
router.get('/tenants/:tenantId/metrics', tenantController.getTenantMetrics);

// ── Announcements ──────────────────────────────────────────────────────────────
/**
 * @route  POST /api/admin/announcements
 * @desc   Create a broadcast announcement (target: all|tenant)
 * @body   { title, body, target, tenantId?, startsAt?, endsAt, createdBy? }
 */
router.post('/announcements', announcementController.createAnnouncement);

/**
 * @route  PATCH /api/admin/announcements/:id
 * @desc   Update an announcement
 */
router.patch('/announcements/:id', announcementController.updateAnnouncement);

/**
 * @route  DELETE /api/admin/announcements/:id
 * @desc   Soft-delete an announcement
 */
router.delete('/announcements/:id', announcementController.deleteAnnouncement);

// ── Dispute Categories ────────────────────────────────────────────────────────
/**
 * @route  GET /api/admin/dispute-categories
 * @desc   List all dispute categories, including inactive ones
 */
router.get('/dispute-categories', disputeCategoryController.adminListCategories);

/**
 * @route  POST /api/admin/dispute-categories
 * @desc   Create a dispute category
 * @body   { name, description?, defaultArbiterPoolId? }
 */
router.post('/dispute-categories', disputeCategoryController.createCategory);

/**
 * @route  PATCH /api/admin/dispute-categories/:id
 * @desc   Update a dispute category
 */
router.patch('/dispute-categories/:id', disputeCategoryController.updateCategory);

/**
 * @route  DELETE /api/admin/dispute-categories/:id
 * @desc   Delete a category, or deactivate it when disputes still reference it
 */
router.delete('/dispute-categories/:id', disputeCategoryController.deleteCategory);

// ── Feature Flags ─────────────────────────────────────────────────────────────
router.get('/flags', featureFlagController.index);
router.post('/flags', featureFlagController.create);
router.patch('/flags/:key', featureFlagController.update);
router.delete('/flags/:key', featureFlagController.destroy);

// Canonical paths per issue #79 (GET /admin/feature-flags, PATCH /admin/feature-flags/:name)
router.get('/feature-flags', featureFlagController.index);
router.post('/feature-flags', featureFlagController.create);
router.patch('/feature-flags/:name', featureFlagController.update);
router.delete('/feature-flags/:name', featureFlagController.destroy);

/**
 * @route  GET /api/admin/secrets/audit
 * @desc   Returns the in-process secrets access audit log.
 *         Wire to a SIEM or persistent store in production.
 */
router.get('/secrets/audit', (_req, res) => {
  res.json({ data: getAuditLog() });
});

/**
 * @route  POST /api/admin/secrets/rotate
 * @desc   Forces an immediate cache invalidation and re-fetch from the
 *         secrets backend. Use after rotating credentials in Vault.
 * @security Requires MFA verification
 */
router.post('/secrets/rotate', requireMfa, async (_req, res) => {
  try {
    await rotateSecrets();
    res.json({ ok: true, message: 'Secrets rotated successfully' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * @route  GET /api/admin/cache/stats
 * @desc   Returns cache hit/miss analytics.
 */
router.get('/cache/stats', (_req, res) => {
  res.json(cache.analytics());
});

/**
 * @route  DELETE /api/admin/cache
 * @desc   Flush the entire cache (all tags and keys).
 * @body   { tag?: string, prefix?: string } — optional scope
 * @security Requires MFA verification
 */
router.delete('/cache', requireMfa, async (req, res) => {
  try {
    const { tag, prefix } = req.body ?? {};
    if (tag) {
      await cache.invalidateTag(tag);
      return res.json({ ok: true, invalidated: `tag:${tag}` });
    }
    if (prefix) {
      await cache.invalidatePrefix(prefix);
      return res.json({ ok: true, invalidated: `prefix:${prefix}` });
    }
    // Full flush — invalidate all known top-level tags
    await cache.invalidateTags([
      'escrows',
      'disputes',
      'reputation',
      'reputation:leaderboard',
      'events',
      'events:stats',
      'events:types',
      'milestones',
    ]);
    res.json({ ok: true, invalidated: 'all' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

export default router;
