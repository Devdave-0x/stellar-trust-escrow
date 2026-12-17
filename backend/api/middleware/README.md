# Middleware recovery and response contract

## Idempotent retries and rate limits

`rateLimiter` treats a non-empty `Idempotency-Key` as one rate-limit member for
the active window. Retrying the same recovery or settlement request does not
consume additional quota, while a different key continues to count normally.
The key is scoped by the limiter key (normally client IP or user) and is never
logged. This is rate accounting only; routes that need response replay must
also mount `idempotencyMiddleware`.

## Password validation

`evaluatePasswordStrength` is pure and stores no password-derived data.
Repeated requests return the same rules result. Missing, empty, and non-string
values use the existing 400 password-strength response rather than throwing.

## Request error envelope

Applications can mount `requestErrorEnvelope` after routes that use
`assignRequestContext` and `httpRequestLogger`. It returns:

```json
{
  "error": {
    "code": "INTERNAL_ERROR",
    "message": "Internal server error",
    "requestId": "…"
  }
}
```

The request and correlation ids are also emitted in the structured error log.
Unexpected 5xx details remain server-side; known 4xx messages are retained.

## Admin routes

`requireAdmin` sets `req.adminPagination` after authorization. `page` is
bounded to 10,000 and `limit` to 100, with defaults of 1 and 25. The legacy
`x-admin-api-key` comparison is constant-time; no key material is added to
request logs or authorization context.
