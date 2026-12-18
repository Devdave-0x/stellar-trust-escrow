import express from 'express';
import announcementController from '../controllers/announcementController.js';
import authMiddleware from '../middleware/auth.js';
import { idempotencyMiddleware } from '../middleware/idempotency.js';

const router = express.Router();
router.use(authMiddleware);
// This router is currently read-only, but mounting the shared middleware here
// means a future acknowledgement/recovery mutation cannot accidentally bypass
// the same replay protection used by the admin announcement endpoints.
// GET /active remains unchanged because the middleware only handles POST/PATCH.
router.use(idempotencyMiddleware());

/**
 * @route  GET /api/announcements/active
 * @desc   Announcements currently active (between startsAt/endsAt) for the
 *         current user's tenant, plus any global (target=all) announcements
 */
router.get('/active', announcementController.listActive);

export default router;
