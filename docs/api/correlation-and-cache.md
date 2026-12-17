# Correlation and cache policy

Every request receives a validated `X-Correlation-Id` value. Invalid or oversized
client-supplied values are replaced with a generated UUID, and the value is
available as both `req.requestId` and `req.correlationId`.

State-changing requests are marked `Cache-Control: no-store`. Read responses
vary on authorization and tenant headers so a shared cache cannot replay one
tenant's response to another. Audit entries include the request id and the
tenant cache scope for invalidation and incident tracing.
