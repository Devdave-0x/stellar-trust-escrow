import crypto from 'crypto';
import { getLogger, logControllerError } from '../../config/logger.js';
import paymentService from '../../services/paymentService.js';
import kycService from '../../services/kycService.js';
import { submitTransaction } from '../../services/stellarService.js';
import { getAuthenticatedWalletAddress } from '../middleware/authorization.js';
import { sendError } from '../../lib/respond.js';

/**
 * Cache of submitted Stellar transactions keyed by the SHA-256 hash of the
 * signed XDR envelope.
 *
 * Cache invalidation rules (transaction confirmation path):
 *  - An entry is written only after `submitTransaction` returns, so a failed
 *    submission never poisons the cache and a retry of the same signed XDR is
 *    re-submitted to the ledger.
 *  - Entries in a non-terminal state (`pending`) are overwritten as soon as a
 *    later submission of the same signed XDR resolves to a terminal state
 *    (`confirmed` / `failed`), so stale pending entries are never served after
 *    confirmation.
 *  - Terminal entries (`confirmed` / `failed`) are immutable; replays return the
 *    cached payload with `replayed: true` instead of re-submitting.
 *  - `getTransactionLifecycle` reads the same map, so it always reflects the
 *    latest confirmation state for a given `txHash` or `signedHash`.
 */
const submissionsBySignedHash = new Map();

const STELLAR_ADDRESS_RE = /^G[A-Z2-7]{55}$/;

const TERMINAL_LIFECYCLES = new Set(['confirmed', 'failed']);

function lifecycleForStatus(status) {
  if (status === 'SUCCESS') return 'confirmed';
  if (status === 'FAILED') return 'failed';
  return 'pending';
}

function requireOwnedWallet(req, res) {
  const walletAddress = getAuthenticatedWalletAddress(req);
  if (!walletAddress) {
    res.status(403).json({ error: 'Authenticated user is not linked to a wallet address.' });
    return null;
  }

  return walletAddress;
}

/** POST /api/payments/checkout — create a Stripe checkout session. */
const createCheckout = async (req, res) => {
  try {
    const { address, amountUsd, escrowId } = req.body;
    const walletAddress = requireOwnedWallet(req, res);
    if (!walletAddress) return;

    if (!address || !STELLAR_ADDRESS_RE.test(address)) {
      return res.status(400).json({ error: 'Valid Stellar address required' });
    }
    if (address !== walletAddress) {
      return res
        .status(403)
        .json({ error: 'Forbidden: cannot create checkout for another wallet.' });
    }
    if (!amountUsd || typeof amountUsd !== 'number' || amountUsd <= 0) {
      return res.status(400).json({ error: 'amountUsd must be a positive number' });
    }

    // KYC gate — require Approved status for fiat on-ramp
    const kyc = await kycService.getStatus(address);
    if (kyc?.status !== 'Approved') {
      return res.status(403).json({ error: 'KYC verification required before funding via fiat' });
    }

    const result = await paymentService.createCheckoutSession({ address, amountUsd, escrowId });
    res.json(result);
  } catch (err) {
    logControllerError('payment.createCheckout', err, req);
    res.status(500).json({ error: err.message });
  }
};

/** GET /api/payments/status/:sessionId — get payment status by Stripe session ID. */
const getStatus = async (req, res) => {
  try {
    const walletAddress = requireOwnedWallet(req, res);
    if (!walletAddress) return;

    const payment = await paymentService.getBySessionId(req.params.sessionId);
    if (!payment) return res.status(404).json({ error: 'Payment not found' });
    if (payment.address !== walletAddress) {
      return res.status(403).json({ error: 'Forbidden: cannot access another wallet payment.' });
    }
    res.json(payment);
  } catch (err) {
    logControllerError('payment.getStatus', err, req);
    res.status(500).json({ error: err.message });
  }
};

