import { appendAuditEntry } from '../../services/auditService.js';

export function errorEnvelope(code, message, requestId) {
  return { error: { code, message, requestId: requestId || null } };
}

export default function auditLog(options = {}) {
  const { skip } = options;

  return (req, res, next) => {
    // Only intercept state-mutating requests
    if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      return next();
    }

    // Check skip function if provided
    if (skip && skip(req)) {
      return next();
    }

    res.on('finish', () => {
      // Must not block the response
      const action = req.method;
      const targetAddress = req.path;
      const performedBy = req.user?.id || 'anonymous';
      const escrowId = req.body?.escrowId;
      const tenantId = req.user?.tenantId; // If available

      const metadata = {
        statusCode: res.statusCode,
        requestId: req.requestId || req.correlationId || null,
        cacheScope: req.cacheInvalidation?.scope || null,
      };

      appendAuditEntry({
        action,
        targetAddress,
        reason: 'API state mutation',
        performedBy,
        escrowId,
        metadata,
        tenantId
      });
    });

    next();
  };
}
