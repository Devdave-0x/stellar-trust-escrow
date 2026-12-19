/**
 * @openapi
 * /api/admin/stats:
 *   get:
 *     tags: [Admin]
 *     summary: Platform-wide statistics
 *     security:
 *       - AdminApiKey: []
 *     responses:
 *       200:
 *         description: Platform stats
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 totalEscrows:
 *                   type: integer
 *                 totalUsers:
 *                   type: integer
 *                 totalDisputes:
 *                   type: integer
 *                 activeEscrows:
 *                   type: integer
 *                 totalVolume:
 *                   type: string
 *                   description: Total escrow volume in stroops
 *             example:
 *               totalEscrows: 500
 *               totalUsers: 320
 *               totalDisputes: 12
 *               activeEscrows: 45
 *               totalVolume: "50000000000"
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 *       403:
 *         $ref: '#/components/responses/Forbidden'
 *       500:
 *         $ref: '#/components/responses/InternalError'
 *
 * /api/admin/users:
 *   get:
 *     tags: [Admin]
 *     summary: List all users with pagination and search
 *     security:
 *       - AdminApiKey: []
 *     parameters:
 *       - name: search
 *         in: query
 *         description: Search by address or email
 *         schema:
 *           type: string
 *       - $ref: '#/components/parameters/Page'
 *       - $ref: '#/components/parameters/Limit'
 *     responses:
 *       200:
 *         description: Paginated user list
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
 *
 * /api/admin/users/{address}:
 *   get:
 *     tags: [Admin]
 *     summary: Get detailed profile for a single user
 *     security:
 *       - AdminApiKey: []
 *     parameters:
 *       - $ref: '#/components/parameters/StellarAddress'
 *     responses:
 *       200:
 *         description: Detailed user profile
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 *       403:
 *         $ref: '#/components/responses/Forbidden'
 *       404:
 *         $ref: '#/components/responses/NotFound'
 *       500:
 *         $ref: '#/components/responses/InternalError'
 *
 * /api/admin/users/{address}/suspend:
 *   post:
 *     tags: [Admin]
 *     summary: Suspend a user
 *     security:
 *       - AdminApiKey: []
 *     parameters:
 *       - $ref: '#/components/parameters/StellarAddress'
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [reason]
 *             properties:
 *               reason:
 *                 type: string
 *                 example: "Violation of terms of service"
 *     responses:
 *       200:
 *         description: User suspended
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 *       403:
 *         $ref: '#/components/responses/Forbidden'
 *       404:
 *         $ref: '#/components/responses/NotFound'
 *       500:
 *         $ref: '#/components/responses/InternalError'
 *
 * /api/admin/users/{address}/ban:
 *   post:
 *     tags: [Admin]
 *     summary: Permanently ban a user
 *     security:
 *       - AdminApiKey: []
 *     parameters:
 *       - $ref: '#/components/parameters/StellarAddress'
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [reason]
 *             properties:
 *               reason:
 *                 type: string
 *                 example: "Fraudulent activity"
 *     responses:
 *       200:
 *         description: User banned
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 *       403:
 *         $ref: '#/components/responses/Forbidden'
 *       404:
 *         $ref: '#/components/responses/NotFound'
 *       500:
 *         $ref: '#/components/responses/InternalError'
 *
 * /api/admin/disputes:
 *   get:
 *     tags: [Admin]
 *     summary: List all disputes with pagination
 *     security:
 *       - AdminApiKey: []
 *     parameters:
 *       - name: resolved
 *         in: query
 *         description: Filter by resolution status
 *         schema:
 *           type: boolean
 *       - $ref: '#/components/parameters/Page'
 *       - $ref: '#/components/parameters/Limit'
 *     responses:
 *       200:
 *         description: Paginated dispute list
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
 *
 * /api/admin/disputes/{id}/resolve:
 *   post:
 *     tags: [Admin]
 *     summary: Resolve an open dispute
 *     description: >-
 *       Resolves an open dispute by transitioning the escrow to a terminal state.
 *       Requires admin authorization (AdminApiKey or admin bearer token) and
 *       produces an audit log entry recording the actor, the previous and new
 *       escrow state, and the Stellar transaction hash. The transition is
 *       submitted to the Stellar ledger using the admin signer; the signer
 *       assumption must match the transaction envelope (source account and
 *       signer key) or the submission is rejected with 403. Ledger submission,
 *       confirmation, and recovery attempts are observable via the returned
 *       transaction hash and status.
 *     security:
 *       - AdminApiKey: []
 *       - AdminBearerAuth: []
 *     parameters:
 *       - name: id
 *         in: path
 *         required: true
 *         description: Dispute (escrow) ID
 *         schema:
 *           type: integer
 *           example: 5
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [clientAmount, freelancerAmount]
 *             properties:
 *               clientAmount:
 *                 type: string
 *                 description: Amount to release to client (in stroops)
 *                 example: "1000000000"
 *               freelancerAmount:
 *                 type: string
 *                 description: Amount to release to freelancer (in stroops)
 *                 example: "1000000000"
 *               notes:
 *                 type: string
 *                 example: "Split equally due to partial delivery"
 *               idempotencyKey:
 *                 type: string
 *                 description: >-
 *                   Optional client-supplied key used to make ledger submission
 *                   and retry behavior idempotent.
 *                 example: "resolve-5-2024-01-01"
 *     responses:
 *       200:
 *         description: Dispute resolved and escrow state transitioned
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                 state:
 *                   type: string
 *                   description: New escrow state after the transition
 *                   example: "RESOLVED"
 *                 transactionHash:
 *                   type: string
 *                   description: Stellar ledger transaction hash for the transition
 *                   example: "a1b2c3d4e5f6..."
 *                 ledgerStatus:
 *                   type: string
 *                   description: >-
 *                     Ledger submission outcome (submitted, confirmed, or
 *                     retryable) so callers can observe confirmation/recovery.
 *                   enum: [submitted, confirmed, retryable]
 *                   example: "confirmed"
 *                 auditLogId:
 *                   type: string
 *                   description: Identifier of the audit log entry created for this transition
 *                   example: "audit_12345"
 *       400:
 *         description: Invalid input (e.g. amounts do not sum to escrow balance)
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 error:
 *                   type: string
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 *       403:
 *         $ref: '#/components/responses/Forbidden'
 *       404:
 *         $ref: '#/components/responses/NotFound'
 *       409:
 *         description: >-
 *           Escrow is not in a state that allows this transition, or a
 *           conflicting transition is already in flight.
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 error:
 *                   type: string
 *                 currentState:
 *                   type: string
 *                   example: "DISPUTED"
 *       500:
 *         $ref: '#/components/responses/InternalError'
 *
 * /api/admin/escrows/{id}/state:
 *   post:
 *     tags: [Admin]
 *     summary: Transition an escrow to a new state
 *     description: >-
 *       Performs an admin-authorized escrow state transition (for example
 *       FUNDED -> RELEASED or DISPUTED -> REFUNDED). Requires admin
 *       authorization (AdminApiKey or admin bearer token) and always produces an
 *       audit log entry capturing the actor, previous state, new state, and
 *       Stellar transaction hash. The transition is submitted to the Stellar
 *       ledger using the admin signer; the signer assumption must match the
 *       transaction envelope (source account and signer key), otherwise the
 *       request is rejected with 403. Ledger submission, confirmation, and
 *       retry/recovery outcomes are observable through ledgerStatus and
 *       transactionHash.
 *     security:
 *       - AdminApiKey: []
 *       - AdminBearerAuth: []
 *     parameters:
 *       - name: id
 *         in: path
 *         required: true
 *         description: Escrow ID
 *         schema:
 *           type: integer
 *           example: 42
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [targetState]
 *             properties:
 *               targetState:
 *                 type: string
 *                 description: Desired escrow state
 *                 enum: [FUNDED, RELEASED, REFUNDED, DISPUTED, RESOLVED, CANCELLED]
 *                 example: "RELEASED"
 *               reason:
 *                 type: string
 *                 description: Human-readable reason recorded in the audit log
 *                 example: "Admin override after dispute review"
 *               idempotencyKey:
 *                 type: string
 *                 description: >-
 *                   Optional client-supplied key used to make ledger submission
 *                   and retry behavior idempotent.
 *                 example: "escrow-42-release"
 *     responses:
 *       200:
 *         description: Escrow state transitioned
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                 previousState:
 *                   type: string
 *                   example: "FUNDED"
 *                 state:
 *                   type: string
 *                   example: "RELEASED"
 *                 transactionHash:
 *                   type: string
 *                   description: Stellar ledger transaction hash for the transition
 *                   example: "a1b2c3d4e5f6..."
 *                 ledgerStatus:
 *                   type: string
 *                   description: >-
 *                     Ledger submission outcome (submitted, confirmed, or
 *                     retryable) so callers can observe confirmation/recovery.
 *                   enum: [submitted, confirmed, retryable]
 *                   example: "confirmed"
 *                 auditLogId:
 *                   type: string
 *                   description: Identifier of the audit log entry created for this transition
 *                   example: "audit_12345"
 *       400:
 *         description: Invalid input (unknown target state or malformed body)
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 error:
 *                   type: string
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 *       403:
 *         $ref: '#/components/responses/Forbidden'
 *       404:
 *         $ref: '#/components/responses/NotFound'
 *       409:
 *         description: >-
 *           Escrow is not in a state that allows the requested transition, or a
 *           conflicting transition is already in flight.
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 error:
 *                   type: string
 *                 currentState:
 *                   type: string
 *                   example: "FUNDED"
 *       500:
 *         $ref: '#/components/responses/InternalError'
 *
 * /api/admin/settings:
 *   get:
 *     tags: [Admin]
 *     summary: Read current platform settings
 *     security:
 *       - AdminApiKey: []
 *     responses:
 *       200:
 *         description: Platform settings
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 platformFeePercent:
 *                   type: number
 *                   example: 2.5
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 *       403:
 *         $ref: '#/components/responses/Forbidden'
 *       500:
 *         $ref: '#/components/responses/InternalError'
 *   patch:
 *     tags: [Admin]
 *     summary: Update platform settings
 *     security:
 *       - AdminApiKey: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               platformFeePercent:
 *                 type: number
 *                 minimum: 0
 *                 maximum: 100
 *                 example: 2.5
 *     responses:
 *       200:
 *         description: Settings updated
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 platformFeePercent:
 *                   type: number
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 *       403:
 *         $ref: '#/components/responses/Forbidden'
 *       500:
 *         $ref: '#/components/responses/InternalError'
 *
 * /api/admin/audit-logs:
 *   get:
 *     tags: [Admin]
 *     summary: Paginated audit log of all admin actions
 *     description: >-
 *       Returns the audit log of admin actions, including escrow state
 *       transitions. Each state transition entry records the actor, previous
 *       and new state, and the Stellar transaction hash.
 *     security:
 *       - AdminApiKey: []
 *       - AdminBearerAuth: []
 *     parameters:
 *       - name: action
 *         in: query
 *         description: Filter by audit action (e.g. escrow.state_transition)
 *         schema:
 *           type: string
 *           example: "escrow.state_transition"
 *       - $ref: '#/components/parameters/Page'
 *       - $ref: '#/components/parameters/Limit'
 *     responses:
 *       200:
 *         description: Paginated admin audit log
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

/**
 * Contract/regression check for the escrow state transition documentation.
 *
 * Asserts that the generated OpenAPI spec documents admin authorization and
 * audit-log assertions for escrow state transitions, and that the Stellar
 * signer/ledger semantics are described. This guards against regressions where
 * the authorization or audit requirements are dropped from the spec.
 *
 * @param {object} spec Parsed OpenAPI document (e.g. from swagger-jsdoc output).
 * @returns {{ ok: boolean, errors: string[] }}
 */
