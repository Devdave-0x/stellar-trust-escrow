# API middleware guarantees

## Identity and authorization

`requireUser` validates a caller-provided Stellar public-address header. It is
deliberately synchronous: it does not perform a signer, ledger, or network
lookup, so its retry budget and timeout are both zero. Failures use stable
`USER_ADDRESS_REQUIRED` and `USER_ADDRESS_INVALID` codes with
`retryable: false`; clients must correct the request before retrying.

Every identity decision emits `escrow_user_identity_checks_total` through an
optional application metrics sink. Metrics failures are logged and never block
an API request.

`roleGuard` records a structured allow/deny decision for every protected
request. Only the documented role names are accepted from a token, and invalid
guard configuration fails at route setup rather than silently weakening an
authorization boundary.

## Collection bounds

Use `paginationQueryRules()` for collection routes. It limits `page` to
`1..1,000,000` and `limit` to `1..100`, preventing unbounded offsets and
response sizes before controllers reach persistence or ledger-backed data.
