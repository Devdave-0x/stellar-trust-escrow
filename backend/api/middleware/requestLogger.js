import { randomUUID } from 'node:crypto';
import { getLogger, requestContext } from '../../config/logger.js';

const CORRELATION_HEADER = 'x-correlation-id';

/**
 * Stable error response shape for request-bound middleware failures.
 * The request id lets an operator correlate a client-visible rejection with
 * the structured request log without exposing the original exception.
 */
export function standardErrorEnvelope(code, message, requestId = null) {
  return { error: { code, message, requestId } };
}

/**
 * Assigns a request id (header X-Request-Id or generated), forwards any
 * upstream X-Correlation-Id through to the response, exposes both on req,
 * and runs the rest of the chain inside AsyncLocalStorage.
 */
export function assignRequestContext(req, res, next) {
  const requestId =
    (typeof req.headers['x-request-id'] === 'string' && req.headers['x-request-id'].trim()) ||
    randomUUID();

  // Forward correlation ID from upstream gateway / load balancer so distributed
  // traces can link spans across services without needing a tracing SDK.
  const correlationId =
    (typeof req.headers[CORRELATION_HEADER] === 'string' &&
      req.headers[CORRELATION_HEADER].trim()) ||
    requestId;

  req.id = requestId;
  req.correlationId = correlationId;
  res.setHeader('X-Request-Id', requestId);
  res.setHeader('X-Correlation-Id', correlationId);

  requestContext.run({ requestId, correlationId }, () => next());
}

/**
 * One structured JSON line per HTTP request when the response finishes.
 * Includes tenant slug when available so multi-tenant log queries can filter
 * by tenant without joining on request path.
 */
export function httpRequestLogger(req, res, next) {
  const start = process.hrtime.bigint();

  res.on('finish', () => {
    const durationNs = process.hrtime.bigint() - start;
    const durationMs = Number(durationNs) / 1e6;

    const pathOnly = req.originalUrl?.split('?')[0] || req.path;

    getLogger().info({
      message: 'http_request',
      type: 'http_request',
      requestId: req.id,
      correlationId: req.correlationId,
      tenantSlug: req.tenant?.slug ?? undefined,
      method: req.method,
      path: pathOnly,
      statusCode: res.statusCode,
      durationMs: Math.round(durationMs * 1000) / 1000,
      contentLength: res.getHeader('content-length') ?? undefined,
      userAgent: req.get('user-agent') ?? undefined,
    });
  });

  next();
}

/**
 * Optional terminal error middleware for applications using this request
 * context module. Mount it after routes. It intentionally preserves known
 * 4xx messages, while replacing unexpected 5xx details with a stable public
 * message and retaining the original error only in structured logs.
 */
export function requestErrorEnvelope(err, req, res, next) {
  if (res.headersSent) return next(err);

  const requestedStatus = Number(err?.statusCode ?? err?.status);
  const status = Number.isInteger(requestedStatus) && requestedStatus >= 400 && requestedStatus <= 599
    ? requestedStatus
    : 500;
  const code = typeof err?.code === 'string' && err.code.trim()
    ? err.code
    : status >= 500
      ? 'INTERNAL_ERROR'
      : 'REQUEST_ERROR';
  const message = status >= 500
    ? 'Internal server error'
    : typeof err?.message === 'string' && err.message.trim()
      ? err.message
      : 'Request failed';

  getLogger().error({
    message: 'http_request_failed',
    type: 'http_request_failed',
    requestId: req.id ?? null,
    correlationId: req.correlationId ?? null,
    statusCode: status,
    errorCode: code,
    errorName: err?.name ?? 'Error',
    err,
  });

  return res.status(status).json(standardErrorEnvelope(code, message, req.id ?? null));
}
