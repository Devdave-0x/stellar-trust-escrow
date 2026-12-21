/**
 * Advanced Real-time API Analytics and Usage Tracking Pipeline
 *
 * Intercepts every REST request to measure latency, track HTTP status
 * distributions, and record per-route usage metrics. Metrics are flushed
 * asynchronously to avoid blocking the response path.
 *
 * ## Exported aggregates (for admin dashboards)
 *   analytics.getSnapshot()  – current in-memory metrics
 *   analytics.reset()        – clear counters (e.g. after a flush)
 *
 * ## Configuration (environment variables)
 *   ANALYTICS_FLUSH_INTERVAL_MS  – how often to flush to DB (default 10_000)
 *   ANALYTICS_DB_URL             – InfluxDB / TimescaleDB connection string
 *
 * @module middleware/analytics
 */

import { performance } from 'node:perf_hooks';
import { getLogger } from '../../config/logger.js';

// ── In-memory metric store ────────────────────────────────────────────────────

/**
 * @typedef {Object} RouteMetrics
 * @property {number} requests   – total request count
 * @property {number} totalMs    – cumulative latency in ms
 * @property {number} minMs      – minimum observed latency
 * @property {number} maxMs      – maximum observed latency
 * @property {Record<string,number>} statusCodes – count per HTTP status code
 * @property {Record<string,number>} methods     – count per HTTP method
 */

/** @type {Map<string, RouteMetrics>} */
const routeMetrics = new Map();

/** Global counters */
const globalCounters = {
  totalRequests: 0,
  totalErrors: 0, // 4xx + 5xx
  totalLatencyMs: 0,
};

/**
 * Ledger settlement telemetry counters. These track the Stellar settlement
 * boundary (submission, confirmation, rejection, retry, recovery) so that
 * ledger-facing failures are observable and never silently dropped.
 */
const ledgerCounters = {
  submitted: 0,
  confirmed: 0,
  rejected: 0,
  retried: 0,
  recovered: 0,
  invalid: 0,
  flushFailures: 0,
};

/** Bounded buffer of pending ledger telemetry events awaiting flush. */
const MAX_PENDING_EVENTS = 500;
/** @type {Array<Object>} */
const pendingLedgerEvents = [];
let droppedLedgerEvents = 0;
=======

// ── Helpers ───────────────────────────────────────────────────────────────────

/**
 * Normalise a URL path by replacing numeric/UUID segments with placeholders
 * so that `/escrows/123` and `/escrows/456` map to the same route key.
 *
 * @param {string} path
 * @returns {string}
 */
function normalisePath(path) {
  return path
    .replace(/\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '/:uuid')
    .replace(/\/\d+/g, '/:id');
}

/**
 * Validate the Stellar transaction boundary and signer fields carried on a
 * request that has escrow/ledger context. Returns a list of validation errors
 * (empty when valid). Never throws.
 *
 * @param {import('express').Request} req
 * @returns {string[]}
 */
function validateLedgerContext(req) {
  const errors = [];
  const ctx = req?.ledgerContext ?? req?.stellarContext ?? req?.body?.ledgerContext;
  if (!ctx || typeof ctx !== 'object') return errors;

  // Transaction boundary: a Stellar transaction envelope must be identified by
  // a transaction hash and a sequence number (ledger boundary).
  if (ctx.transactionHash !== undefined) {
    if (typeof ctx.transactionHash !== 'string' || !/^[0-9a-f]{64}$/i.test(ctx.transactionHash)) {
      errors.push('invalid_transaction_hash');
    }
  }
  if (ctx.sequence !== undefined) {
    const seq = Number(ctx.sequence);
    if (!Number.isInteger(seq) || seq < 0) {
      errors.push('invalid_sequence');
    }
  }

  // Signer assumptions: signer public key must be a valid Stellar G-address
  // and the signature must be present when a signer is declared.
  if (ctx.signer !== undefined) {
    if (typeof ctx.signer !== 'string' || !/^G[A-Z2-7]{55}$/.test(ctx.signer)) {
      errors.push('invalid_signer');
    }
  }
  if (ctx.signature !== undefined) {
    if (typeof ctx.signature !== 'string' || ctx.signature.length === 0) {
      errors.push('invalid_signature');
    }
  }

  return errors;
}

/**
 * Emit structured ledger telemetry via the existing logger and buffer the
 * event for the next flush. Never throws and never blocks the request path.
 *
 * @param {string} event  – e.g. 'ledger_submission_success'
 * @param {Object} [fields]
 */
