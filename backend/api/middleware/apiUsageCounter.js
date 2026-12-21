/**
 * API Usage Counter Middleware
 *
 * Increments a per-tenant, per-month Redis counter for every request that
 * resolved a tenant (see resolveTenant.js). Key format:
 *   tenant:{id}:api_calls:{year_month}
 *
 * A new key each month means counters reset naturally as INCR starts a
 * fresh key at 0; the scheduled job in lib/jobs/resetUsageCounters.js
 * cleans up stale prior-month keys.
 *
 * Escrow state transitions
 * ------------------------
 * Requests that carry an escrow state transition (either in the request
 * body or as an already-validated `req.escrowTransition`) are treated as a
 * Stellar settlement flow. Before the usage counter is incremented we:
 *
 *   1. Validate the Stellar transaction envelope / signer fields when they
 *      are present (signer checks stay aligned with the envelope: the
 *      signer must match the envelope's source account and the envelope
 *      must carry at least one signature).
 *   2. Assert that the caller is authorized for the transition (tenant
 *      ownership / role) so an unauthorized transition never consumes
 *      quota and never reaches the ledger.
 *   3. Emit structured audit/telemetry records for ledger submission
 *      success, rejection, retry and recovery.
 *
 * Counting remains best-effort: a Redis failure never blocks the request,
 * but it is logged with full context (tenant, key, request id) so usage
 * data is never silently lost.
 *
 * @module middleware/apiUsageCounter
 */

import redis from '../../lib/redis.js';

