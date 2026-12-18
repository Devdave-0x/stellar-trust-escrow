import express from 'express';
import authMiddleware from '../middleware/auth.js';
import { distributeRoomKey, getRoomKey, sendMessage, getMessages } from '../controllers/chatController.js';
import respond from '../../lib/respond.js';

/**
 * Cache invalidation rules for /api/chat
 *
 *   - Chat responses are NOT cached: no route here uses `cacheResponse`, neither the
 *     chat controller nor the gateway caches them, and message/room-key reads always hit
 *     the database. There are therefore no cache tags to invalidate and no TTL to wait for.
 *   - Writes (`POST /:escrowId/room-key`, `POST /:escrowId/messages`) do not need to
 *     invalidate anything, and a cache flush (`DELETE /api/admin/cache`) never affects chat.
 *   - If caching is ever added, responses are per participant (room keys are encrypted for
 *     one address, messages are limited to participants of a disputed escrow), so keys must
 *     include the authenticated address and tenant, and both POST routes must invalidate
 *     the matching `GET /:escrowId/...` entries.
 */
const router = express.Router();

const STATUS_CODES = {
  400: 'BAD_REQUEST',
  401: 'UNAUTHORIZED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  409: 'CONFLICT',
  429: 'RATE_LIMITED',
  500: 'INTERNAL_ERROR',
};

/**
 * Normalise every error response on this router to the standard envelope
 * `{ error: { code, message } }`. Auth middleware and the chat controller reply with
 * `{ error: '<message>' }`; those bodies are rewritten before they are sent.
 */
router.use((_req, res, next) => {
  const json = res.json.bind(res);
  res.json = (body) => {
    if (res.statusCode >= 400 && typeof body?.error === 'string') {
      const code = body.code || STATUS_CODES[res.statusCode] || 'ERROR';
      return json({ error: { code, message: body.error } });
    }
    return json(body);
  };
  next();
});

router.use(authMiddleware);

router.post('/:escrowId/room-key', distributeRoomKey);
router.get('/:escrowId/room-key', getRoomKey);
router.post('/:escrowId/messages', sendMessage);
router.get('/:escrowId/messages', getMessages);

// Errors thrown by handlers also use the standard envelope.
// eslint-disable-next-line no-unused-vars
router.use((err, _req, res, _next) => {
  const status = err?.status || err?.statusCode || 500;
  return respond.error(
    res,
    status,
    STATUS_CODES[status] || 'INTERNAL_ERROR',
    status >= 500 ? 'Internal server error' : err.message,
  );
});

export default router;
