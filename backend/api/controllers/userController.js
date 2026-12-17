import bcrypt from 'bcryptjs';
import prisma from '../../lib/prisma.js';
import cache from '../../lib/cache.js';
import { logControllerError } from '../../config/logger.js';
import { buildPaginatedResponse, parsePagination } from '../../lib/pagination.js';
import { getUserActivity } from '../../services/userActivityService.js';
import { isValidTimezone, toLocalISOString } from '../../lib/timezone.js';
import { processAndStoreAvatar } from '../../services/avatarService.js';
import { isValidStellarAddress } from '../../lib/stellar.js';
import metrics from '../../lib/metrics.js';

const STELLAR_ADDRESS_RE = /^G[A-Z2-7]{55}$/;

const LEDGER_SETTLEMENT_OUTCOMES = {
  SUBMISSION: 'submission',
  CONFIRMATION: 'confirmation',
  REJECTION: 'rejection',
  RETRY: 'retry',
  DEPENDENCY_FAILURE: 'dependency_failure',
  INVALID_INPUT: 'invalid_input',
};

function recordLedgerSettlementOutcome(outcome, details = {}) {
  const tags = {
    outcome,
    ...(details.operation ? { operation: details.operation } : {}),
    ...(details.reason ? { reason: details.reason } : {}),
  };

  try {
    if (typeof metrics?.increment === 'function') {
      metrics.increment('escrow_ledger_settlement_total', tags);
    } else if (typeof metrics?.counter === 'function') {
      metrics.counter('escrow_ledger_settlement_total', 1, tags);
    }
  } catch (metricErr) {
    logControllerError('users.ledgerSettlement.metrics', metricErr, details.req);
  }

  const logPayload = {
    event: 'escrow_ledger_settlement',
    outcome,
    ...(details.operation ? { operation: details.operation } : {}),
    ...(details.reason ? { reason: details.reason } : {}),
    ...(details.address ? { address: details.address } : {}),
  };

  if (outcome === LEDGER_SETTLEMENT_OUTCOMES.DEPENDENCY_FAILURE || outcome === LEDGER_SETTLEMENT_OUTCOMES.REJECTION) {
    logControllerError('users.ledgerSettlement', details.error ?? new Error(`ledger settlement ${outcome}`), details.req, logPayload);
  } else if (typeof console !== 'undefined' && typeof console.info === 'function') {
    console.info(JSON.stringify(logPayload));
  }
}

function validateAddress(address, res, req) {
  const valid = typeof address === 'string' && STELLAR_ADDRESS_RE.test(address) && isValidStellarAddress(address);
  if (!valid) {
    recordLedgerSettlementOutcome(LEDGER_SETTLEMENT_OUTCOMES.INVALID_INPUT, {
      operation: 'validate_address',
      reason: 'invalid_stellar_address',
      address: typeof address === 'string' ? address : undefined,
      req,
    });
    res.status(400).json({ error: 'Invalid Stellar address' });
    return false;
  }
  return true;
}

function validateLedgerPayload(payload, res, req, operation) {
  if (!payload || typeof payload !== 'object') {
    recordLedgerSettlementOutcome(LEDGER_SETTLEMENT_OUTCOMES.INVALID_INPUT, {
      operation,
      reason: 'invalid_payload',
      req,
    });
    res.status(400).json({ error: 'Invalid request payload' });
    return false;
  }
  return true;
}

const ESCROW_SUMMARY_SELECT = {
  id: true,
  status: true,
  totalAmount: true,
  remainingBalance: true,
  deadline: true,
  createdAt: true,
};

