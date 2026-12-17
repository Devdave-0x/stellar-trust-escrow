import { listFlags, createFlag, updateFlag, deleteFlag } from '../../services/featureFlags.js';

/**
 * Feature flag controller — signer authorization boundary.
 *
 * Retry / timeout semantics
 * -------------------------
 * Every flag service call (and any ledger-facing call it performs) is wrapped in
 * `withRetry` + `withTimeout`:
 *   - `FLAG_CALL_TIMEOUT_MS` (default 5000ms) bounds a single attempt.
 *   - `FLAG_CALL_MAX_ATTEMPTS` (default 3) bounds total attempts.
 *   - Only transient failures (timeouts, `ECONNRESET`, `ETIMEDOUT`, `EAI_AGAIN`,
 *     `P2024` connection-pool timeouts, or errors flagged `retryable: true`) are
 *     retried, with exponential backoff (`FLAG_CALL_RETRY_BASE_MS`, default 50ms).
 *   - Deterministic rejections (`P2002`, `P2025`, validation errors) are never
 *     retried and are surfaced with the existing status codes/messages.
 *
 * Signer / envelope validation
 * ----------------------------
 * Mutating endpoints require the `x-admin-api-key` signer header (non-empty
 * string). `key` must be a non-empty string and `tenantId` (when present) must
 * be a non-empty string. Invalid input is rejected with HTTP 400 and the
 * existing `{ error: <message> }` envelope.
 *
 * Cache invalidation rules (transaction confirmation path)
 * --------------------------------------------------------
 * Feature-flag caches are invalidated ONLY after a confirmed ledger success:
 *   - Success: the mutation resolves, then `invalidateFlagCache(tenantId, key)`
 *     runs; the response is sent only after invalidation completes.
 *   - Rejection (deterministic error): no cache invalidation occurs; the cache
 *     remains consistent with the last confirmed ledger state.
 *   - Retry: intermediate failed attempts never invalidate the cache; only the
 *     final confirmed success does.
 *   - Timeout / dependency failure: no cache invalidation occurs (the outcome is
 *     unknown), and the failure is logged with `outcome: 'timeout' | 'error'`
 *     so operators can reconcile against the ledger.
 *
 * Observability
 * -------------
 * Structured JSON logs are emitted for `success`, `rejection`, `timeout`,
 * `retry`, and `error` outcomes, each carrying `op`, `tenantId`, `key`,
 * `attempt`, and `durationMs`.
 */

const DEFAULT_TIMEOUT_MS = 5000;
const DEFAULT_MAX_ATTEMPTS = 3;
const DEFAULT_RETRY_BASE_MS = 50;

const TRANSIENT_CODES = new Set(['ECONNRESET', 'ETIMEDOUT', 'EAI_AGAIN', 'P2024']);

function envInt(name, fallback) {
  const raw = process.env[name];
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function logEvent(event) {
  try {
    // eslint-disable-next-line no-console
    console.log(JSON.stringify({ component: 'featureFlagController', ...event }));
  } catch {
    // Logging must never break request handling.
  }
}

function isTransientError(err) {
  if (!err) return false;
  if (err.code === 'FLAG_CALL_TIMEOUT') return true;
  if (err.retryable === true) return true;
  return TRANSIENT_CODES.has(err.code);
}

function withTimeout(promiseFactory, timeoutMs, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const err = new Error(`${label} timed out after ${timeoutMs}ms`);
      err.code = 'FLAG_CALL_TIMEOUT';
      err.retryable = true;
      reject(err);
    }, timeoutMs);
  });
  return Promise.race([Promise.resolve().then(promiseFactory), timeout]).finally(() => {
    clearTimeout(timer);
  });
}

