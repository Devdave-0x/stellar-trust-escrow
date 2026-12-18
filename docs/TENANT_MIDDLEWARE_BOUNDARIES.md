# Tenant middleware boundaries

Issues #1109, #1111, #1112, and #1113 define the operational boundary between
tenant resolution, rate limiting, and an escrow transaction's authoritative
ledger result.

## Resolution and signer scope

The legacy numeric `x-tenant-id` resolver performs at most two lookup attempts,
with a 750 ms limit per attempt.  It retries only transient Prisma connection or
pool-timeout failures.  It remains optional/fail-open for compatibility, so a
route that requires tenant context must enforce that itself.  A header tenant
that conflicts with an authenticated tenant claim is rejected with
`TENANT_CONTEXT_CONFLICT`; client-supplied headers never widen signer scope.

## Idempotency and pagination

The primary tenant middleware records a resolved active tenant on the request.
If it is mounted a second time for the same request context, it reuses that
resolution rather than issuing a second query.  Tenant-scoped list handlers can
use `req.tenantPagination`, which is validated as `page: 1..10000` and
`limit: 1..100`; invalid values receive `TENANT_PAGINATION_INVALID` before a
database query.

## Cache and confirmation

Sliding-rate-limit Redis keys are not escrow-state cache.  Confirmed escrow
mutations invalidate their own domain tags in controllers, never rate-limit
ZSETs.  A Redis limiter fault is logged and fails open by design, so temporary
infrastructure loss does not block a valid signer or misrepresent a ledger
outcome.
