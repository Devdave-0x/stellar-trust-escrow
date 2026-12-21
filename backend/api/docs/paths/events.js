/**
 * @openapi
 * /api/events:
 *   get:
 *     tags: [Events]
 *     summary: List all indexed Stellar contract events (paginated)
 *     description: >
 *       Returns indexed Stellar contract events. Signer authorization checks are
 *       aligned with the Stellar transaction envelope, so only events emitted by
 *       transactions whose envelope signatures were valid are indexed.
 *
 *       Retry and timeout semantics: transient dependency failures (e.g. indexer
 *       or database timeouts) return a retryable 500 error and no partial data is
 *       returned; clients may retry with the same pagination parameters. Invalid
 *       query input (e.g. non-integer escrowId, fromLedger, or toLedger) is a
 *       terminal 400 error and must not be retried unchanged. Ledger-facing
 *       recovery: if a ledger submission was rejected or timed out, re-query this
 *       endpoint using fromLedger/toLedger to confirm whether the event was
 *       indexed before resubmitting.
 *     parameters:
 *       - name: eventType
 *         in: query
 *         description: Filter by event type
 *         schema:
 *           type: string
 *           example: "escrow_created"
 *       - name: escrowId
 *         in: query
 *         description: Filter by escrow ID
 *         schema:
 *           type: integer
 *           example: 1
 *       - name: fromLedger
 *         in: query
 *         description: Filter events from this ledger sequence number
 *         schema:
 *           type: integer
 *       - name: toLedger
 *         in: query
 *         description: Filter events up to this ledger sequence number
 *         schema:
 *           type: integer
 *       - $ref: '#/components/parameters/Page'
 *       - $ref: '#/components/parameters/Limit'
 *     responses:
 *       200:
 *         description: Paginated list of events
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
 *                         $ref: '#/components/schemas/ContractEvent'
 *       500:
 *         $ref: '#/components/responses/InternalError'
 *
 * /api/events/types:
 *   get:
 *     tags: [Events]
 *     summary: List distinct event types present in the index
 *     responses:
 *       200:
 *         description: Array of event type strings
 *         content:
 *           application/json:
 *             schema:
 *               type: array
 *               items:
 *                 type: string
 *             example: ["escrow_created", "milestone_approved", "dispute_raised"]
 *       500:
 *         $ref: '#/components/responses/InternalError'
 *
 * /api/events/stats:
 *   get:
 *     tags: [Events]
 *     summary: Aggregate event counts per type
 *     responses:
 *       200:
 *         description: Event counts keyed by type
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               additionalProperties:
 *                 type: integer
 *             example:
 *               escrow_created: 120
 *               milestone_approved: 85
 *               dispute_raised: 7
 *       500:
 *         $ref: '#/components/responses/InternalError'
 *
 * /api/events/escrow/{escrowId}:
 *   get:
 *     tags: [Events]
 *     summary: List all indexed events for a specific escrow (chronological)
 *     description: >
 *       Returns indexed events for a single escrow in chronological order.
 *       Signer checks are aligned with the Stellar transaction envelope; events
 *       from transactions with invalid or missing envelope signatures are not
 *       indexed.
 *
 *       Retry and timeout semantics: transient dependency failures (indexer or
 *       database timeouts) return a retryable 500 error without partial data, and
 *       the request may be retried with identical parameters. Invalid input (e.g.
 *       non-integer escrowId or malformed eventType) is a terminal 400 error and
 *       should not be retried unchanged. A 404 is terminal and indicates no
 *       indexed events exist for the escrow. Ledger-facing recovery: after a
 *       rejected or timed-out ledger submission, re-query this endpoint to verify
 *       whether the escrow event was confirmed on-ledger before resubmitting.
 *     parameters:
 *       - name: escrowId
 *         in: path
 *         required: true
 *         description: Escrow ID
 *         schema:
 *           type: integer
 *           example: 1
 *       - name: eventType
 *         in: query
 *         description: Filter by event type
 *         schema:
 *           type: string
 *       - $ref: '#/components/parameters/Page'
 *       - $ref: '#/components/parameters/Limit'
 *     responses:
 *       200:
 *         description: Paginated events for the escrow
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/PaginatedResponse'
 *       404:
 *         $ref: '#/components/responses/NotFound'
 *       500:
 *         $ref: '#/components/responses/InternalError'
 *
 * /api/events/{id}:
 *   get:
 *     tags: [Events]
 *     summary: Get a single indexed event by database ID
 *     description: >
 *       Returns a single indexed event. Signer authorization is validated against
 *       the Stellar transaction envelope at index time. A 404 is terminal; a 500
 *       caused by a transient dependency timeout is retryable with the same ID.
 *     parameters:
 *       - name: id
 *         in: path
 *         required: true
 *         description: Event database ID
 *         schema:
 *           type: integer
 *           example: 42
 *     responses:
 *       200:
 *         description: Event details
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ContractEvent'
 *       404:
 *         $ref: '#/components/responses/NotFound'
 *       500:
 *         $ref: '#/components/responses/InternalError'
 *
 * components:
 *   schemas:
 *     ContractEvent:
 *       type: object
 *       properties:
 *         id:
 *           type: integer
 *           example: 42
 *         eventType:
 *           type: string
 *           example: "escrow_created"
 *         escrowId:
 *           type: integer
 *           nullable: true
 *           example: 1
 *         ledger:
 *           type: integer
 *           example: 1234567
 *         txHash:
 *           type: string
 *           example: "abc123..."
 *         payload:
 *           type: object
 *           description: Event-specific data
 *         indexedAt:
 *           type: string
 *           format: date-time
 *         ledgerStatus:
 *           type: string
 *           description: >
 *             Ledger-facing outcome of the originating transaction. "confirmed"
 *             means the transaction was included in a ledger; "rejected" means the
 *             ledger rejected it (terminal, do not retry unchanged); "timeout"
 *             means confirmation was not observed before the timeout (retryable
 *             after re-querying the event index for recovery).
 *           enum: [confirmed, rejected, timeout]
 *           example: "confirmed"
 */