function assertEscrowTransitionContract(spec) {
  const errors = [];
  const paths = (spec && spec.paths) || {};

  const transitionPaths = [
    '/api/admin/disputes/{id}/resolve',
    '/api/admin/escrows/{id}/state',
  ];

  for (const pathKey of transitionPaths) {
    const pathItem = paths[pathKey];
    const post = pathItem && pathItem.post;
    if (!post) {
      errors.push(`Missing POST definition for ${pathKey}`);
      continue;
    }

    const security = Array.isArray(post.security) ? post.security : [];
    const hasAdminAuth = security.some(
      (entry) =>
        entry &&
        (Object.prototype.hasOwnProperty.call(entry, 'AdminApiKey') ||
          Object.prototype.hasOwnProperty.call(entry, 'AdminBearerAuth'))
    );
    if (!hasAdminAuth) {
      errors.push(`${pathKey} must declare AdminApiKey or AdminBearerAuth security`);
    }

    const description = String(post.description || '');
    if (!/admin authorization/i.test(description)) {
      errors.push(`${pathKey} description must state that admin authorization is required`);
    }
    if (!/audit log/i.test(description)) {
      errors.push(`${pathKey} description must state that an audit log entry is produced`);
    }
    if (!/stellar/i.test(description) || !/signer/i.test(description)) {
      errors.push(`${pathKey} description must document Stellar signer/ledger semantics`);
    }

    const responses = post.responses || {};
    for (const code of ['401', '403', '409']) {
      if (!responses[code]) {
        errors.push(`${pathKey} must document a ${code} response`);
      }
    }
  }

  return { ok: errors.length === 0, errors };
}

module.exports = { assertEscrowTransitionContract };
