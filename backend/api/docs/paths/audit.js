/**
 * @openapi
 * /api/audit:
 *   get:
 *     tags: [Audit]
 *     summary: Search audit logs (admin only)
 *     security:
 *       - AdminApiKey: []
 *     parameters:
 *       - name: category
 *         in: query
 *         description: Filter by audit category
 *         schema:
 *           type: string
 *           example: "escrow"
 *       - name: action
 *         in: query
 *         description: Filter by action name
 *         schema:
 *           type: string
 *           example: "create"
 *       - name: actor
 *         in: query
 *         description: Filter by actor (user address or system)
 *         schema:
 *           type: string
 *       - name: resourceId
 *         in: query
 *         description: Filter by resource ID
 *         schema:
 *           type: string
 *       - name: from
 *         in: query
 *         description: ISO datetime — filter entries from this time
 *         schema:
 *           type: string
 *           format: date-time
 *           example: "2025-01-01T00:00:00Z"
 *       - name: to
 *         in: query
 *         description: ISO datetime — filter entries up to this time
 *         schema:
 *           type: string
 *           format: date-time
 *       - $ref: '#/components/parameters/Page'
 *       - $ref: '#/components/parameters/Limit'
 *     responses:
 *       200:
 *         description: Paginated audit log entries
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
 *                         $ref: '#/components/schemas/AuditEntry'
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 *       403:
 *         $ref: '#/components/responses/Forbidden'
 *       500:
 *         $ref: '#/components/responses/InternalError'
 *
 * /api/audit/export:
 *   get:
 *     tags: [Audit]
 *     summary: Export audit logs as CSV (admin only, max 10 000 rows)
 *     description: |
 *       Exports matching audit entries as CSV. The export request is idempotent:
 *       clients SHOULD send an `Idempotency-Key` header so that retries after a
 *       timeout or network failure do not produce duplicate export records.
 *
 *       Ledger observability: when an export is anchored on-chain, the server
 *       submits a Stellar transaction whose envelope is signed by the configured
 *       service signer (the signer set is derived from the transaction envelope,
 *       not from request-supplied keys). Submission, confirmation, rejection and
 *       retry outcomes are recorded in the audit trail and surfaced via the
 *       `X-Ledger-Status` response header (`submitted`, `confirmed`, `rejected`,
 *       `retrying`). A rejected transaction is retried with the same
 *       idempotency key; a duplicate key replays the original result instead of
 *       re-submitting to the ledger.
 *     security:
 *       - AdminApiKey: []
 *     parameters:
 *       - name: Idempotency-Key
 *         in: header
 *         required: false
 *         description: |
 *           Client-generated unique key (e.g. UUID) used to deduplicate retried
 *           export requests. Replaying the same key returns the original result
 *           (same CSV payload and headers) without re-submitting to the ledger.
 *         schema:
 *           type: string
 *           example: "3f1c9a2e-7b4d-4c8e-9a1f-2d6b8c0e5f7a"
 *       - name: category
 *         in: query
 *         schema:
 *           type: string
 *       - name: action
 *         in: query
 *         schema:
 *           type: string
 *       - name: actor
 *         in: query
 *         schema:
 *           type: string
 *       - name: resourceId
 *         in: query
 *         schema:
 *           type: string
 *       - name: from
 *         in: query
 *         schema:
 *           type: string
 *           format: date-time
 *       - name: to
 *         in: query
 *         schema:
 *           type: string
 *           format: date-time
 *     responses:
 *       200:
 *         description: |
 *           CSV file download. On a duplicate `Idempotency-Key`, the original
 *           export result is replayed (no new ledger submission). The
 *           `X-Ledger-Status` header reports the ledger outcome (`confirmed`
 *           for a successful anchor, `rejected` if the ledger rejected the
 *           transaction, `retrying` while a retry is pending).
 *         headers:
 *           Content-Disposition:
 *             schema:
 *               type: string
 *               example: 'attachment; filename="audit-export-1234567890.csv"'
 *           X-Ledger-Status:
 *             description: Ledger submission/confirmation state for the export anchor.
 *             schema:
 *               type: string
 *               enum: [submitted, confirmed, rejected, retrying]
 *           Idempotent-Replayed:
 *             description: '`true` when this response is a replay of a prior request with the same Idempotency-Key.'
 *             schema:
 *               type: boolean
 *         content:
 *           text/csv:
 *             schema:
 *               type: string
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 *       403:
 *         $ref: '#/components/responses/Forbidden'
 *       409:
 *         description: |
 *           Idempotency conflict — the same `Idempotency-Key` was previously used
 *           with different request parameters. The original result is not
 *           overwritten and no ledger submission is made.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       500:
 *         $ref: '#/components/responses/InternalError'
 *
 * components:
 *   schemas:
 *     AuditEntry:
 *       type: object
 *       properties:
 *         id:
 *           type: string
 *         category:
 *           type: string
 *           example: "escrow"
 *         action:
 *           type: string
 *           example: "create"
 *         actor:
 *           type: string
 *           example: "GABC...XYZ"
 *         resourceId:
 *           type: string
 *           example: "42"
 *         metadata:
 *           type: object
 *         createdAt:
 *           type: string
 *           format: date-time
 */
