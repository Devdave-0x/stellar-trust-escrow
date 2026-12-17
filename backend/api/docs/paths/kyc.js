/**
 * @openapi
 * /api/kyc/token:
 *   post:
 *     tags: [KYC]
 *     summary: Generate a Sumsub SDK access token for the frontend widget
 *     description: >
 *       Issues a short-lived Sumsub SDK access token bound to the caller's Stellar
 *       public key. Cache invalidation rules for the transaction confirmation path:
 *       the KYC status cache entry keyed by Stellar address is invalidated when the
 *       ledger confirms a KYC-related transaction and again on retry after a
 *       rejection; the token cache entry is NOT invalidated on transient failures
 *       (network errors, 5xx from Sumsub, or ledger submission timeouts) so callers
 *       can safely retry with the same token until it expires.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [address]
 *             properties:
 *               address:
 *                 type: string
 *                 description: Stellar public key of the user
 *                 example: "GABC...XYZ"
 *     responses:
 *       200:
 *         description: Sumsub SDK token
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 token:
 *                   type: string
 *                   description: Short-lived Sumsub access token for the frontend widget
 *                   example: "sbx:abc123..."
 *                 userId:
 *                   type: string
 *                   example: "GABC...XYZ"
 *       400:
 *         description: Missing address
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       500:
 *         $ref: '#/components/responses/InternalError'
 *
 * /api/kyc/status/{address}:
 *   get:
 *     tags: [KYC]
 *     summary: Get KYC verification status for a Stellar address
 *     description: >
 *       Returns the cached KYC status record for a Stellar address. The cache entry
 *       keyed by Stellar address is invalidated on ledger confirmation of a
 *       KYC-related transaction (webhook confirmation) and on retry after a
 *       rejection, so the next read reflects the latest ledger state. Ledger
 *       submission, confirmation, and recovery attempts are logged with the
 *       transaction hash and outcome so retries are observable.
 *     parameters:
 *       - $ref: '#/components/parameters/StellarAddress'
 *     responses:
 *       200:
 *         description: KYC status record
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 address:
 *                   type: string
 *                   example: "GABC...XYZ"
 *                 status:
 *                   type: string
 *                   enum: [Pending, Init, Processing, Approved, Declined]
 *                   example: "Approved"
 *                 updatedAt:
 *                   type: string
 *                   format: date-time
 *       404:
 *         $ref: '#/components/responses/NotFound'
 *       500:
 *         $ref: '#/components/responses/InternalError'
 *       503:
 *         description: Ledger submission or confirmation is temporarily unavailable; the cached status is preserved and the request may be retried
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *
 * /api/kyc/webhook:
 *   post:
 *     tags: [KYC]
 *     summary: Sumsub webhook — updates KYC verification status
 *     description: >
 *       Called by Sumsub when a verification review is completed. The raw body is
 *       used for HMAC signature verification; the signature check is aligned with
 *       the Stellar transaction envelope so only envelopes signed by the expected
 *       signer are accepted. This endpoint is called by Sumsub, not by API
 *       consumers. Cache invalidation rules for the transaction confirmation path:
 *       on ledger confirmation the KYC status cache entry keyed by Stellar address
 *       is invalidated; on rejection the entry is invalidated so a retry can
 *       re-submit and re-confirm; on transient failures the token cache is not
 *       invalidated. Ledger submission, confirmation, and recovery attempts are
 *       logged with the transaction hash and outcome for observability.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             description: Sumsub webhook event payload
 *     responses:
 *       200:
 *         description: Webhook processed and KYC status cache invalidated
 *       400:
 *         description: Invalid signature or malformed payload
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       409:
 *         description: Transaction rejected by the ledger; the KYC status cache entry is invalidated so the caller may retry
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       422:
 *         description: Envelope signer does not match the expected signer for this address
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       500:
 *         $ref: '#/components/responses/InternalError'
 *       503:
 *         description: Ledger submission or confirmation is temporarily unavailable; the token cache is preserved and the webhook may be retried
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *
 * /api/kyc/admin:
 *   get:
 *     tags: [KYC]
 *     summary: Admin — list all KYC records
 *     security:
 *       - AdminApiKey: []
 *     parameters:
 *       - name: status
 *         in: query
 *         description: Filter by KYC status
 *         schema:
 *           type: string
 *           enum: [Pending, Init, Processing, Approved, Declined]
 *       - $ref: '#/components/parameters/Page'
 *       - $ref: '#/components/parameters/Limit'
 *     responses:
 *       200:
 *         description: Paginated KYC records
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/PaginatedResponse'
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 *       403:
 *         $ref: '#/components/responses/Forbidden'
 *       500:
 *         $ref: '#/components/responses/InternalError'
 */