function emitLedgerTelemetry(event, fields = {}) {
  const payload = { message: event, type: 'ledger', ...fields };

  try {
    const logger = getLogger();
    if (event.endsWith('_rejected') || event.endsWith('_error') || event.endsWith('_failure')) {
      logger.warn(payload);
    } else {
      logger.info(payload);
    }
  } catch {
    // Logging must never break request handling.
  }

  if (pendingLedgerEvents.length >= MAX_PENDING_EVENTS) {
    // Drop the oldest event rather than growing unbounded; count the drop so
    // data loss is observable instead of silent.
    pendingLedgerEvents.shift();
    droppedLedgerEvents += 1;
  }
  pendingLedgerEvents.push({ ...payload, timestamp: Date.now() });
}
=======

/**
 * Return or create a RouteMetrics entry for the given key.
 *
 * @param {string} key
 * @returns {RouteMetrics}
 */
function getOrCreate(key) {
  if (!routeMetrics.has(key)) {
    routeMetrics.set(key, {
      requests: 0,
      totalMs: 0,
      minMs: Infinity,
      maxMs: 0,
      statusCodes: {},
      methods: {},
    });
  }
  return routeMetrics.get(key);
}

/**
 * Record a completed request into the in-memory store.
 * Called asynchronously via setImmediate so it never blocks the response.
 *
 * @param {string} method
 * @param {string} rawPath
 * @param {number} statusCode
 * @param {number} durationMs
 */
function record(method, rawPath, statusCode, durationMs) {
  const route = normalisePath(rawPath);
  const key = `${method} ${route}`;
  const m = getOrCreate(key);

  m.requests += 1;
  m.totalMs += durationMs;
  if (durationMs < m.minMs) m.minMs = durationMs;
  if (durationMs > m.maxMs) m.maxMs = durationMs;

  const sc = String(statusCode);
  m.statusCodes[sc] = (m.statusCodes[sc] ?? 0) + 1;
  m.methods[method] = (m.methods[method] ?? 0) + 1;

  globalCounters.totalRequests += 1;
  globalCounters.totalLatencyMs += durationMs;
  if (statusCode >= 400) globalCounters.totalErrors += 1;
}

// ── Async DB flush ────────────────────────────────────────────────────────────

const FLUSH_INTERVAL_MS = Number(process.env.ANALYTICS_FLUSH_INTERVAL_MS ?? 10_000);

/**
 * Flush current metrics snapshot to the configured time-series database.
 * Runs in the background; errors are logged but never propagate to requests.
 */
async function flushToDatabase() {
  const snapshot = getSnapshot();
  if (snapshot.totalRequests === 0) return;

  const logger = getLogger();

  try {
    const dbUrl = process.env.ANALYTICS_DB_URL;
    if (dbUrl) {
      // Write to InfluxDB line protocol or TimescaleDB via HTTP.
      // The actual HTTP call is intentionally kept dependency-free here;
      // operators can swap in their preferred client.
      const lines = snapshot.routes.map(({ route, metrics }) => {
        const avg = metrics.requests > 0 ? metrics.totalMs / metrics.requests : 0;
        return (
          `api_route,route=${encodeURIComponent(route)} ` +
          `requests=${metrics.requests}i,` +
          `avg_latency_ms=${avg.toFixed(3)},` +
          `min_latency_ms=${metrics.minMs === Infinity ? 0 : metrics.minMs.toFixed(3)},` +
          `max_latency_ms=${metrics.maxMs.toFixed(3)} ` +
          `${Date.now()}000000`
        );
      });

      await fetch(dbUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain' },
        body: lines.join('\n'),
      });
    }

    logger.info({
      message: 'analytics_flush',
      type: 'analytics',
      totalRequests: snapshot.totalRequests,
      totalErrors: snapshot.totalErrors,
      avgLatencyMs: snapshot.avgLatencyMs,
      routeCount: snapshot.routes.length,
    });
  } catch (err) {
    ledgerCounters.flushFailures += 1;
    logger.warn({
      message: 'analytics_flush_error',
      type: 'analytics',
      error: err?.message,
      pendingLedgerEvents: pendingLedgerEvents.length,
    });
    // Preserve buffered ledger events for the next flush attempt so a
    // dependency failure does not cause silent data loss.
    emitLedgerTelemetry('ledger_flush_failure', {
      error: err?.message,
      pending: pendingLedgerEvents.length,
    });
  }
}
=======

// Start background flush loop (no-op if interval is 0)
if (FLUSH_INTERVAL_MS > 0) {
  setInterval(flushToDatabase, FLUSH_INTERVAL_MS).unref();
}