const getUserProfile = async (req, res) => {
  try {
    const { address } = req.params;
    if (!validateAddress(address, res, req)) return;

    const cacheKey = `users:profile:${address}`;
    const cached = await cache.get(cacheKey);
    if (cached) return res.json(cached);

    const [reputation, clientEscrows, freelancerEscrows, userProfile] = await Promise.all([
      prisma.reputationRecord.findUnique({ where: { address } }),
      prisma.escrow.findMany({
        where: { clientAddress: address },
        select: { ...ESCROW_SUMMARY_SELECT, clientAddress: true, freelancerAddress: true },
        orderBy: { createdAt: 'desc' },
        take: 5,
      }),
      prisma.escrow.findMany({
        where: { freelancerAddress: address },
        select: { ...ESCROW_SUMMARY_SELECT, clientAddress: true, freelancerAddress: true },
        orderBy: { createdAt: 'desc' },
        take: 5,
      }),
      prisma.userProfile.findUnique({ where: { address } }),
    ]);

    const recentEscrows = [...clientEscrows, ...freelancerEscrows]
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, 5);

    const tz = userProfile?.timezone || null;
    const localise = (date) => (tz && date ? toLocalISOString(date, tz) : date);

    const profile = {
      address,
      ...userProfile,
      reputation: reputation ?? {
        address,
        totalScore: 0,
        completedEscrows: 0,
        disputedEscrows: 0,
        disputesWon: 0,
        totalVolume: '0',
      },
      recentEscrows: recentEscrows.map((e) => ({
        ...e,
        createdAt: localise(e.createdAt),
        deadline: localise(e.deadline),
      })),
      ...(tz && {
        createdAt: localise(userProfile?.createdAt),
        updatedAt: localise(userProfile?.updatedAt),
      }),
    };

    await cache.set(cacheKey, profile, 60);
    res.json(profile);
  } catch (err) {
    recordLedgerSettlementOutcome(LEDGER_SETTLEMENT_OUTCOMES.DEPENDENCY_FAILURE, {
      operation: 'get_user_profile',
      reason: 'dependency_failure',
      address: req.params?.address,
      error: err,
      req,
    });
    logControllerError('users.getUserProfile', err, req);
    res.status(500).json({ error: err.message });
  }
};

const getUserEscrows = async (req, res) => {
  try {
    const { address } = req.params;
    if (!validateAddress(address, res, req)) return;

    const { role = 'all', status } = req.query;
    const { page, limit, skip } = parsePagination(req.query);

    const cacheKey = `users:escrows:${address}:${role}:${status}:${page}:${limit}`;
    const cached = await cache.get(cacheKey);
    if (cached) return res.json(cached);

    if (role === 'client' || role === 'freelancer') {
      const where = role === 'client' ? { clientAddress: address } : { freelancerAddress: address };
      if (status) where.status = status;

      const [data, total] = await prisma.$transaction([
        prisma.escrow.findMany({
          where,
          select: ESCROW_SUMMARY_SELECT,
          skip,
          take: limit,
          orderBy: { createdAt: 'desc' },
        }),
        prisma.escrow.count({ where }),
      ]);

      const result = buildPaginatedResponse(data, { total, page, limit });
      await cache.set(cacheKey, result, 15);
      return res.json(result);
    }

    const clientWhere = { clientAddress: address };
    const freelancerWhere = { freelancerAddress: address };
    if (status) {
      clientWhere.status = status;
      freelancerWhere.status = status;
    }

    const where = { OR: [clientWhere, freelancerWhere] };

    const [data, total] = await prisma.$transaction([
      prisma.escrow.findMany({
        where,
        select: ESCROW_SUMMARY_SELECT,
        orderBy: { createdAt: 'desc' },
        skip,
        take: limit,
      }),
      prisma.escrow.count({ where }),
    ]);

    const result = buildPaginatedResponse(data, { total, page, limit });
    await cache.set(cacheKey, result, 15);
    res.json(result);
  } catch (err) {
    recordLedgerSettlementOutcome(LEDGER_SETTLEMENT_OUTCOMES.DEPENDENCY_FAILURE, {
      operation: 'get_user_escrows',
      reason: 'dependency_failure',
      address: req.params?.address,
      error: err,
      req,
    });
    logControllerError('users.getUserEscrows', err, req);
    res.status(500).json({ error: err.message });
  }
};

