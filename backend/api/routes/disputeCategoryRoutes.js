import express from 'express';
import disputeCategoryController from '../controllers/disputeCategoryController.js';
import { cacheResponse, TTL } from '../middleware/cache.js';
import { validate, disputeListQueryRules } from '../middleware/validation.js';

const router = express.Router();

/**
 * @route  GET /api/v1/dispute-categories
 * @desc   Public list of active dispute categories
 *         Paginated: ?page (1..1000000, default 1) & ?limit (1..100, default 100)
 */
router.get(
  '/',
  validate(disputeListQueryRules),
  cacheResponse({ ttl: TTL.LIST, tags: ['dispute-categories'] }),
  disputeCategoryController.listCategories,
);

export default router;
