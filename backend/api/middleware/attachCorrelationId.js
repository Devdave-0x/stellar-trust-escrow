import { randomUUID } from 'crypto';
import { runWithContext, getCorrelationContext } from '../../lib/correlationId.js';
import { trace, context } from '@opentelemetry/api';

/**
 * Middleware attachCorrelationId:
 * Reads X-Correlation-Id header or generates crypto.randomUUID().
 * Stores { correlationId, traceId, spanId } in ALS.
 * Sets X-Correlation-Id on response header.
 */
export function attachCorrelationId(req, res, next) {
  const suppliedId = req.headers['x-correlation-id'] || req.headers['x-request-id'];
  const correlationId =
    typeof suppliedId === 'string' && /^[a-zA-Z0-9._:-]{1,128}$/.test(suppliedId)
      ? suppliedId
      : randomUUID();

  // Set X-Correlation-Id on response
  res.setHeader('X-Correlation-Id', correlationId);
  req.correlationId = correlationId;
  req.requestId = correlationId;
  req.cacheInvalidation = {
    scope: req.user?.tenantId || 'public',
    resource: req.baseUrl || req.path,
  };
  res.setHeader('Vary', 'Authorization, X-Tenant-Id');
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
    res.setHeader('Cache-Control', 'no-store');
  }

  // Retrieve OTEL span context if present
  const activeSpan = trace.getSpan(context.active());
  const spanContext = activeSpan?.spanContext();
  const traceId = spanContext?.traceId || '';
  const spanId = spanContext?.spanId || '';

  const store = {
    correlationId,
    traceId,
    spanId,
  };

  runWithContext(store, () => {
    next();
  });
}

export { getCorrelationContext };
export default attachCorrelationId;