const getUserStats = async (req, res) => {
  try {
    const { address } = req.params;
    if (!validateAddress(address, res, req)) return;

    const cacheKey = `users:stats:${address}`;
    const cached = await cache.get(cacheKey);
    if (cached) return res.json(cached);

    const [reputation, clientCounts, freelancerCounts] = await Promise.all([
      prisma.reputationRecord.findUnique({
        where: { address },
        select: {
          totalScore: true,
          completedEscrows: true,
          disputedEscrows: true,
          totalVolume: true,
        },
      }),
      prisma.escrow.groupBy({
        by: ['status'],
        where: { clientAddress: address },
        _count: { id: true },
      }),
      prisma.escrow.groupBy({
        by: ['status'],
        where: { freelancerAddress: address },
        _count: { id: true },
      }),
    ]);

    const countsByStatus = {};
    for (const record of [...clientCounts, ...freelancerCounts]) {
      countsByStatus[record.status] = (countsByStatus[record.status] ?? 0) + record._count.id;
    }

    const totalEscrows = Object.values(countsByStatus).reduce((sum, c) => sum + c, 0);
    const completed = countsByStatus.Completed ?? 0;

    const stats = {
      address,
      totalEscrows,
      completionRate: totalEscrows > 0 ? (completed / totalEscrows).toFixed(4) : '0',
      escrowsByStatus: countsByStatus,
      reputation: reputation ?? null,
    };

    await cache.set(cacheKey, stats, 120);
    res.json(stats);
  } catch (err) {
    recordLedgerSettlementOutcome(LEDGER_SETTLEMENT_OUTCOMES.DEPENDENCY_FAILURE, {
      operation: 'get_user_stats',
      reason: 'dependency_failure',
      address: req.params?.address,
      error: err,
      req,
    });
    logControllerError('users.getUserStats', err, req);
    res.status(500).json({ error: err.message });
  }
};

/**
 * GET /api/users/me/login-history
 * Last 50 login attempts for the current authenticated user, newest first.
 */
const getMyLoginHistory = async (req, res) => {
  try {
    const history = await prisma.loginHistory.findMany({
      where: { address: req.user.address },
      orderBy: { createdAt: 'desc' },
      take: 50,
      select: {
        id: true,
        success: true,
        failureReason: true,
        createdAt: true,
      },
    });

    res.json({ data: history });
  } catch (err) {
    logControllerError('user.getMyLoginHistory', err, req);
    res.status(500).json({ error: err.message });
  }
};

const updateUserProfile = async (req, res) => {
  try {
    const { address } = req.params;
    if (!validateAddress(address, res, req)) return;

    if (req.user?.address !== address) {
      return res.status(403).json({ error: 'Forbidden' });
    }

    if (!validateLedgerPayload(req.body, res, req, 'update_user_profile')) return;

    const { displayName, bio, preferences, timezone } = req.body;

    if (timezone !== undefined && !isValidTimezone(timezone)) {
      return res.status(400).json({ error: `Invalid IANA timezone: "${timezone}"` });
    }

    const updatedProfile = await prisma.userProfile.upsert({
      where: { address },
      update: {
        ...(displayName !== undefined && { displayName }),
        ...(bio !== undefined && { bio }),
        ...(preferences !== undefined && { preferences }),
        ...(timezone !== undefined && { timezone }),
      },
      create: {
        address,
        displayName,
        bio,
        preferences: preferences || {},
        timezone: timezone || null,
      },
    });

    cache.del(`users:profile:${address}`);
    res.json(updatedProfile);
  } catch (err) {
    recordLedgerSettlementOutcome(LEDGER_SETTLEMENT_OUTCOMES.DEPENDENCY_FAILURE, {
      operation: 'update_user_profile',
      reason: 'dependency_failure',
      address: req.params?.address,
      error: err,
      req,
    });
    logControllerError('users.updateUserProfile', err, req);
    res.status(500).json({ error: err.message });
  }
};

