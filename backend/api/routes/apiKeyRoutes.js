/**
 * API Key Routes
 *
 * Self-service management of a user's own programmatic API keys.
 */

import express from 'express';
import authMiddleware from '../middleware/auth.js';
import { errorEnvelope } from '../middleware/audit.js';
import apiKeyController from '../controllers/apiKeyController.js';

const router = express.Router();

function apiKeyErrorCode(status) {
  if (status === 400) return 'API_KEY_VALIDATION_FAILED';
  if (status === 401) return 'API_KEY_AUTHENTICATION_REQUIRED';
  if (status === 404) return 'API_KEY_NOT_FOUND';
  return 'API_KEY_REQUEST_FAILED';
}

/**
 * API-key routes historically returned `{ error: string }`, including when
 * auth rejected a request before a controller ran.  Normalise only that
 * legacy shape here so successful payloads and already-structured errors keep
 * their public representation.  The request/correlation id lets an operator
 * join a client-visible failure to ledger-submission logs without leaking the
 * underlying error object.
 */
export function standardizeApiKeyErrors(req, res, next) {
  const sendJson = res.json.bind(res);
  res.json = (payload) => {
    if (typeof payload?.error === 'string') {
      return sendJson(
        errorEnvelope(
          apiKeyErrorCode(res.statusCode),
          payload.error,
          req.id ?? req.requestId ?? req.correlationId,
        ),
      );
    }
    return sendJson(payload);
  };
  next();
}

router.use(standardizeApiKeyErrors);
router.use(authMiddleware);

/**
 * @route  POST /api/v1/api-keys
 * @desc   Create a new API key. Returns the raw key once.
 * @body   { name: string, allowedIps?: string[] }
 */
router.post('/', apiKeyController.createKey);

/**
 * @route  GET /api/v1/api-keys
 * @desc   List the requesting user's own API keys (raw key never returned).
 */
router.get('/', apiKeyController.listKeys);

/**
 * @route  PATCH /api/v1/api-keys/:id
 * @desc   Update name and/or allowedIps (CIDR/IP list) on an owned key.
 * @body   { name?: string, allowedIps?: string[] }
 */
router.patch('/:id', apiKeyController.updateKey);

export default router;
