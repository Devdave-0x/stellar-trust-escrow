import express from 'express';
import { query, param } from 'express-validator';
import { getAuditLogs, verifySingleEntry, verifyAuditChain } from '../controllers/auditController.js';
import { validate } from '../middleware/validation.js';
import { createModuleLogger } from '../../config/logger.js';

const log = createModuleLogger('auditRoutes');
const router = express.Router();

/** Audit entry ids are positive 32-bit integers. */
const MAX_ENTRY_ID = 2_147_483_647;
/** Upper bound on how many entries one chain verification may walk. */
const MAX_CHAIN_RANGE = 10_000;

const entryIdRule = (chain, name) =>
  chain
    .isInt({ min: 1, max: MAX_ENTRY_ID })
    .withMessage(`${name} must be an integer between 1 and ${MAX_ENTRY_ID}`);

const listRules = [
  query('page')
    .optional({ values: 'falsy' })
    .isInt({ min: 1, max: 1_000_000 })
    .withMessage('page must be an integer between 1 and 1000000'),
  query('limit')
    .optional({ values: 'falsy' })
    .isInt({ min: 1, max: 200 })
    .withMessage('limit must be an integer between 1 and 200'),
];

const entryRules = [entryIdRule(param('entryId'), 'entryId')];

const chainRules = [
  entryIdRule(query('from'), 'from'),
  entryIdRule(query('to'), 'to').custom((to, { req }) => {
    const from = Number(req.query.from);
    if (Number(to) < from) throw new Error('to must be greater than or equal to from');
    if (Number(to) - from + 1 > MAX_CHAIN_RANGE) {
      throw new Error(`range must not exceed ${MAX_CHAIN_RANGE} entries`);
    }
    return true;
  }),
];

/**
 * Failure telemetry: rejected (4xx) and failed (5xx) requests are logged with the route
 * pattern and request id; connections closed before a response are logged as aborted.
 */
router.use((req, res, next) => {
  const context = () => ({
    method: req.method,
    route: `${req.baseUrl}${req.route?.path ?? '(unmatched)'}`,
    requestId: req.requestId ?? req.correlationId ?? req.id ?? null,
  });
  res.on('finish', () => {
    if (res.statusCode >= 500) {
      log.error({ message: 'audit_route_failure', statusCode: res.statusCode, ...context() });
    } else if (res.statusCode >= 400) {
      log.warn({ message: 'audit_request_rejected', statusCode: res.statusCode, ...context() });
    }
  });
  res.on('close', () => {
    if (!res.writableFinished) log.warn({ message: 'audit_route_aborted', ...context() });
  });
  next();
});

router.get('/', validate(listRules), getAuditLogs);
router.get('/chain/verify', validate(chainRules), verifyAuditChain);
router.get('/:entryId/verify', validate(entryRules), verifySingleEntry);

export default router;