export function currentYearMonth(date = new Date()) {
  return `${date.getUTCFullYear()}${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
}

export function usageCounterKey(tenantId, yearMonth = currentYearMonth()) {
  return `tenant:${tenantId}:api_calls:${yearMonth}`;
}

/**
 * Escrow lifecycle states that represent a Stellar settlement transition.
 * Anything outside this set is ignored by the audit layer.
 */
export const ESCROW_TRANSITION_STATES = Object.freeze([
  'created',
  'funded',
  'submitted',
  'confirmed',
  'released',
  'refunded',
  'disputed',
  'cancelled',
]);

/**
 * Ledger-facing outcomes we emit audit records for.
 */
export const LEDGER_OUTCOMES = Object.freeze({
  SUBMITTED: 'submitted',
  CONFIRMED: 'confirmed',
  REJECTED: 'rejected',
  RETRY: 'retry',
  RECOVERED: 'recovered',
});

/**
 * Structured audit/telemetry emitter. Kept as a thin wrapper so tests can
 * spy on it and so the log shape stays stable for downstream consumers.
 */
export function emitAudit(event, payload = {}) {
  const record = {
    type: 'escrow.audit',
    event,
    timestamp: new Date().toISOString(),
    ...payload,
  };
  // Structured single-line JSON keeps audit records greppable and parseable.
  console.info('[apiUsageCounter][audit]', JSON.stringify(record));
  return record;
}

/**
 * Extract an escrow transition descriptor from the request, if any.
 * Supports both a pre-validated `req.escrowTransition` (set by an upstream
 * handler) and a raw body payload.
 */
export function extractEscrowTransition(req) {
  if (req.escrowTransition && typeof req.escrowTransition === 'object') {
    return req.escrowTransition;
  }
  const body = req.body;
  if (!body || typeof body !== 'object') return null;
  const candidate = body.escrowTransition || body.transition || body.escrow;
  if (!candidate || typeof candidate !== 'object') return null;
  return candidate;
}

/**
 * Validate the Stellar transaction envelope / signer fields when present.
 *
 * Signer assumptions are aligned with the Stellar transaction envelope:
 *   - the envelope must expose a `sourceAccount` (or `source`) matching the
 *     declared signer;
 *   - the envelope must carry at least one signature;
 *   - the signer must be a non-empty string.
 *
 * Returns `{ valid, reason }`. When no envelope is present the transition
 * is considered valid (nothing to check).
 */
export function validateStellarEnvelope(transition) {
  if (!transition || typeof transition !== 'object') {
    return { valid: false, reason: 'missing_transition' };
  }

  const envelope = transition.envelope || transition.transaction || transition.tx;
  if (!envelope) {
    // No envelope supplied: nothing ledger-facing to validate.
    return { valid: true, reason: null };
  }

  if (typeof envelope !== 'object') {
    return { valid: false, reason: 'invalid_envelope' };
  }

  const sourceAccount = envelope.sourceAccount || envelope.source || envelope.account;
  if (!sourceAccount || typeof sourceAccount !== 'string') {
    return { valid: false, reason: 'missing_source_account' };
  }

  const signer = transition.signer || envelope.signer;
  if (!signer || typeof signer !== 'string') {
    return { valid: false, reason: 'missing_signer' };
  }

  if (signer !== sourceAccount) {
    return { valid: false, reason: 'signer_mismatch' };
  }

  const signatures = envelope.signatures || envelope.signature;
  const hasSignature = Array.isArray(signatures)
    ? signatures.length > 0
    : Boolean(signatures);
  if (!hasSignature) {
    return { valid: false, reason: 'missing_signature' };
  }

  return { valid: true, reason: null };
}

/**
 * Assert the caller is authorized to perform the escrow transition.
 * Authorization is tenant-scoped: the transition's tenant (when declared)
 * must match the resolved tenant, and the caller must carry a role that is
 * permitted to drive settlement transitions.
 */
export function assertTransitionAuthorization(req, transition) {
  const tenant = req.tenant;
  if (!tenant || !tenant.id) {
    return { authorized: false, reason: 'missing_tenant' };
  }

  const transitionTenantId =
    transition?.tenantId ?? transition?.tenant_id ?? transition?.tenant;
  if (transitionTenantId && String(transitionTenantId) !== String(tenant.id)) {
    return { authorized: false, reason: 'tenant_mismatch' };
  }

  const role = req.user?.role || req.auth?.role || tenant.role;
  if (role && !['owner', 'admin', 'operator', 'service'].includes(role)) {
    return { authorized: false, reason: 'insufficient_role' };
  }

  return { authorized: true, reason: null };
}

/**
 * Determine the ledger outcome for a transition so the audit record can be
 * emitted with the right event name. Defaults to `submitted` when the
 * transition does not carry an explicit outcome.
 */
export function resolveLedgerOutcome(transition) {
  const raw = transition?.ledgerOutcome || transition?.outcome || transition?.status;
  if (!raw || typeof raw !== 'string') return LEDGER_OUTCOMES.SUBMITTED;
  const normalized = raw.toLowerCase();
  if (normalized === 'confirmed' || normalized === 'success') return LEDGER_OUTCOMES.CONFIRMED;
  if (normalized === 'rejected' || normalized === 'failed' || normalized === 'error') {
    return LEDGER_OUTCOMES.REJECTED;
  }
  if (normalized === 'retry' || normalized === 'retrying') return LEDGER_OUTCOMES.RETRY;
  if (normalized === 'recovered' || normalized === 'recovery') return LEDGER_OUTCOMES.RECOVERED;
  return LEDGER_OUTCOMES.SUBMITTED;
}

/**
 * Handle an escrow transition: validate, authorize, and emit audit records.
 * Returns `{ allowed, reason }`. When `allowed` is false the caller should
 * not increment the usage counter and should surface the rejection.
 */
export function handleEscrowTransition(req) {
  const transition = extractEscrowTransition(req);
  if (!transition) return { allowed: true, reason: null, transition: null };

  const state = transition.state || transition.status;
  if (state && !ESCROW_TRANSITION_STATES.includes(String(state).toLowerCase())) {
    emitAudit('transition.invalid', {
      requestId: req.id || req.requestId || null,
      tenantId: req.tenant?.id ?? null,
      reason: 'unknown_state',
      state,
    });
    return { allowed: false, reason: 'unknown_state', transition };
  }

  const envelopeCheck = validateStellarEnvelope(transition);
  if (!envelopeCheck.valid) {
    emitAudit('transition.rejected', {
      requestId: req.id || req.requestId || null,
      tenantId: req.tenant?.id ?? null,
      reason: envelopeCheck.reason,
      outcome: LEDGER_OUTCOMES.REJECTED,
    });
    return { allowed: false, reason: envelopeCheck.reason, transition };
  }

  const authCheck = assertTransitionAuthorization(req, transition);
  if (!authCheck.authorized) {
    emitAudit('transition.unauthorized', {
      requestId: req.id || req.requestId || null,
      tenantId: req.tenant?.id ?? null,
      reason: authCheck.reason,
      outcome: LEDGER_OUTCOMES.REJECTED,
    });
    return { allowed: false, reason: authCheck.reason, transition };
  }

  const outcome = resolveLedgerOutcome(transition);
  emitAudit(`ledger.${outcome}`, {
    requestId: req.id || req.requestId || null,
    tenantId: req.tenant?.id ?? null,
    escrowId: transition.escrowId ?? transition.id ?? null,
    state: state ?? null,
    outcome,
    signer: transition.signer ?? transition.envelope?.signer ?? null,
  });

  return { allowed: true, reason: null, transition, outcome };
}

const apiUsageCounter = async (req, res, next) => {
  if (req.tenant) {
    const transitionResult = handleEscrowTransition(req);
    if (!transitionResult.allowed) {
      // Unauthorized or invalid transitions never consume quota and never
      // reach the ledger. Preserve the existing error convention (403 for
      // authorization failures, 400 for invalid input).
      const status = transitionResult.reason === 'tenant_mismatch' ||
        transitionResult.reason === 'insufficient_role' ||
        transitionResult.reason === 'missing_tenant'
        ? 403
        : 400;
      return res.status(status).json({
        error: 'Escrow transition rejected',
        reason: transitionResult.reason,
      });
    }

    const key = usageCounterKey(req.tenant.id);
    try {
      await redis.incr(key);
    } catch (err) {
      // Counting is best-effort; never block the request on Redis being down.
      // Log with full context so usage data is never silently lost.
      console.error('[apiUsageCounter] increment failed:', {
        message: err.message,
        tenantId: req.tenant.id,
        key,
        requestId: req.id || req.requestId || null,
      });
    }
  }
  next();
};

export default apiUsageCounter;