import express from 'express';
import adminAuth from '../middleware/adminAuth.js';
import complianceController from '../controllers/complianceController.js';
import respond from '../../lib/respond.js';

const router = express.Router();

const STATUS_CODES = {
  400: 'BAD_REQUEST',
  401: 'UNAUTHORIZED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  429: 'RATE_LIMITED',
  500: 'INTERNAL_ERROR',
  501: 'NOT_IMPLEMENTED',
};

/**
 * Normalise every error response on this router to the standard envelope
 * `{ error: { code, message } }`. Upstream middleware and controllers reply with
 * `{ error: '<message>'[, code] }`; those bodies are rewritten before sending.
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

router.use(adminAuth);

router.get('/reports/:type', complianceController.generateReport);
router.get('/reports/:type/export', complianceController.exportReport);
router.get('/schedules', complianceController.listSchedules);
router.post('/schedules', complianceController.createSchedule);
router.post('/schedules/:id/run', complianceController.runSchedule);
router.patch('/schedules/:id/disable', complianceController.disableSchedule);

// Unhandled errors thrown by handlers also use the standard envelope.
// eslint-disable-next-line no-unused-vars
router.use((err, _req, res, _next) => {
  const status = err?.status || err?.statusCode || 500;
  return respond.error(res, status, STATUS_CODES[status] || 'INTERNAL_ERROR', status >= 500 ? 'Internal server error' : err.message);
});

export default router;