async function withRetry(op, meta, fn) {
  const timeoutMs = envInt('FLAG_CALL_TIMEOUT_MS', DEFAULT_TIMEOUT_MS);
  const maxAttempts = envInt('FLAG_CALL_MAX_ATTEMPTS', DEFAULT_MAX_ATTEMPTS);
  const baseMs = envInt('FLAG_CALL_RETRY_BASE_MS', DEFAULT_RETRY_BASE_MS);
  const startedAt = Date.now();
  let lastErr;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const result = await withTimeout(fn, timeoutMs, op);
      logEvent({
        op,
        outcome: 'success',
        attempt,
        durationMs: Date.now() - startedAt,
        ...meta,
      });
      return result;
    } catch (err) {
      lastErr = err;
      const transient = isTransientError(err);
      const isTimeout = err?.code === 'FLAG_CALL_TIMEOUT';

      if (transient && attempt < maxAttempts) {
        const delay = baseMs * 2 ** (attempt - 1);
        logEvent({
          op,
          outcome: isTimeout ? 'timeout' : 'retry',
          attempt,
          maxAttempts,
          retryInMs: delay,
          durationMs: Date.now() - startedAt,
          error: err?.message,
          ...meta,
        });
        await new Promise((resolve) => setTimeout(resolve, delay));
        continue;
      }

      logEvent({
        op,
        outcome: isTimeout ? 'timeout' : transient ? 'error' : 'rejection',
        attempt,
        maxAttempts,
        durationMs: Date.now() - startedAt,
        error: err?.message,
        code: err?.code,
        ...meta,
      });
      throw err;
    }
  }

  throw lastErr;
}

function validateSigner(req) {
  const adminId = req.headers['x-admin-api-key'];
  if (typeof adminId !== 'string' || adminId.trim().length === 0) {
    const err = new Error('Missing or invalid x-admin-api-key signer header.');
    err.code = 'INVALID_SIGNER';
    throw err;
  }
  return adminId.trim();
}

function validateKey(key) {
  if (typeof key !== 'string' || key.trim().length === 0) {
    const err = new Error('Flag key is required.');
    err.code = 'INVALID_KEY';
    throw err;
  }
  return key.trim();
}

function validateTenantId(tenantId) {
  if (tenantId === null || tenantId === undefined) return null;
  if (typeof tenantId !== 'string' || tenantId.trim().length === 0) {
    const err = new Error('Invalid tenantId.');
    err.code = 'INVALID_TENANT';
    throw err;
  }
  return tenantId.trim();
}

/**
 * Cache invalidation hook for the transaction confirmation path.
 * Invoked only after a confirmed ledger success (see rules above).
 */
async function invalidateFlagCache(tenantId, key) {
  if (typeof globalThis.__invalidateFeatureFlagCache === 'function') {
    await globalThis.__invalidateFeatureFlagCache({ tenantId, key });
  }
}

export async function index(req, res) {
  const tenantId = validateTenantId(req.query.tenantId || req.tenant?.id || null);
  const flags = await withRetry('listFlags', { tenantId, key: null }, () => listFlags(tenantId));
  res.json({ data: flags });
}

export async function create(req, res) {
  try {
    const adminId = validateSigner(req);
    const tenantId = validateTenantId(req.body?.tenantId || req.tenant?.id || null);
    const flag = await withRetry(
      'createFlag',
      { tenantId, key: req.body?.key ?? null },
      () => createFlag({ ...req.body, tenantId }, adminId),
    );
    await invalidateFlagCache(tenantId, flag?.key ?? req.body?.key ?? null);
    res.status(201).json({ data: flag });
  } catch (err) {
    if (err.code === 'P2002') return res.status(409).json({ error: 'Flag key already exists.' });
    res.status(400).json({ error: err.message });
  }
}

export async function update(req, res) {
  try {
    const key = validateKey(req.params.key || req.params.name);
    const adminId = validateSigner(req);
    const tenantId = validateTenantId(req.body?.tenantId || req.tenant?.id || null);
    const flag = await withRetry(
      'updateFlag',
      { tenantId, key },
      () => updateFlag(key, req.body, adminId),
    );
    await invalidateFlagCache(tenantId, key);
    res.json({ data: flag });
  } catch (err) {
    if (err.code === 'P2025') return res.status(404).json({ error: 'Flag not found.' });
    res.status(400).json({ error: err.message });
  }
}

export async function destroy(req, res) {
  try {
    const key = validateKey(req.params.key || req.params.name);
    const adminId = validateSigner(req);
    const tenantId = validateTenantId(req.body?.tenantId || req.tenant?.id || null);
    await withRetry('deleteFlag', { tenantId, key }, () => deleteFlag(key, adminId));
    await invalidateFlagCache(tenantId, key);
    res.status(204).end();
  } catch (err) {
    if (err.code === 'P2025') return res.status(404).json({ error: 'Flag not found.' });
    res.status(400).json({ error: err.message });
  }
}
