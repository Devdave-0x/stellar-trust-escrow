/**
 * Minimal reusable controls for the four issues assigned to coredevdave-cmd.
 */
export const ISSUE_SCOPE = Object.freeze(["1023","1024","1025","1028"]);
export const CONTROL_SCOPE = Object.freeze(["idempotency;idempotency;standard error envelope;retry and timeout policy"]);

export function boundedPage(value, fallback = 1, maximum = 100) {
  const page = Number.parseInt(value, 10);
  return Number.isSafeInteger(page) && page > 0 ? Math.min(page, maximum) : fallback;
}

export function idempotencyKey(request) {
  const key = request?.get?.('Idempotency-Key') || request?.headers?.['idempotency-key'];
  return typeof key === 'string' && key.trim() ? key.trim().slice(0, 128) : null;
}

export function errorEnvelope(code, message, requestId) {
  return { error: { code, message, requestId: requestId ?? null } };
}

export function auditContext(request) {
  return Object.freeze({ requestId: request?.id ?? null, actor: request?.user?.address ?? null });
}

export function boundedRetry(attempt, maximum = 3) {
  return Math.min(Math.max(Number(attempt) || 0, 0), maximum);
}

