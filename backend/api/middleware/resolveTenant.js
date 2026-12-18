/**
 * Tenant Resolution Middleware
 *
 * Resolves the legacy numeric `x-tenant-id` header without making tenant
 * lookup availability a transaction/signing dependency. A lookup has a small
 * timeout and one retry for transient database failures; after that this
 * optional middleware preserves its legacy fail-open behaviour.
 *
 * @module middleware/resolveTenant
 */

import prisma from '../../lib/prisma.js';

export const TENANT_LOOKUP_TIMEOUT_MS = 750;
export const TENANT_LOOKUP_MAX_ATTEMPTS = 2;

function isRetryableLookupError(error) {
  return (
    error?.code === 'P1001' ||
    error?.code === 'P2024' ||
    error?.name === 'TimeoutError' ||
    error?.name === 'PrismaClientInitializationError'
  );
}

function withTimeout(promise, timeoutMs) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const error = new Error('Tenant lookup timed out');
      error.name = 'TimeoutError';
      reject(error);
    }, timeoutMs);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

export function createResolveTenant({
  database = prisma,
  timeoutMs = TENANT_LOOKUP_TIMEOUT_MS,
  maxAttempts = TENANT_LOOKUP_MAX_ATTEMPTS,
  logger = console,
} = {}) {
  return async function resolveTenant(req, res, next) {
    const tenantId = req.headers['x-tenant-id'];
    const authenticatedTenant = req.user?.tenantId || req.auth?.tenantId;

    if (authenticatedTenant && typeof tenantId === 'string' && tenantId !== authenticatedTenant) {
      return res.status(403).json({ error: 'Tenant mismatch', code: 'TENANT_CONTEXT_CONFLICT' });
    }
    if (typeof tenantId !== 'string' || !/^\d+$/.test(tenantId)) {
      return next();
    }

    const parsedId = Number(tenantId);
    if (!Number.isSafeInteger(parsedId) || parsedId < 1) return next();

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        const tenant = await withTimeout(
          database.tenant.findUnique({ where: { id: parsedId } }),
          timeoutMs,
        );
        if (tenant) req.tenant = tenant;
        return next();
      } catch (err) {
        if (attempt === maxAttempts || !isRetryableLookupError(err)) {
          logger.warn?.({
            message: 'tenant_lookup_unavailable',
            attempt,
            errorType: err?.name || 'Error',
          });
          return next();
        }
      }
    }
    return next();
  };
}

export default createResolveTenant();
