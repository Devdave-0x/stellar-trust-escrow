/**
 * User Identity Middleware
 *
 * The platform identifies users by Stellar address rather than a session
 * system. Callers assert their identity via the `x-user-address` header;
 * this populates `req.userAddress` for downstream ownership checks.
 *
 * NOTE: this trusts the caller-supplied header. It is not a substitute for
 * real authentication (e.g. a signed challenge) — see Issue #221 for context.
 *
 * @module middleware/requireUser
 */

import { createModuleLogger } from '../../config/logger.js';

const STELLAR_ADDRESS_RE = /^G[A-Z2-7]{55}$/;
const log = createModuleLogger('requireUser');

/**
 * Identity header validation does not call a remote signer or ledger service.
 * Retrying a malformed or absent header would only repeat the same rejection,
 * so the middleware deliberately has no retry budget and no timeout.
 */
export const REQUIRE_USER_RETRY_POLICY = Object.freeze({
  retries: 0,
  timeoutMs: 0,
  retryable: false,
});

/**
 * Metrics are optional infrastructure: authentication must continue even if
 * the host application has no metrics sink or the sink is unavailable.
 */
export function recordRequireUserMetric(req, outcome) {
  const labels = { outcome, method: req.method || 'UNKNOWN' };
  const metrics = req.metrics || req.app?.locals?.metrics;
  try {
    metrics?.increment?.('escrow_user_identity_checks_total', labels);
  } catch (error) {
    log.warn({
      message: 'require_user_metric_failed',
      outcome,
      requestId: req.requestId || req.correlationId || null,
      error: error instanceof Error ? error.message : 'metric sink failure',
    });
  }
  log.info({
    message: 'require_user_identity_checked',
    outcome,
    method: labels.method,
    requestId: req.requestId || req.correlationId || null,
  });
}

function rejectIdentity(req, res, status, code, error) {
  recordRequireUserMetric(req, code);
  return res.status(status).json({
    error,
    code,
    retryable: REQUIRE_USER_RETRY_POLICY.retryable,
  });
}

const requireUser = (req, res, next) => {
  const address = req.headers['x-user-address'];

  if (typeof address !== 'string' || address.length === 0) {
    return rejectIdentity(
      req,
      res,
      401,
      'USER_ADDRESS_REQUIRED',
      'x-user-address header is required.',
    );
  }

  if (!STELLAR_ADDRESS_RE.test(address)) {
    return rejectIdentity(
      req,
      res,
      400,
      'USER_ADDRESS_INVALID',
      'x-user-address must be a valid Stellar address.',
    );
  }

  req.userAddress = address;
  recordRequireUserMetric(req, 'accepted');
  next();
};

/** True if the request carries a valid admin API key, without rejecting the request. */
export const isAdminRequest = (req) => {
  const adminKey = process.env.ADMIN_API_KEY;
  const providedKey = req.headers['x-admin-api-key'];
  return Boolean(adminKey) && providedKey === adminKey;
};

export default requireUser;
