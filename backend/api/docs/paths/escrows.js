/**
 * @openapi
 * /api/escrows:
 *   get:
 *     tags: [Escrows]
 *     summary: List escrows (paginated)
 *     security:
 *       - BearerAuth: []
 *     parameters:
 *       - $ref: '#/components/parameters/Page'
 *       - $ref: '#/components/parameters/Limit'
 *       - name: status
 *         in: query
 *         description: "Single or comma-separated statuses: Active,Completed,Disputed,Cancelled"
 *         schema:
 *           type: string
 *           example: "Active,Completed"
 *       - name: client
 *         in: query
 *         description: Filter by client Stellar address
 *         schema:
 *           type: string
 *           example: "GABC...XYZ"
 *       - name: freelancer
 *         in: query
 *         description: Filter by freelancer Stellar address
 *         schema:
 *           type: string
 *       - name: search
 *         in: query
 *         description: Search by escrow ID or address substring
 *         schema:
 *           type: string
 *       - name: minAmount
 *         in: query
 *         description: Minimum totalAmount (numeric string, in stroops)
 *         schema:
 *           type: string
 *           example: "1000000000"
 *       - name: maxAmount
 *         in: query
 *         description: Maximum totalAmount (numeric string, in stroops)
 *         schema:
 *           type: string
 *       - name: dateFrom
 *         in: query
 *         description: "ISO date — createdAt >= dateFrom"
 *         schema:
 *           type: string
 *           format: date
 *           example: "2025-01-01"
 *       - name: dateTo
 *         in: query
 *         description: "ISO date — createdAt <= dateTo (end of day)"
 *         schema:
 *           type: string
 *           format: date
 *       - name: sortBy
 *         in: query
 *         description: Sort field
 *         schema:
 *           type: string
 *           enum: [createdAt, totalAmount, status]
 *           default: createdAt
 *       - name: sortOrder
 *         in: query
 *         schema:
 *           type: string
 *           enum: [asc, desc]
 *           default: desc
 *     responses:
 *       200:
 *         description: Paginated list of escrows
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
 *                         $ref: '#/components/schemas/Escrow'
 *             example:
 *               data:
 *                 - id: 1
 *                   clientAddress: "GABC...XYZ"
 *                   freelancerAddress: "GXYZ...ABC"
 *                   totalAmount: "2000000000"
 *                   remainingBalance: "1500000000"
 *                   status: "Active"
 *                   createdAt: "2025-03-01T00:00:00Z"
 *               page: 1
 *               limit: 20
 *               total: 42
 *               totalPages: 3
 *               hasNextPage: true
 *               hasPreviousPage: false
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 *       429:
 *         $ref: '#/components/responses/TooManyRequests'
 *       500:
 *         $ref: '#/components/responses/InternalError'
 *
 * /api/escrows/broadcast:
 *   post:
 *     tags: [Escrows]
 *     summary: Broadcast a pre-signed create_escrow transaction to Stellar
 *     description: >
 *       Submit a signed XDR transaction envelope to the Stellar network to create an escrow on-chain.
 *       Signer checks are aligned with the Stellar transaction envelope: the envelope's source account
 *       and required signers are validated before submission, and a signature mismatch is rejected
 *       without mutating local escrow state.
 *
 *       Ledger submission, confirmation, and recovery are observable through structured metrics:
 *       `ledger_submission_outcome` (submitted/rejected), `ledger_confirmation_status`
 *       (pending/confirmed/failed), `ledger_retry_count`, and `ledger_recovery_state`
 *       (none/retrying/recovered/abandoned).
 *
 *       Retry and timeout semantics: transient network or ledger errors are retryable and are retried
 *       with backoff up to the configured attempt limit; a timeout means the submission outcome is
 *       unknown and the transaction hash must be reconciled against the ledger before retrying.
 *       Terminal outcomes (invalid XDR, signer authorization failure, ledger rejection) are not retried.
 *     security:
 *       - BearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [signedXdr]
 *             properties:
 *               signedXdr:
 *                 type: string
 *                 description: >
 *                   Base64-encoded signed Stellar transaction XDR. Must be signed by the envelope's
 *                   required signers; unsigned or partially signed envelopes are rejected as terminal.
 *                 example: "AAAAAgAAAA..."
 *           examples:
 *             broadcast:
 *               summary: Broadcast signed XDR
 *               value:
 *                 signedXdr: "AAAAAgAAAA..."
 *     responses:
 *       200:
 *         description: >
 *           Transaction submitted successfully. The response reports the ledger submission outcome
 *           and confirmation status; if confirmation is still pending, the transaction hash can be
 *           used to reconcile confirmation or recovery state.
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: true
 *                 hash:
 *                   type: string
 *                   example: "abc123def456..."
 *                 ledgerSubmissionOutcome:
 *                   type: string
 *                   description: Structured metric for the ledger submission outcome.
 *                   enum: [submitted, rejected]
 *                   example: "submitted"
 *                 confirmationStatus:
 *                   type: string
 *                   description: Structured metric for ledger confirmation status.
 *                   enum: [pending, confirmed, failed]
 *                   example: "pending"
 *                 retryCount:
 *                   type: integer
 *                   description: Structured metric counting ledger submission retries performed.
 *                   example: 0
 *                 recoveryState:
 *                   type: string
 *                   description: Structured metric for ledger-facing recovery state.
 *                   enum: [none, retrying, recovered, abandoned]
 *                   example: "none"
 *       400:
 *         description: >
 *           Invalid or missing XDR. Terminal outcome — not retryable; the caller must re-sign the
 *           transaction envelope with the required signers before resubmitting.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 *       408:
 *         description: >
 *           Ledger submission timed out. The outcome is unknown: do not blindly retry. Reconcile the
 *           transaction hash against the ledger (recovery state `retrying`/`recovered`) before
 *           resubmitting.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       500:
 *         $ref: '#/components/responses/InternalError'
 *       503:
 *         description: >
 *           Ledger dependency unavailable. Retryable outcome: the submission is retried with backoff
 *           up to the configured attempt limit, and recovery state is tracked until the transaction
 *           is confirmed or abandoned.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *
 * /api/escrows/{id}:
 *   get:
 *     tags: [Escrows]
 *     summary: Get full escrow details including milestones
 *     security:
 *       - BearerAuth: []
 *     parameters:
 *       - name: id
 *         in: path
 *         required: true
 *         description: Escrow ID (numeric)
 *         schema:
 *           type: integer
 *           example: 1
 *     responses:
 *       200:
 *         description: Escrow details
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Escrow'
 *             example:
 *               id: 1
 *               clientAddress: "GABC...XYZ"
 *               freelancerAddress: "GXYZ...ABC"
 *               arbiterAddress: null
 *               tokenAddress: "USDC_CONTRACT"
 *               totalAmount: "2000000000"
 *               remainingBalance: "1500000000"
 *               status: "Active"
 *               briefHash: "QmIPFSHash..."
 *               deadline: null
 *               createdAt: "2025-03-01T00:00:00Z"
 *               milestones:
 *                 - id: 0
 *                   title: "Initial Designs"
 *                   amount: "500000000"
 *                   status: "Approved"
 *                   submittedAt: "2025-03-05T00:00:00Z"
 *                   resolvedAt: "2025-03-06T00:00:00Z"
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 *       404:
 *         $ref: '#/components/responses/NotFound'
 *       500:
 *         $ref: '#/components/responses/InternalError'
 *
 * /api/escrows/{id}/milestones:
 *   get:
 *     tags: [Escrows]
 *     summary: List milestones for an escrow (paginated)
 *     security:
 *       - BearerAuth: []
 *     parameters:
 *       - name: id
 *         in: path
 *         required: true
 *         description: Escrow ID
 *         schema:
 *           type: integer
 *           example: 1
 *       - $ref: '#/components/parameters/Page'
 *       - $ref: '#/components/parameters/Limit'
 *     responses:
 *       200:
 *         description: Paginated list of milestones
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
 *                         $ref: '#/components/schemas/Milestone'
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 *       404:
 *         $ref: '#/components/responses/NotFound'
 *       500:
 *         $ref: '#/components/responses/InternalError'
 *
 * /api/escrows/{id}/milestones/{milestoneId}:
 *   get:
 *     tags: [Escrows]
 *     summary: Get a single milestone
 *     description: >
 *       Returns a single milestone. Milestone approval/release is the escrow release finality path:
 *       release finality is only reached once the corresponding ledger transaction is confirmed.
 *       Signer checks are aligned with the Stellar transaction envelope, and ledger submission,
 *       confirmation, and recovery are observable via structured metrics
 *       (`ledger_submission_outcome`, `ledger_confirmation_status`, `ledger_retry_count`,
 *       `ledger_recovery_state`).
 *     security:
 *       - BearerAuth: []
 *     parameters:
 *       - name: id
 *         in: path
 *         required: true
 *         schema:
 *           type: integer
 *           example: 1
 *       - name: milestoneId
 *         in: path
 *         required: true
 *         schema:
 *           type: integer
 *           example: 0
 *     responses:
 *       200:
 *         description: >
 *           Milestone details. When the milestone is in a release flow, the response may include
 *           structured ledger metrics: `ledgerSubmissionOutcome` (submitted/rejected),
 *           `confirmationStatus` (pending/confirmed/failed), `retryCount`, and `recoveryState`
 *           (none/retrying/recovered/abandoned).
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/Milestone'
 *                 - type: object
 *                   properties:
 *                     ledgerSubmissionOutcome:
 *                       type: string
 *                       description: Structured metric for the ledger submission outcome.
 *                       enum: [submitted, rejected]
 *                     confirmationStatus:
 *                       type: string
 *                       description: Structured metric for ledger confirmation status.
 *                       enum: [pending, confirmed, failed]
 *                     retryCount:
 *                       type: integer
 *                       description: Structured metric counting ledger submission retries performed.
 *                     recoveryState:
 *                       type: string
 *                       description: Structured metric for ledger-facing recovery state.
 *                       enum: [none, retrying, recovered, abandoned]
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 *       404:
 *         $ref: '#/components/responses/NotFound'
 *       408:
 *         description: >
 *           Ledger confirmation timed out for the milestone release. The outcome is unknown; reconcile
 *           the transaction hash against the ledger before retrying the release.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       500:
 *         $ref: '#/components/responses/InternalError'
 *       503:
 *         description: >
 *           Ledger dependency unavailable. Retryable outcome: the release submission is retried with
 *           backoff up to the configured attempt limit, and recovery state is tracked until the
 *           release is confirmed or abandoned.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *
 * /api/escrows/{id}/milestones/{milestoneId}/history:
 *   get:
 *     tags: [Escrows]
 *     summary: Get the status-change history for a milestone (paginated, oldest first)
 *     description: >
 *       Accessible only to escrow participants (client, freelancer, arbiter) and admins.
 *     security:
 *       - BearerAuth: []
 *     parameters:
 *       - name: id
 *         in: path
 *         required: true
 *         description: Escrow ID
 *         schema:
 *           type: integer
 *           example: 1
 *       - name: milestoneId
 *         in: path
 *         required: true
 *         description: Milestone index within the escrow
 *         schema:
 *           type: integer
 *           example: 0
 *       - $ref: '#/components/parameters/Limit'
 *       - name: cursor
 *         in: query
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Cursor-paginated status-change history, oldest entry first
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 data:
 *                   type: array
 *                   items:
 *                     $ref: '#/components/schemas/MilestoneStatusHistoryEntry'
 *                 next_cursor:
 *                   type: string
 *                   nullable: true
 *                 has_more:
 *                   type: boolean
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 *       403:
 *         description: Caller is not a participant in this escrow
 *       404:
 *         $ref: '#/components/responses/NotFound'
 *       500:
 *         $ref: '#/components/responses/InternalError'
 */