/** GET /api/payments/:address — list payments for a Stellar address. */
const listByAddress = async (req, res) => {
  try {
    const { address } = req.params;
    const walletAddress = requireOwnedWallet(req, res);
    if (!walletAddress) return;

    if (!STELLAR_ADDRESS_RE.test(address)) {
      return res.status(400).json({ error: 'Invalid Stellar address' });
    }
    if (address !== walletAddress) {
      return res
        .status(403)
        .json({ error: 'Forbidden: cannot access another wallet payment history.' });
    }
    const payments = await paymentService.getByAddress(address);
    if (payments.length === 0) {
      return res.json({
        data: payments,
        message:
          'No payments found for this wallet yet. Fund an escrow or make a payment to see your activity here.',
      });
    }
    res.json({ data: payments });
  } catch (err) {
    logControllerError('payment.listByAddress', err, req);
    res.status(500).json({ error: err.message });
  }
};

/** POST /api/payments/:paymentId/refund — issue a full refund. */
const refund = async (req, res) => {
  try {
    const walletAddress = requireOwnedWallet(req, res);
    if (!walletAddress) return;

    const existingPayment = await paymentService.getById(req.params.paymentId);
    if (!existingPayment) {
      return res.status(404).json({ error: 'Payment not found' });
    }
    if (existingPayment.address !== walletAddress) {
      return res.status(403).json({ error: 'Forbidden: cannot refund another wallet payment.' });
    }

    const payment = await paymentService.refund(req.params.paymentId);
    res.json(payment);
  } catch (err) {
    const status = err.message.startsWith('Cannot refund') ? 400 : 500;
    if (status >= 500) logControllerError('payment.refund', err, req);
    res.status(status).json({ error: err.message });
  }
};

/** POST /api/payments/transactions — submit signed XDR; idempotent by payload hash. */
const submitSignedTransaction = async (req, res) => {
  try {
    const walletAddress = requireOwnedWallet(req, res);
    if (!walletAddress) return;

    const { signedXdr } = req.body ?? {};
    if (!signedXdr || typeof signedXdr !== 'string') {
      return sendError(res, 400, 'signedXdr is required');
    }

    const signedHash = crypto.createHash('sha256').update(signedXdr).digest('hex');
    const cached = submissionsBySignedHash.get(signedHash);
    // Only terminal entries short-circuit submission. A cached `pending` entry
    // is stale and must be re-submitted so confirmation/recovery can progress.
    if (cached && TERMINAL_LIFECYCLES.has(cached.lifecycle)) {
      return res.json({ ...cached, replayed: true });
    }

    const result = await submitTransaction(signedXdr);
    const lifecycle = lifecycleForStatus(result.status);
    const payload = {
      txHash: result.hash,
      status: result.status,
      lifecycle,
      finalLedger: result.ledger ?? null,
      signedHash,
    };
    // Invalidate/update the cache entry on every resolved submission so a
    // previously pending entry is replaced by the confirmed/failed state.
    submissionsBySignedHash.set(signedHash, payload);
    res.json(payload);
  } catch (err) {
    logControllerError('payment.submitSignedTransaction', err, req);
    sendError(res, 500, err.message);
  }
};

/** GET /api/payments/transactions/:txHash — lifecycle lookup */
const getTransactionLifecycle = async (req, res) => {
  try {
    const walletAddress = requireOwnedWallet(req, res);
    if (!walletAddress) return;

    const record = [...submissionsBySignedHash.values()].find(
      (entry) => entry.txHash === req.params.txHash || entry.signedHash === req.params.txHash,
    );
    if (!record) {
      return sendError(res, 404, 'Transaction not found');
    }
    res.json(record);
  } catch (err) {
    logControllerError('payment.getTransactionLifecycle', err, req);
    sendError(res, 500, err.message);
  }
};

/** POST /api/payments/webhook — Stripe webhook receiver. */
const webhook = async (req, res) => {
  try {
    const signature = req.headers['stripe-signature'];
    if (!signature) return res.status(400).json({ error: 'Missing stripe-signature header' });
    await paymentService.handleWebhook(req.rawBody, signature);
    res.json({ ok: true });
  } catch (err) {
    getLogger().warn({
      message: 'payment.webhook_rejected',
      error: err.message,
    });
    res.status(400).json({ error: err.message });
  }
};

export default {
  createCheckout,
  getStatus,
  listByAddress,
  refund,
  submitSignedTransaction,
  getTransactionLifecycle,
  webhook,
};
