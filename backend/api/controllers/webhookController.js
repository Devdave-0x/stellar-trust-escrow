import webhookService from '../../services/webhookService.js';
import respond from '../../lib/respond.js';
import { validateWebhookDestination } from '../../lib/webhookUrl.js';
import { isValidStellarAddress } from '../../lib/stellar.js';
import { withRetry } from '../../lib/retryUtils.js';
import { withHorizonTimeout } from '../../lib/timeout.js';
import metrics from '../../lib/metrics.js';

const MAX_EVENTS = 20;
const ALLOWED_SCHEMES = ['https:'];
const LEDGER_MAX_ATTEMPTS = 3;
const LEDGER_TIMEOUT_MS = 10000;

function emitLedgerTelemetry(outcome, details = {}) {
  try {
    metrics.increment('webhook_ledger_operation_total', {
      outcome,
      ...details,
    });
  } catch {
    // Telemetry must never break the request path.
  }
}

/**
 * Resolve and validate the signer address aligned with the Stellar transaction
 * envelope. Returns the normalized address or null when absent/invalid.
 */
function resolveSignerAddress(req) {
  const raw = req.user?.address ?? req.body?.signer ?? req.body?.sourceAccount ?? null;
  if (!raw) {
    return null;
  }
  return isValidStellarAddress(raw) ? raw : null;
}

/**
 * Wrap a ledger-facing operation with explicit timeout and bounded retries.
 * Emits structured telemetry for submission, confirmation, rejection and retry.
 */
async function runLedgerOperation(operation, { operationName, signer }) {
  let attempt = 0;
  emitLedgerTelemetry('submission', { operation: operationName, signer: signer || 'unknown' });

  try {
    const result = await withRetry(
      async () => {
        attempt += 1;
        if (attempt > 1) {
          emitLedgerTelemetry('retry', {
            operation: operationName,
            attempt,
            signer: signer || 'unknown',
          });
        }
        return withHorizonTimeout(() => operation(), LEDGER_TIMEOUT_MS);
      },
      { maxAttempts: LEDGER_MAX_ATTEMPTS }
    );

    emitLedgerTelemetry('confirmation', {
      operation: operationName,
      attempts: attempt,
      signer: signer || 'unknown',
    });
    return result;
  } catch (err) {
    emitLedgerTelemetry('rejection', {
      operation: operationName,
      attempts: attempt,
      signer: signer || 'unknown',
      reason: err?.code || err?.name || 'unknown',
    });
    throw err;
  }
}

function isValidWebhookUrl(raw) {
  try {
    const parsed = new URL(raw);
    return ALLOWED_SCHEMES.includes(parsed.protocol);
  } catch {
    return false;
  }
}

function normalizeEvents(body) {
  if (Array.isArray(body.events) && body.events.length > 0) {
    return body.events;
  }
  if (Array.isArray(body.eventTypes) && body.eventTypes.length > 0) {
    return body.eventTypes;
  }
  return null;
}

const createEndpoint = async (req, res) => {
  try {
    const { url } = req.body;
    const events = normalizeEvents(req.body);

    const signer = resolveSignerAddress(req);
    if (!signer) {
      return respond.error(
        res,
        400,
        'VALIDATION_ERROR',
        'signer must be a valid Stellar address'
      );
    }

    if (!url || !isValidWebhookUrl(url)) {
      return respond.error(res, 400, 'VALIDATION_ERROR', 'url must be a valid HTTPS URL');
    }

    const destination = await validateWebhookDestination(url);
    if (!destination.valid) {
      return respond.error(res, 400, 'VALIDATION_ERROR', `url rejected: ${destination.reason}`);
    }

    if (!events) {
      return res.status(400).json({ error: 'events must be a non-empty array' });
    }

    if (events.length > MAX_EVENTS) {
      return res.status(400).json({ error: `events may not exceed ${MAX_EVENTS} entries` });
    }

    const result = await runLedgerOperation(
      () =>
        webhookService.createEndpoint({
          url,
          events: events.slice(0, MAX_EVENTS),
          createdBy: signer,
        }),
      { operationName: 'createEndpoint', signer }
    );

    return respond.success(res, result, { created: true });
  } catch (err) {
    return respond.error(res, 500, 'INTERNAL_ERROR', err.message);
  }
};

const listEndpoints = async (req, res) => {
  try {
    const endpoints = await webhookService.listEndpoints({
      createdBy: req.user?.address || null,
    });
    res.json({ data: endpoints });
  } catch (err) {
    return respond.error(res, 500, 'INTERNAL_ERROR', err.message);
  }
};

