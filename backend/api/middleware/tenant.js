import prisma from '../../lib/prisma.js';
import { DEFAULT_TENANT_SLUG, runWithTenantContext } from '../../lib/tenantContext.js';
import { createModuleLogger } from '../../config/logger.js';

const log = createModuleLogger('tenantMiddleware');

export const DEFAULT_TENANT_PAGE_SIZE = 25;
export const MAX_TENANT_PAGE_SIZE = 100;
export const MAX_TENANT_PAGE = 10_000;
const TENANT_RESOLUTION_KEY = Symbol('tenantResolutionKey');

function buildTenantEmptyState({ title, description, action }) {
  return {
    title,
    description,
    action,
  };
}

function extractHostname(req) {
  const forwardedHost = req.headers['x-forwarded-host'];
  const rawHost = Array.isArray(forwardedHost)
    ? forwardedHost[0]
    : forwardedHost || req.headers.host;

  if (!rawHost) return null;

  return rawHost.split(',')[0].trim().split(':')[0].toLowerCase();
}

function boundedPositiveInteger(value, fallback, maximum) {
  if (value === undefined) return fallback;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 && parsed <= maximum ? parsed : null;
}

/**
 * Normalise tenant-scoped list pagination once at the middleware boundary.
 * Controllers can consume `req.tenantPagination` without re-parsing untrusted
 * query values or accepting an unbounded database offset.
 */
export function attachTenantPagination(req, res) {
  const page = boundedPositiveInteger(req.query?.page, 1, MAX_TENANT_PAGE);
  const limit = boundedPositiveInteger(req.query?.limit, DEFAULT_TENANT_PAGE_SIZE, MAX_TENANT_PAGE_SIZE);
  if (page === null || limit === null) {
    res.status(400).json({
      error: `page must be 1-${MAX_TENANT_PAGE} and limit must be 1-${MAX_TENANT_PAGE_SIZE}`,
      code: 'TENANT_PAGINATION_INVALID',
    });
    return false;
  }
  req.tenantPagination = { page, limit };
  return true;
}

function tenantResolutionKey(req) {
  const tenantId = typeof req.headers['x-tenant-id'] === 'string' ? req.headers['x-tenant-id'].trim() : '';
  const tenantSlug = typeof req.headers['x-tenant-slug'] === 'string' ? req.headers['x-tenant-slug'].trim().toLowerCase() : '';
  return `${tenantId}|${tenantSlug}|${extractHostname(req) || ''}`;
}

async function findTenant(req, database = prisma) {
  const tenantId = req.headers['x-tenant-id'];
  const tenantSlug = req.headers['x-tenant-slug'];
  const hostname = extractHostname(req);

  const or = [];
  if (typeof tenantId === 'string' && tenantId.trim()) {
    or.push({ id: tenantId.trim() });
  }
  if (typeof tenantSlug === 'string' && tenantSlug.trim()) {
    or.push({ slug: tenantSlug.trim().toLowerCase() });
  }
  if (hostname && hostname !== 'localhost' && hostname !== '127.0.0.1') {
    or.push({ domains: { has: hostname } });
  }

  if (or.length > 0) {
    const matchedTenant = await database.tenant.findFirst({
      where: { OR: or },
      select: {
        id: true,
        slug: true,
        name: true,
        status: true,
        domains: true,
        branding: true,
        configuration: true,
        metadata: true,
        createdAt: true,
        updatedAt: true,
      },
    });

    if (matchedTenant) return matchedTenant;
    return null;
  }

  return database.tenant.findFirst({
    where: { slug: DEFAULT_TENANT_SLUG },
    select: {
      id: true,
      slug: true,
      name: true,
      status: true,
      domains: true,
      branding: true,
      configuration: true,
      metadata: true,
      createdAt: true,
      updatedAt: true,
    },
  });
}

export function resolveAuthenticatedTenantId(req) {
  return req.user?.tenantId || req.auth?.tenantId || null;
}

/** Reject header/query tenant spoofing when auth already defines tenant scope. */
export function assertTenantFromAuthenticatedContext(req, res) {
  const authTenant = resolveAuthenticatedTenantId(req);
  const headerTenant = typeof req.headers['x-tenant-id'] === 'string' ? req.headers['x-tenant-id'].trim() : null;
  if (authTenant && headerTenant && headerTenant !== authTenant) {
    res.status(403).json({
      error: 'Tenant mismatch',
      code: 'TENANT_CONTEXT_CONFLICT',
    });
    return false;
  }
  return true;
}

export function createTenantMiddleware({ database = prisma, logger = log } = {}) {
  return async function tenantMiddleware(req, res, next) {
  try {
    if (!assertTenantFromAuthenticatedContext(req, res)) return;
    if (!attachTenantPagination(req, res)) return;

    // Middleware can be mounted both globally and beneath a tenant router.
    // A repeated pass with the same request context is a no-op instead of a
    // second database read, making retries inside a request idempotent.
    const resolutionKey = tenantResolutionKey(req);
    if (req[TENANT_RESOLUTION_KEY] === resolutionKey && req.tenant) {
      return runWithTenantContext(req.tenant, () => next());
    }
    const tenant = await findTenant(req, database);

    if (!tenant) {
      logger.warn({ message: 'tenant_resolution_failed', outcome: 'not_found' });
      return res.status(404).json({
        error: 'Tenant not found',
        emptyState: buildTenantEmptyState({
          title: 'No tenant matched this request',
          description:
            'Check the tenant slug, tenant id, or request hostname and try again.',
          action: 'Provide a valid tenant identifier or configure the default tenant.',
        }),
      });
    }

    if (tenant.status !== 'active') {
      logger.warn({ message: 'tenant_resolution_failed', outcome: 'inactive' });
      const message = tenant.status === 'suspended' ? 'Tenant suspended' : 'Tenant is not active';
      return res.status(403).json({
        error: message,
        emptyState: buildTenantEmptyState({
          title: 'Tenant is unavailable',
          description:
            tenant.status === 'suspended'
              ? 'This tenant is suspended and cannot serve API requests right now.'
              : 'This tenant exists but is not currently active.',
          action: 'Reactivate the tenant or switch to an active tenant before retrying.',
        }),
      });
    }

    req.tenant = tenant;
    req[TENANT_RESOLUTION_KEY] = resolutionKey;
    res.locals.tenant = tenant;
    res.setHeader('X-Tenant-Slug', tenant.slug);
    logger.debug({ message: 'tenant_context_started', outcome: 'active' });

    return runWithTenantContext(tenant, () => next());
  } catch (err) {
    logger.error({ message: 'tenant_resolution_failed', outcome: 'dependency_error', errorType: err.name || 'Error' });
    return next(err);
  }
  };
}

const tenantMiddleware = createTenantMiddleware();

export { findTenant };
export default tenantMiddleware;
