/**
 * Require Admin Middleware
 *
 * Checks that the authenticated user has the Admin role.
 * Supports JWT role claims (req.user.roles or req.user.role) and
 * falls back to the legacy x-admin-api-key header for backward compatibility.
 */

import { timingSafeEqual } from 'node:crypto';

const ADMIN_API_KEY = process.env.ADMIN_API_KEY;
export const MAX_ADMIN_PAGE_SIZE = 100;
export const MAX_ADMIN_PAGE = 10_000;

function boundedPositiveInteger(value, fallback, maximum) {
  if (typeof value !== 'string' || !/^[1-9]\d*$/.test(value)) return fallback;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? Math.min(parsed, maximum) : fallback;
}

/**
 * Normalize pagination once at the authorization boundary so sensitive admin
 * list routes never receive an unbounded limit or offset-like page number.
 */
export function parseAdminPagination(query = {}) {
  return {
    page: boundedPositiveInteger(query.page, 1, MAX_ADMIN_PAGE),
    limit: boundedPositiveInteger(query.limit, 25, MAX_ADMIN_PAGE_SIZE),
  };
}

function matchesLegacyAdminKey(providedKey) {
  if (!ADMIN_API_KEY || typeof providedKey !== 'string') return false;
  const expected = Buffer.from(ADMIN_API_KEY);
  const provided = Buffer.from(providedKey);
  return expected.length === provided.length && timingSafeEqual(expected, provided);
}

export default function requireAdmin(req, res, next) {
  const user = req.user;

  if (!user) {
    return res.status(401).json({ error: 'Authentication required.' });
  }

  const roles = user.roles ?? (user.role ? [user.role] : []);
  const isAdminFromJwt = roles.some((r) => r === 'Admin' || r === 'admin');

  if (isAdminFromJwt) {
    req.adminPagination = parseAdminPagination(req.query);
    req.adminAuthorization = { method: 'jwt', subject: user.address ?? user.id ?? null };
    return next();
  }

  if (matchesLegacyAdminKey(req.headers['x-admin-api-key'])) {
    req.adminPagination = parseAdminPagination(req.query);
    req.adminAuthorization = { method: 'legacy_api_key', subject: null };
    return next();
  }

  return res.status(403).json({ error: 'Forbidden: Admin access required.' });
}
