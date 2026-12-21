/**
 * @openapi
 * /api/relayer/execute:
 *   post:
 *     tags: [Relayer]
 *     summary: Execute a meta-transaction (gasless interaction)
 *     description: |
 *       Submits a meta-transaction to the Stellar network on behalf of the user.
 *       The relayer pays the transaction fee, enabling gasless interactions with the escrow contract.
 *
 *       Signer checks are performed against the Stellar transaction envelope before
 *       submission; a payload whose envelope signers do not match the declared
 *       meta-transaction signer is rejected without touching the ledger.
 *
 *       Release finality observability (structured metrics emitted by this path):
 *       - `relayer_release_finality_total{status="success"|"rejected"|"retry"}`:
 *         incremented once per release finality attempt, at the point the ledger
 *         outcome is classified (success, rejection, or retryable failure).
 *       - `relayer_ledger_submission_duration_seconds`: histogram observed around
 *         the ledger submission call (submission start to submission response).
 *       - `relayer_confirmation_lag_ledgers`: gauge/histogram of the ledger delta
 *         between the submission ledger and the confirmation ledger, observed when
 *         the transaction is confirmed.
 *       - `relayer_recovery_attempts_total{outcome="success"|"failure"}`: incremented
 *         for each recovery attempt after an indeterminate submission or a lost
 *         confirmation (e.g. timeout, 503, or unknown transaction status).
 *
 *       Ledger lifecycle: submission -> confirmation -> recovery. A rejected
 *       transaction returns 400 with the existing error shape; a conflicting or
 *       already-finalized nonce returns 409; an unprocessable envelope (signer or
 *       boundary validation failure) returns 422; a transient ledger/dependency
 *       failure returns 503 and is eligible for retry/recovery.
=======
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [metaTx]
 *             properties:
 *               metaTx:
 *                 type: object
 *                 description: Signed meta-transaction payload
 *               feeDelegation:
 *                 type: object
 *                 description: Optional fee delegation parameters
 *           examples:
 *             execute:
 *               summary: Execute a meta-transaction
 *               value:
 *                 metaTx:
 *                   nonce: 1
 *                   signature: "abc123..."
 *                   callData: "..."
 *     responses:
 *       200:
 *         description: Meta-transaction executed successfully
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: true
 *                 transactionHash:
 *                   type: string
 *                   example: "abc123def456..."
 *                 ledger:
 *                   type: integer
 *                   example: 1234567
 *                 nonce:
 *                   type: integer
 *                   example: 1
 *       400:
 *         description: Invalid meta-transaction or execution failed (ledger rejection)
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: false
 *                 error:
 *                   type: string
 *                 nonce:
 *                   type: integer
 *       409:
 *         description: Conflicting or already-finalized nonce for this meta-transaction
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: false
 *                 error:
 *                   type: string
 *                 nonce:
 *                   type: integer
 *       422:
 *         description: |
 *           Unprocessable meta-transaction envelope: signer checks against the
 *           Stellar transaction envelope failed, or transaction boundaries are invalid.
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: false
 *                 error:
 *                   type: string
 *                 nonce:
 *                   type: integer
 *       503:
 *         description: |
 *           Transient ledger or dependency failure during submission/confirmation.
 *           The transaction may be retried; recovery attempts are tracked via
 *           `relayer_recovery_attempts_total`.
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: false
 *                 error:
 *                   type: string
 *                 nonce:
 *                   type: integer
 *       500:
 *         $ref: '#/components/responses/InternalError'
 *
 * /api/relayer/fee-estimate:
 *   post:
 *     tags: [Relayer]
 *     summary: Estimate the fee for a meta-transaction
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [metaTx]
 *             properties:
 *               metaTx:
 *                 type: object
 *                 description: Meta-transaction payload to estimate fee for
 *     responses:
 *       200:
 *         description: Fee estimate
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 estimatedFee:
 *                   type: string
 *                   description: Estimated fee in stroops
 *                   example: "100"
 *                 feeToken:
 *                   type: string
 *                   example: "XLM"
 *                 unit:
 *                   type: string
 *                   example: "stroops"
 *       400:
 *         description: Missing meta-transaction data
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       500:
 *         $ref: '#/components/responses/InternalError'
 *
 * /api/relayer/status:
 *   get:
 *     tags: [Relayer]
 *     summary: Get relayer service status
 *     description: |
 *       Reports relayer health and the observability surface for the release
 *       finality path. Ledger submission, confirmation, and recovery are exposed
 *       through the following structured metrics:
 *       - `relayer_release_finality_total{status="success"|"rejected"|"retry"}`
 *       - `relayer_ledger_submission_duration_seconds`
 *       - `relayer_confirmation_lag_ledgers`
 *       - `relayer_recovery_attempts_total{outcome="success"|"failure"}`
 *     responses:
 *       200:
 *         description: Relayer status
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 status:
 *                   type: string
 *                   example: "active"
 *                 network:
 *                   type: string
 *                   example: "testnet"
 *                 contractId:
 *                   type: string
 *                   example: "CABC...XYZ"
 *                 relayerAddress:
 *                   type: string
 *                   example: "GABC...XYZ"
 *       500:
 *         $ref: '#/components/responses/InternalError'
 */