// ── Public API ────────────────────────────────────────────────────────────────

/**
 * Returns a point-in-time snapshot of all collected metrics.
 *
 * @returns {{
 *   totalRequests: number,
 *   totalErrors: number,
 *   avgLatencyMs: number,
 *   routes: Array<{route: string, metrics: RouteMetrics}>
 * }}
 */
export function getSnapshot() {
  const avg =
    globalCounters.totalRequests > 0
      ? globalCounters.totalLatencyMs / globalCounters.totalRequests
      : 0;

  return {
    totalRequests: globalCounters.totalRequests,
    totalErrors: globalCounters.totalErrors,
    avgLatencyMs: Math.round(avg * 1000) / 1000,
    ledger: { ...ledgerCounters, pendingEvents: pendingLedgerEvents.length, droppedEvents: droppedLedgerEvents },
    routes: Array.from(routeMetrics.entries()).map(([route, metrics]) => ({
      route,
      metrics: { ...metrics, statusCodes: { ...metrics.statusCodes } },
    })),
  };
}
=======

/**
 * Reset all in-memory counters (e.g. after a successful DB flush).
 */
export function reset() {
  routeMetrics.clear();
  globalCounters.totalRequests = 0;
  globalCounters.totalErrors = 0;
  globalCounters.totalLatencyMs = 0;
  ledgerCounters.submitted = 0;
  ledgerCounters.confirmed = 0;
  ledgerCounters.rejected = 0;
  ledgerCounters.retried = 0;
  ledgerCounters.recovered = 0;
  ledgerCounters.invalid = 0;
  ledgerCounters.flushFailures = 0;
  pendingLedgerEvents.length = 0;
  droppedLedgerEvents = 0;
}
=======

// ── Middleware ────────────────────────────────────────────────────────────────

/**
 * Express middleware that measures request latency and records analytics.
 * Recording is deferred via setImmediate so it never adds latency to responses.
 *
 * @param {import('express').Request}  req
 * @param {import('express').Response} res
 * @param {import('express').NextFunction} next
 */
const analyticsMiddleware = (req, res, next) => {
  const startMs = performance.now();

  // Validate Stellar transaction boundary / signer fields when present.
  // Invalid input is recorded as telemetry and surfaced via the existing
  // error convention (400) without throwing.
  const validationErrors = validateLedgerContext(req);
  if (validationErrors.length > 0) {
    ledgerCounters.invalid += 1;
    emitLedgerTelemetry('ledger_request_invalid', {
      errors: validationErrors,
      method: req.method,
      path: req.originalUrl?.split('?')[0] ?? req.path,
    });
    if (!res.headersSent) {
      res.status(400).json({ error: 'invalid_ledger_context', details: validationErrors });
      return;
    }
  }

  res.on('finish', () => {
    const durationMs = performance.now() - startMs;
    const rawPath = req.originalUrl?.split('?')[0] ?? req.path;

    // Prefix the metric key with the tenant slug so per-tenant dashboards can
    // filter without post-processing, and aggregate keys remain unambiguous
    // across tenants that share the same route patterns.
    const tenantPrefix = req.tenant?.slug ? `[${req.tenant.slug}] ` : '';
    const path = `${tenantPrefix}${rawPath}`;

    // Defer recording to avoid blocking the response
    setImmediate(() => {
      record(req.method, path, res.statusCode, durationMs);

      // Emit ledger settlement telemetry based on the response outcome.
      const ctx = req?.ledgerContext ?? req?.stellarContext ?? req?.body?.ledgerContext;
      if (ctx && typeof ctx === 'object') {
        if (res.statusCode >= 200 && res.statusCode < 300) {
          ledgerCounters.submitted += 1;
          ledgerCounters.confirmed += 1;
          emitLedgerTelemetry('ledger_submission_success', {
            statusCode: res.statusCode,
            transactionHash: ctx.transactionHash,
          });
        } else if (res.statusCode >= 400 && res.statusCode < 500) {
          ledgerCounters.rejected += 1;
          emitLedgerTelemetry('ledger_submission_rejected', {
            statusCode: res.statusCode,
            transactionHash: ctx.transactionHash,
          });
        } else if (res.statusCode >= 500) {
          ledgerCounters.retried += 1;
          emitLedgerTelemetry('ledger_submission_retry', {
            statusCode: res.statusCode,
            transactionHash: ctx.transactionHash,
          });
        }
      }
    });
  });

  next();
};
=======

export default analyticsMiddleware;