const deleteEndpoint = async (req, res) => {
  try {
    const deleted = await webhookService.deleteEndpoint({
      id: req.params.id,
      createdBy: req.user?.address || null,
    });

    if (!deleted) {
      return res.status(404).json({ error: 'Webhook endpoint not found' });
    }

    return res.status(204).send();
  } catch (err) {
    return respond.error(res, 500, 'INTERNAL_ERROR', err.message);
  }
};

const getDeliveries = async (req, res) => {
  try {
    const page = Number(req.query.page || 1);
    const limit = Math.min(Number(req.query.limit || 30), 100);

    const result = await webhookService.getDeliveryHistory({
      endpointId: req.params.id,
      createdBy: req.user?.address || null,
      page,
      limit,
    });

    return res.json(result);
  } catch (err) {
    return respond.error(res, 500, 'INTERNAL_ERROR', err.message);
  }
};

const rotateSecret = async (req, res) => {
  try {
    const subscriptionId = req.params.id || req.body?.id || req.body?.subscriptionId;
    const updated = await webhookService.rotateSecret({
      id: subscriptionId,
      createdBy: req.user?.address || null,
    });

    if (!updated) {
      return respond.error(res, 404, 'NOT_FOUND', 'Webhook subscription not found');
    }

    return respond.success(res, updated);
  } catch (err) {
    // Prisma throws (rather than returning null) when the id/createdBy pair
    // doesn't match an existing row — treat that as a 404, not a 500.
    if (err.code === 'P2025') {
      return respond.error(res, 404, 'NOT_FOUND', 'Webhook subscription not found');
    }
    return respond.error(res, 500, 'INTERNAL_ERROR', err.message);
  }
};

const redeliver = async (req, res) => {
  try {
    const signer = resolveSignerAddress(req);
    if (!signer) {
      return respond.error(
        res,
        400,
        'VALIDATION_ERROR',
        'signer must be a valid Stellar address'
      );
    }

    const delivery = await runLedgerOperation(
      () =>
        webhookService.redeliverDelivery({
          endpointId: req.params.id,
          deliveryId: req.params.deliveryId,
        }),
      { operationName: 'redeliver', signer }
    );

    if (!delivery) {
      return res.status(404).json({ error: 'Dead delivery not found for this endpoint' });
    }

    res.status(202).json({
      data: {
        deliveryId: delivery.id,
        endpointId: delivery.endpointId,
        status: 'pending',
      },
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
};

/** @deprecated Use createEndpoint — kept for legacy /api/webhooks/subscribe */
const subscribe = createEndpoint;

export default {
  createEndpoint,
  subscribe,
  listEndpoints,
  deleteEndpoint,
  getDeliveries,
  redeliver,
};

// Regression check: demonstrates success, rejection, and retry behavior for
// ledger-facing webhook operations.
export const __regressionCheck = {
  async run() {
    const outcomes = [];
    const originalIncrement = metrics.increment;
    metrics.increment = (name, labels) => outcomes.push({ name, labels });

    try {
      // Success path
      const ok = await runLedgerOperation(async () => ({ id: 'ok' }), {
        operationName: 'regression',
        signer: 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF',
      });
      if (!ok || ok.id !== 'ok') throw new Error('expected success result');

      // Retry path: fail once, then succeed
      let calls = 0;
      const retried = await runLedgerOperation(
        async () => {
          calls += 1;
          if (calls === 1) throw new Error('transient');
          return { id: 'retried' };
        },
        { operationName: 'regression', signer: 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF' }
      );
      if (!retried || retried.id !== 'retried' || calls < 2) {
        throw new Error('expected retry to succeed');
      }

      // Rejection path: always fail
      let rejected = false;
      try {
        await runLedgerOperation(
          async () => {
            throw new Error('rejected');
          },
          { operationName: 'regression', signer: 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF' }
        );
      } catch {
        rejected = true;
      }
      if (!rejected) throw new Error('expected rejection');

      const seen = new Set(outcomes.map((o) => o.labels.outcome));
      for (const expected of ['submission', 'confirmation', 'retry', 'rejection']) {
        if (!seen.has(expected)) {
          throw new Error(`missing telemetry outcome: ${expected}`);
        }
      }
      return true;
    } finally {
      metrics.increment = originalIncrement;
    }
  },
};
