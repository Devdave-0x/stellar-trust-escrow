import prisma from '../../lib/prisma.js';
import { stellarService } from '../../services/stellarService.js';
import { createModuleLogger } from '../../config/logger.js';
import { appendAuditEntry } from '../../services/auditService.js';
import { escrowStateMachine } from '../../services/escrowStateMachine.js';
import { isValidStellarAddress } from '../../lib/stellar.js';

const log = createModuleLogger('ownershipController');

const OWNERSHIP_CONTRACT_ID = process.env.OWNERSHIP_CONTRACT_ID || '';

const OWNERSHIP_TRANSITIONS = {
  offer_transfer: 'ownership_offered',
  accept_transfer: 'ownership_accepted',
  cancel_transfer: 'ownership_cancelled',
};

async function recordAudit({ escrowId, action, caller, outcome, reason, extra = {} }) {
  try {
    await appendAuditEntry({
      escrowId,
      action,
      actor: caller || null,
      outcome,
      reason: reason || null,
      metadata: extra,
      timestamp: new Date().toISOString(),
    });
  } catch (auditErr) {
    // Audit failures must be observable but must not silently swallow the primary outcome.
    log.error({
      type: 'ownership_audit_error',
      escrowId,
      action,
      outcome,
      err: auditErr.message,
    });
  }
}

function parseEscrowId(escrowId) {
  try {
    return BigInt(escrowId);
  } catch {
    return null;
  }
}

async function authorizeTransition({ escrowId, caller, action }) {
  if (!caller || !isValidStellarAddress(caller)) {
    return { ok: false, status: 400, error: 'Valid caller address is required' };
  }

  const ownership = await prisma.escrowOwnership.findUnique({ where: { escrowId } });
  if (!ownership) {
    return { ok: false, status: 404, error: 'Escrow ownership not found' };
  }

  const currentOwner = ownership.currentOwner;
  const isCurrentOwner = currentOwner && currentOwner === caller;

  if (action === 'offer_transfer' || action === 'cancel_transfer') {
    if (!isCurrentOwner) {
      return { ok: false, status: 403, error: 'Caller is not authorized for this escrow' };
    }
  } else if (action === 'accept_transfer') {
    const pending = await prisma.ownershipTransferLog.findFirst({
      where: { escrowId, status: 'pending' },
      orderBy: { createdAt: 'desc' },
    });
    if (!pending) {
      return { ok: false, status: 400, error: 'No pending transfer to accept' };
    }
    if (pending.toOwner !== caller) {
      return { ok: false, status: 403, error: 'Caller is not the pending transfer recipient' };
    }
  }

  return { ok: true, ownership };
}

function validateStateTransition(action, ownership) {
  const targetState = OWNERSHIP_TRANSITIONS[action];
  if (!targetState || !escrowStateMachine) return { ok: true };

  const currentState = ownership?.state || 'ownership_active';
  if (typeof escrowStateMachine.canTransition === 'function') {
    const allowed = escrowStateMachine.canTransition(currentState, targetState);
    if (!allowed) {
      return { ok: false, error: `Invalid ownership state transition: ${currentState} -> ${targetState}` };
    }
  }
  return { ok: true, targetState };
}

async function buildAndLogTransition({ res, escrowId, caller, action, args, errorMessage }) {
  const targetState = OWNERSHIP_TRANSITIONS[action];
  try {
    log.info({ type: 'ownership_transition_submit', escrowId, action, caller, targetState });
    const xdr = await stellarService.buildContractCall({
      contractId: OWNERSHIP_CONTRACT_ID,
      method: action,
      args,
    });
    log.info({ type: 'ownership_transition_built', escrowId, action, caller, targetState });
    await recordAudit({ escrowId, action, caller, outcome: 'submitted', extra: { targetState } });
    res.json({ xdr });
  } catch (err) {
    const isRejection = err?.status === 400 || err?.code === 'TX_REJECTED' || /reject/i.test(err?.message || '');
    log.error({
      type: isRejection ? 'ownership_transition_rejected' : 'ownership_transition_error',
      escrowId,
      action,
      caller,
      retryable: !isRejection,
      err: err.message,
    });
    await recordAudit({
      escrowId,
      action,
      caller,
      outcome: isRejection ? 'rejected' : 'failed',
      reason: err.message,
      extra: { retryable: !isRejection },
    });
    res.status(500).json({ error: errorMessage });
  }
}

