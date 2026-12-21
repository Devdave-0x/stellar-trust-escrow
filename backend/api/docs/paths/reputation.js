/**
 * @openapi
 * /api/reputation/leaderboard:
 *   get:
 *     tags: [Reputation]
 *     summary: Top users by reputation score (paginated)
 *     description: Returns the leaderboard of users ranked by their on-chain reputation score. This endpoint has a stricter rate limit of 30 requests per minute.
 *     parameters:
 *       - $ref: '#/components/parameters/Page'
 *       - $ref: '#/components/parameters/Limit'
 *     responses:
 *       200:
 *         description: Paginated leaderboard
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/PaginatedResponse'
 *                 - type: object
 *                   properties:
 *                     data:
 *                       type: array
 *                       items:
 *                         $ref: '#/components/schemas/ReputationRecord'
 *             example:
 *               data:
 *                 - address: "GABC...XYZ"
 *                   totalScore: 98.2
 *                   completedEscrows: 25
 *                   disputedEscrows: 0
 *                   disputesWon: 0
 *               page: 1
 *               limit: 20
 *               total: 150
 *               totalPages: 8
 *               hasNextPage: true
 *               hasPreviousPage: false
 *       429:
 *         $ref: '#/components/responses/TooManyRequests'
 *       500:
 *         $ref: '#/components/responses/InternalError'
 *
 * /api/reputation/{address}:
 *   get:
 *     tags: [Reputation]
 *     summary: Get the full reputation record for a Stellar address
 *     description: |
 *       Returns the reputation record for a Stellar address. The record is derived from
 *       ledger-settled escrow outcomes, so reads are validated at the ledger settlement
 *       boundary before any data is returned.
 *
 *       **Request validation**
 *       - `address` must be a valid Stellar public key (StrKey `G...` ed25519 account ID,
 *         56 characters, base32 alphabet) and is validated before any ledger or database
 *         lookup is attempted.
 *       - `page` must be an integer >= 1 and `limit` an integer between 1 and 100; values
 *         outside these bounds are rejected rather than silently clamped.
 *
 *       **Signer / envelope alignment**
 *       - Reputation mutations are only applied for transactions whose envelope signers
 *         match the escrow participants recorded on-chain; mismatched signer sets are
 *         treated as ledger rejections and never mutate stored reputation.
 *
 *       **Ledger submission, confirmation and recovery**
 *       - Submission, confirmation and recovery of the underlying settlement transaction
 *         are observable via the telemetry events and metrics listed below. A settlement
 *         that is submitted but not yet confirmed is retried with the same transaction
 *         envelope (idempotent retry); a rejected envelope is not retried and is surfaced
 *         as an error instead of being dropped.
 *
 *       **Failure telemetry (no silent data loss)**
 *       - `reputation_settlement_failure_total{reason="invalid_input"}` — incremented when
 *         request validation fails (invalid address or out-of-range pagination).
 *       - `reputation_settlement_failure_total{reason="dependency_failure"}` — incremented
 *         when the ledger RPC or reputation store is unavailable.
 *       - `reputation_settlement_failure_total{reason="ledger_rejection"}` — incremented
 *         when the Stellar network rejects the settlement envelope (e.g. signer mismatch,
 *         bad sequence number, insufficient fee).
 *       - Telemetry events: `reputation.settlement.submitted`,
 *         `reputation.settlement.confirmed`, `reputation.settlement.rejected`,
 *         `reputation.settlement.retry`, and `reputation.settlement.failed`, each carrying
 *         the `address`, `txHash` (when available), `reason`, and `errorCode`.
 *       - Error codes: `INVALID_STELLAR_ADDRESS`, `INVALID_PAGINATION`,
 *         `LEDGER_REJECTED`, `LEDGER_UNAVAILABLE`, `REPUTATION_STORE_UNAVAILABLE`.
 *     parameters:
 *       - $ref: '#/components/parameters/StellarAddress'
 *       - name: page
 *         in: query
 *         required: false
 *         description: Page number (integer >= 1). Out-of-range values are rejected with 400.
 *         schema:
 *           type: integer
 *           minimum: 1
 *           default: 1
 *       - name: limit
 *         in: query
 *         required: false
 *         description: Page size (integer between 1 and 100). Out-of-range values are rejected with 400.
 *         schema:
 *           type: integer
 *           minimum: 1
 *           maximum: 100
 *           default: 20
 *     responses:
 *       200:
 *         description: Reputation record (returns default zeroed record if not found)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ReputationRecord'
 *             example:
 *               address: "GABC...XYZ"
 *               totalScore: 95.5
 *               completedEscrows: 12
 *               disputedEscrows: 1
 *               disputesWon: 1
 *               updatedAt: "2025-03-01T00:00:00Z"
 *       400:
 *         description: |
 *           Invalid Stellar address or out-of-range pagination. Emits
 *           `reputation_settlement_failure_total{reason="invalid_input"}` and the
 *           `reputation.settlement.failed` telemetry event with error code
 *           `INVALID_STELLAR_ADDRESS` or `INVALID_PAGINATION`.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       409:
 *         description: |
 *           Settlement conflict — the reputation record is mid-settlement and the
 *           transaction envelope has not yet been confirmed on the ledger. The client
 *           may retry with the same idempotent request; emits the
 *           `reputation.settlement.retry` telemetry event.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       422:
 *         description: |
 *           Ledger rejection — the Stellar network rejected the settlement envelope
 *           (e.g. signer mismatch, bad sequence number, insufficient fee). Emits
 *           `reputation_settlement_failure_total{reason="ledger_rejection"}` and the
 *           `reputation.settlement.rejected` telemetry event with error code
 *           `LEDGER_REJECTED`. Rejected envelopes are not retried.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       429:
 *         $ref: '#/components/responses/TooManyRequests'
 *       500:
 *         $ref: '#/components/responses/InternalError'
 *       503:
 *         description: |
 *           Dependency failure — the Stellar ledger RPC or reputation store is
 *           unavailable. Emits
 *           `reputation_settlement_failure_total{reason="dependency_failure"}` and the
 *           `reputation.settlement.failed` telemetry event with error code
 *           `LEDGER_UNAVAILABLE` or `REPUTATION_STORE_UNAVAILABLE`. No data is dropped;
 *           the request is safe to retry.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 */
