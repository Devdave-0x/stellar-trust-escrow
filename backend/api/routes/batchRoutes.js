import express from 'express';
import { handleBatch } from '../controllers/batchController.js';
import { errorEnvelope } from '../middleware/audit.js';
import { createModuleLogger } from '../../config/logger.js';

const log = createModuleLogger('batchRoutes');
const router = express.Router();

const READ_ONLY_METHODS = new Set(['GET', 'HEAD']);
const MAX_AUDITED_ITEMS = 20;

const requestIdOf = (req) => req.requestId ?? req.correlationId ?? req.id ?? null;
const hasAuth = (headers) => Boolean(headers?.authorization ?? headers?.Authorization);

/**
 * Authorization assertion: a batch may contain state-changing sub-requests only when
 * every one of them carries credentials (the parent's Authorization header is propagated
 * to sub-requests by the controller, or the item sets its own). Read-only batches are
 * unchanged. A rejected batch is logged and returns the standard error envelope.
 */
function assertBatchAuthorized(req, res, next) {
  const items = Array.isArray(req.body) ? req.body : [];
  const parentAuthed = hasAuth(req.headers);
  const unauthorizedWrite = items.find(
    (item) =>
      !READ_ONLY_METHODS.has(String(item?.method ?? 'GET').toUpperCase()) &&
      !parentAuthed &&
      !hasAuth(item?.headers),
  );
  if (!unauthorizedWrite) return next();

  log.warn({
    message: 'batch_authorization_rejected',
    method: String(unauthorizedWrite.method).toUpperCase(),
    path: String(unauthorizedWrite.url ?? '').split('?')[0],
    requestId: requestIdOf(req),
  });
  return res
    .status(401)
    .json(
      errorEnvelope(
        'UNAUTHORIZED',
        'Authorization is required for state-changing requests in a batch',
        requestIdOf(req),
      ),
    );
}

/**
 * Audit assertion: every batch leaves one structured record with its item count, whether
 * credentials were present (never the credentials themselves), and the method, path (no
 * query string) and resulting status of each sub-request.
 */
function auditBatch(req, res, next) {
  const items = Array.isArray(req.body) ? req.body : [];
  let results = [];
  const json = res.json.bind(res);
  res.json = (body) => {
    if (Array.isArray(body)) results = body;
    return json(body);
  };
  res.on('finish', () => {
    log.info({
      message: 'batch_audit',
      requestId: requestIdOf(req),
      authenticated: hasAuth(req.headers),
      statusCode: res.statusCode,
      itemCount: items.length,
      items: items.slice(0, MAX_AUDITED_ITEMS).map((item, i) => ({
        method: String(item?.method ?? 'GET').toUpperCase(),
        path: String(item?.url ?? '').split('?')[0],
        status: results[i]?.status ?? null,
      })),
    });
  });
  next();
}

/**
 * @route  POST /api/batch
 * @desc   Execute multiple API requests in a single call.
 * @body   Array of { method, url, body?, headers? }
 */
router.post(
  '/',
  (req, res, next) => {
    // Belt-and-suspenders recursive batch guard: dispatchRequest sets this header on every
    // sub-request, so if we see it here the caller has nested a batch inside a batch.
    if (req.headers['x-batch-request']) {
      return res.status(400).json({ error: 'Recursive batch requests are not permitted.' });
    }
    return next();
  },
  auditBatch,
  assertBatchAuthorized,
  handleBatch,
);

export default router;