const uploadAvatar = async (req, res) => {
  try {
    const { address } = req.params;
    if (!validateAddress(address, res, req)) return;

    if (!req.file) {
      return res.status(400).json({ error: 'No file uploaded' });
    }

    if (!req.file.mimetype?.startsWith('image/')) {
      return res.status(415).json({ error: 'Only image files are accepted for avatars' });
    }

    const avatarUrl = await processAndStoreAvatar(req.file.buffer, address);

    const updatedProfile = await prisma.userProfile.upsert({
      where: { address },
      update: { avatarUrl },
      create: { address, avatarUrl },
    });

    cache.del(`users:profile:${address}`);
    res.json(updatedProfile);
  } catch (err) {
    recordLedgerSettlementOutcome(LEDGER_SETTLEMENT_OUTCOMES.DEPENDENCY_FAILURE, {
      operation: 'upload_avatar',
      reason: 'dependency_failure',
      address: req.params?.address,
      error: err,
      req,
    });
    logControllerError('users.uploadAvatar', err, req);
    res.status(500).json({ error: err.message });
  }
};

const getUserActivityLog = async (req, res) => {
  try {
    const { address } = req.params;
    if (!validateAddress(address, res, req)) return;

    const { page = 1, limit = 20, category } = req.query;
    const tenantId = req.tenant?.id ?? '_global';

    const result = await getUserActivity({
      address,
      page: parseInt(page, 10),
      limit: Math.min(parseInt(limit, 10), 100),
      category: category || undefined,
      tenantId,
    });

    res.json(result);
  } catch (err) {
    recordLedgerSettlementOutcome(LEDGER_SETTLEMENT_OUTCOMES.DEPENDENCY_FAILURE, {
      operation: 'get_user_activity_log',
      reason: 'dependency_failure',
      address: req.params?.address,
      error: err,
      req,
    });
    logControllerError('user.getUserActivityLog', err, req);
    res.status(500).json({ error: err.message });
  }
};

const changePassword = async (req, res) => {
  try {
    const { address } = req.params;
    if (!validateAddress(address, res, req)) return;

    if (req.user?.address !== address) {
      return res.status(403).json({ error: 'Forbidden' });
    }

    if (!validateLedgerPayload(req.body, res, req, 'change_password')) return;

    const { currentPassword, password } = req.body;

    const user = await prisma.user.findFirst({
      where: { walletAddress: address },
      select: { id: true, password: true },
    });

    if (!user) return res.status(404).json({ error: 'User not found' });

    if (user.password) {
      if (!currentPassword) {
        return res.status(400).json({ error: 'Current password is required' });
      }
      const match = await bcrypt.compare(currentPassword, user.password);
      if (!match) return res.status(401).json({ error: 'Current password is incorrect' });
    }

    const hashed = await bcrypt.hash(password, 12);
    await prisma.user.update({ where: { id: user.id }, data: { password: hashed } });

    res.json({ message: 'Password updated successfully' });
  } catch (err) {
    recordLedgerSettlementOutcome(LEDGER_SETTLEMENT_OUTCOMES.DEPENDENCY_FAILURE, {
      operation: 'change_password',
      reason: 'dependency_failure',
      address: req.params?.address,
      error: err,
      req,
    });
    logControllerError('user.changePassword', err, req);
    res.status(500).json({ error: err.message });
  }
};

export default {
  getUserProfile,
  getUserEscrows,
  getUserStats,
  updateUserProfile,
  uploadAvatar,
  getUserActivityLog,
  changePassword,
  getMyLoginHistory,
};

export const __testables = {
  validateAddress,
  validateLedgerPayload,
  recordLedgerSettlementOutcome,
  LEDGER_SETTLEMENT_OUTCOMES,
};