export async function getOwnership(req, res) {
  const { id: escrowId } = req.params;
  try {
    const ownership = await prisma.escrowOwnership.findUnique({
      where: { escrowId },
    });
    const transferLog = await prisma.ownershipTransferLog.findMany({
      where: { escrowId },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
    res.json({ currentOwner: ownership?.currentOwner ?? null, pendingTransfer: null, transferLog });
  } catch (err) {
    log.error({ type: 'ownership_get_error', escrowId, err: err.message });
    res.status(500).json({ error: 'Failed to fetch ownership' });
  }
}

export async function offerTransfer(req, res) {
  const { id: escrowId } = req.params;
  const { newOwner } = req.body || {};
  const caller = req.user?.address;
  const action = 'offer_transfer';

  if (!newOwner) return res.status(400).json({ error: 'newOwner is required' });
  if (!isValidStellarAddress(newOwner)) {
    await recordAudit({ escrowId, action, caller, outcome: 'rejected', reason: 'invalid_new_owner' });
    return res.status(400).json({ error: 'newOwner must be a valid Stellar address' });
  }
  if (!OWNERSHIP_CONTRACT_ID) return res.status(503).json({ error: 'Ownership contract not configured' });

  const escrowIdBigInt = parseEscrowId(escrowId);
  if (escrowIdBigInt === null) {
    await recordAudit({ escrowId, action, caller, outcome: 'rejected', reason: 'invalid_escrow_id' });
    return res.status(400).json({ error: 'Invalid escrow id' });
  }

  try {
    const auth = await authorizeTransition({ escrowId, caller, action });
    if (!auth.ok) {
      await recordAudit({ escrowId, action, caller, outcome: 'rejected', reason: auth.error });
      return res.status(auth.status).json({ error: auth.error });
    }

    const stateCheck = validateStateTransition(action, auth.ownership);
    if (!stateCheck.ok) {
      await recordAudit({ escrowId, action, caller, outcome: 'rejected', reason: stateCheck.error });
      return res.status(400).json({ error: stateCheck.error });
    }

    await buildAndLogTransition({
      res,
      escrowId,
      caller,
      action,
      args: [caller, escrowIdBigInt, newOwner],
      errorMessage: 'Failed to build offer_transfer XDR',
    });
  } catch (err) {
    log.error({ type: 'offer_transfer_error', escrowId, err: err.message });
    await recordAudit({ escrowId, action, caller, outcome: 'failed', reason: err.message });
    res.status(500).json({ error: 'Failed to build offer_transfer XDR' });
  }
}

export async function acceptTransfer(req, res) {
  const { id: escrowId } = req.params;
  const caller = req.user?.address;
  const action = 'accept_transfer';

  if (!OWNERSHIP_CONTRACT_ID) return res.status(503).json({ error: 'Ownership contract not configured' });

  const escrowIdBigInt = parseEscrowId(escrowId);
  if (escrowIdBigInt === null) {
    await recordAudit({ escrowId, action, caller, outcome: 'rejected', reason: 'invalid_escrow_id' });
    return res.status(400).json({ error: 'Invalid escrow id' });
  }

  try {
    const auth = await authorizeTransition({ escrowId, caller, action });
    if (!auth.ok) {
      await recordAudit({ escrowId, action, caller, outcome: 'rejected', reason: auth.error });
      return res.status(auth.status).json({ error: auth.error });
    }

    const stateCheck = validateStateTransition(action, auth.ownership);
    if (!stateCheck.ok) {
      await recordAudit({ escrowId, action, caller, outcome: 'rejected', reason: stateCheck.error });
      return res.status(400).json({ error: stateCheck.error });
    }

    await buildAndLogTransition({
      res,
      escrowId,
      caller,
      action,
      args: [caller, escrowIdBigInt],
      errorMessage: 'Failed to build accept_transfer XDR',
    });
  } catch (err) {
    log.error({ type: 'accept_transfer_error', escrowId, err: err.message });
    await recordAudit({ escrowId, action, caller, outcome: 'failed', reason: err.message });
    res.status(500).json({ error: 'Failed to build accept_transfer XDR' });
  }
}

export async function cancelTransfer(req, res) {
  const { id: escrowId } = req.params;
  const caller = req.user?.address;
  const action = 'cancel_transfer';

  if (!OWNERSHIP_CONTRACT_ID) return res.status(503).json({ error: 'Ownership contract not configured' });

  const escrowIdBigInt = parseEscrowId(escrowId);
  if (escrowIdBigInt === null) {
    await recordAudit({ escrowId, action, caller, outcome: 'rejected', reason: 'invalid_escrow_id' });
    return res.status(400).json({ error: 'Invalid escrow id' });
  }

  try {
    const auth = await authorizeTransition({ escrowId, caller, action });
    if (!auth.ok) {
      await recordAudit({ escrowId, action, caller, outcome: 'rejected', reason: auth.error });
      return res.status(auth.status).json({ error: auth.error });
    }

    const stateCheck = validateStateTransition(action, auth.ownership);
    if (!stateCheck.ok) {
      await recordAudit({ escrowId, action, caller, outcome: 'rejected', reason: stateCheck.error });
      return res.status(400).json({ error: stateCheck.error });
    }

    await buildAndLogTransition({
      res,
      escrowId,
      caller,
      action,
      args: [caller, escrowIdBigInt],
      errorMessage: 'Failed to build cancel_transfer XDR',
    });
  } catch (err) {
    log.error({ type: 'cancel_transfer_error', escrowId, err: err.message });
    await recordAudit({ escrowId, action, caller, outcome: 'failed', reason: err.message });
    res.status(500).json({ error: 'Failed to build cancel_transfer XDR' });
  }
}
