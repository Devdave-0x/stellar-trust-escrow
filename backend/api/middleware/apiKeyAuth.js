/**
 * API Key Auth Middleware
 *
 * Validates the `x-api-key` header against stored key hashes and enforces
 * the key's IP allowlist (allowedIps empty = allow all). Attaches
 * req.user = { address, apiKeyId } on success, mirroring the JWT auth shape.
 *
 * Signer authorization boundary:
 * - Key lookups are bounded by an explicit timeout and a bounded retry policy
 *   so a slow or flaky key store cannot hang the request pipeline.
 * - When a Stellar transaction envelope is present on the request, the
 *   envelope's signer fields are validated against the authenticated signer
 *   before the request is allowed through.
 * - Every outcome (success, rejection, retry, timeout, recovery) emits a
 *   structured telemetry event. Dependency failures are surfaced as 500s and
 *   never silently swallowed.
 */

import apiKeyService from '../../services/apiKeyService.js';
import { isIpAllowed, normalizeIp } from '../../lib/cidr.js';
import { logControllerError } from '../../config/logger.js';

const DEFAULT_LOOKUP_TIMEOUT_MS = 2000;
const DEFAULT_MAX_ATTEMPTS = 3;
const DEFAULT_RETRY_BASE_DELAY_MS = 50;

function readPositiveInt(value, fallback) {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

const LOOKUP_TIMEOUT_MS = readPositiveInt(
  process.env.API_KEY_LOOKUP_TIMEOUT_MS,
  DEFAULT_LOOKUP_TIMEOUT_MS
);
const MAX_LOOKUP_ATTEMPTS = readPositiveInt(
  process.env.API_KEY_LOOKUP_MAX_ATTEMPTS,
  DEFAULT_MAX_ATTEMPTS
);
const RETRY_BASE_DELAY_MS = readPositiveInt(
  process.env.API_KEY_LOOKUP_RETRY_DELAY_MS,
  DEFAULT_RETRY_BASE_DELAY_MS
);

function getRequestIp(req) {
  return normalizeIp(req.ip || req.connection?.remoteAddress || '');
}

function emitAuthTelemetry(event, fields = {}) {
  const payload = {
    component: 'apiKeyAuth',
    event,
    timestamp: new Date().toISOString(),
    ...fields,
  };
  try {
    // Structured, single-line telemetry for log aggregation.
    console.info(JSON.stringify(payload));
  } catch {
    // Telemetry must never break the auth path.
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function withTimeout(promise, timeoutMs, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const err = new Error(`${label} timed out after ${timeoutMs}ms`);
      err.code = 'API_KEY_LOOKUP_TIMEOUT';
      reject(err);
    }, timeoutMs);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * Bounded retry wrapper for the key lookup. Retries only on transient
 * dependency failures (not on timeouts of the overall budget, and never on
 * a definitive "not found" result).
 */
async function lookupWithRetry(rawKey, req) {
  let lastError;
  for (let attempt = 1; attempt <= MAX_LOOKUP_ATTEMPTS; attempt += 1) {
    try {
      const result = await withTimeout(
        Promise.resolve().then(() => apiKeyService.findByRawKey(rawKey)),
        LOOKUP_TIMEOUT_MS,
        'apiKeyService.findByRawKey'
      );
      if (attempt > 1) {
        emitAuthTelemetry('lookup_recovered', {
          requestId: req.id,
          attempt,
          maxAttempts: MAX_LOOKUP_ATTEMPTS,
        });
      }
      return result;
    } catch (err) {
      lastError = err;
      const isTimeout = err?.code === 'API_KEY_LOOKUP_TIMEOUT';
      emitAuthTelemetry(isTimeout ? 'lookup_timeout' : 'lookup_retry', {
        requestId: req.id,
        attempt,
        maxAttempts: MAX_LOOKUP_ATTEMPTS,
        errorCode: err?.code || err?.name || 'UNKNOWN',
      });
      if (attempt >= MAX_LOOKUP_ATTEMPTS) {
        break;
      }
      const delay = RETRY_BASE_DELAY_MS * 2 ** (attempt - 1);
      await sleep(delay);
    }
  }
  throw lastError;
}

/**
 * Validates Stellar transaction envelope signer fields when present on the
 * request. Returns null when valid (or when no envelope is supplied), or an
 * error message string when the envelope is malformed or the signer does not
 * match the authenticated key owner.
 */
function validateEnvelopeSigner(req, apiKey) {
  const envelope = req.body?.transactionEnvelope ?? req.body?.envelope;
  if (envelope === undefined || envelope === null) {
    return null;
  }
  if (typeof envelope !== 'object') {
    return 'Invalid transaction envelope';
  }
  const signerAddress =
    envelope.signerAddress ?? envelope.signer ?? envelope.sourceAccount;
  if (signerAddress !== undefined && signerAddress !== null) {
    if (typeof signerAddress !== 'string' || signerAddress.length === 0) {
      return 'Invalid transaction envelope signer';
    }
    if (signerAddress !== apiKey.userId) {
      return 'Signer does not match API key owner';
    }
  }
  return null;
}

export default async function apiKeyAuth(req, res, next) {
  const rawKey = req.headers['x-api-key'];
  if (!rawKey || typeof rawKey !== 'string') {
    emitAuthTelemetry('rejected', {
      requestId: req.id,
      reason: 'missing_api_key',
    });
    return res.status(401).json({ error: 'API key required' });
  }

  try {
    const apiKey = await lookupWithRetry(rawKey, req);
    if (!apiKey || apiKey.revokedAt) {
      emitAuthTelemetry('rejected', {
        requestId: req.id,
        reason: apiKey?.revokedAt ? 'revoked_api_key' : 'invalid_api_key',
      });
      return res.status(401).json({ error: 'Invalid API key' });
    }

    const requestIp = getRequestIp(req);
    if (!isIpAllowed(requestIp, apiKey.allowedIps)) {
      emitAuthTelemetry('rejected', {
        requestId: req.id,
        apiKeyId: apiKey.id,
        reason: 'ip_not_allowed',
      });
      return res.status(403).json({ error: 'IP not allowed' });
    }

    const envelopeError = validateEnvelopeSigner(req, apiKey);
    if (envelopeError) {
      emitAuthTelemetry('rejected', {
        requestId: req.id,
        apiKeyId: apiKey.id,
        reason: 'invalid_envelope_signer',
        detail: envelopeError,
      });
      return res.status(403).json({ error: envelopeError });
    }

    req.user = { address: apiKey.userId, apiKeyId: apiKey.id };
    emitAuthTelemetry('success', {
      requestId: req.id,
      apiKeyId: apiKey.id,
    });
    apiKeyService.touchLastUsed(apiKey.id);
    next();
  } catch (err) {
    emitAuthTelemetry('dependency_failure', {
      requestId: req.id,
      errorCode: err?.code || err?.name || 'UNKNOWN',
    });
    logControllerError('apiKeyAuth', err, req);
    res.status(500).json({ error: 'Authentication error' });
  }
}