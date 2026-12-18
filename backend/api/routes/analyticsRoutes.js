import express from 'express';
const router = express.Router();
import adminAuth from '../middleware/adminAuth.js';
import analyticsController from '../controllers/analyticsController.js';

/**
 * Cache invalidation contract for transaction-confirmation consumers
 * -----------------------------------------------------------------
 *
 * Analytics endpoints are read-only snapshots.  They never invalidate cache
 * themselves and can temporarily lag a confirmed Stellar transaction while
 * the indexer processes its ledger.  A mutation that changes escrow status,
 * volume, a dispute, or a resolution must invalidate its domain cache tag in
 * the owning controller; the next analytics read then repopulates from the
 * durable database state.  Do not use analytics reads as a confirmation
 * signal: use the transaction/escrow confirmation endpoint first, then refetch
 * analytics after the mutation response.
 */

// Apply admin authentication to all routes
router.use(adminAuth);

/**
 * @route GET /api/v1/admin/analytics/volume
 * @desc Volume area chart data (funded, completed, disputed)
 */
router.get('/volume', analyticsController.getVolume);

/**
 * @route GET /api/v1/admin/analytics/dispute-rate
 * @desc Dispute rate over time
 */
router.get('/dispute-rate', analyticsController.getDisputeRate);

/**
 * @route GET /api/v1/admin/analytics/resolution-time
 * @desc Resolution time percentiles and histogram
 */
router.get('/resolution-time', analyticsController.getResolutionTime);

/**
 * @route GET /api/v1/admin/analytics/cohort
 * @desc Cohort retention percentage over 8 weeks
 */
router.get('/cohort', analyticsController.getCohortRetention);

export default router;
