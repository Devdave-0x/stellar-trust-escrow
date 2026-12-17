/**
 * @openapi
 * /api/notifications/events:
 *   post:
 *     tags: [Notifications]
 *     summary: Dispatch an email notification event
 *     description: |
 *       Enqueues an email notification for the given event type.
 *       Supported event types:
 *       - `escrow.status_changed` — notifies parties when escrow status changes
 *       - `milestone.completed` — notifies client when a milestone is submitted
 *       - `dispute.raised` — notifies all parties when a dispute is opened
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [eventType, data]
 *             properties:
 *               eventType:
 *                 type: string
 *                 enum: [escrow.status_changed, milestone.completed, dispute.raised]
 *                 example: "milestone.completed"
 *               data:
 *                 type: object
 *                 required: [recipients]
 *                 properties:
 *                   recipients:
 *                     type: array
 *                     items:
 *                       type: string
 *                       format: email
 *                     example: ["user@example.com"]
 *                   escrowId:
 *                     type: string
 *                     example: "42"
 *                   dashboardUrl:
 *                     type: string
 *                     format: uri
 *           examples:
 *             milestoneCompleted:
 *               summary: Milestone completed notification
 *               value:
 *                 eventType: "milestone.completed"
 *                 data:
 *                   recipients: ["client@example.com"]
 *                   escrowId: "42"
 *                   milestoneTitle: "Initial Designs"
 *     responses:
 *       202:
 *         description: Notification enqueued
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *       400:
 *         description: Missing required fields or unsupported event type
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       500:
 *         $ref: '#/components/responses/InternalError'
 *
 * /api/notifications/refund-recovery:
 *   post:
 *     tags: [Notifications]
 *     summary: Request a refund recovery for an escrow
 *     description: |
 *       Initiates a refund recovery path for an escrow settlement flow.
 *
 *       - Signer checks are evaluated against the Stellar transaction envelope
 *         before any ledger submission is attempted.
 *       - Ledger submission, confirmation, and recovery states are observable
 *         (e.g. via the recovery status and queue endpoints); failed submissions
 *         are retained and never silently dropped.
 *       - Requests are idempotent when an `Idempotency-Key` header is supplied:
 *         replaying the same key with the same payload returns the original
 *         result (200), while reusing the key with a different payload is
 *         rejected (409).
 *     parameters:
 *       - name: Idempotency-Key
 *         in: header
 *         required: false
 *         description: |
 *           Optional client-generated idempotency key (UUID-like, max 128 chars).
 *           Replaying the same key with the same payload returns the original
 *           response; reusing the key with a different payload returns 409.
 *         schema:
 *           type: string
 *           maxLength: 128
 *           pattern: '^[A-Za-z0-9_-]{1,128}$'
 *         example: "3f1c2b7a-9d4e-4c8a-b2f6-1a2b3c4d5e6f"
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [escrowId, amount]
 *             properties:
 *               escrowId:
 *                 type: string
 *                 example: "42"
 *               amount:
 *                 type: string
 *                 description: Refund amount in stroops or asset units as a decimal string
 *                 example: "1000000"
 *               reason:
 *                 type: string
 *                 example: "Escrow cancelled before milestone delivery"
 *     responses:
 *       201:
 *         description: Refund recovery request created
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 recoveryId:
 *                   type: string
 *                 escrowId:
 *                   type: string
 *                 status:
 *                   type: string
 *                   enum: [pending, submitted, confirmed, failed]
 *                 createdAt:
 *                   type: string
 *                   format: date-time
 *       200:
 *         description: Replayed idempotent request (same key, same payload)
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 recoveryId:
 *                   type: string
 *                 escrowId:
 *                   type: string
 *                 status:
 *                   type: string
 *                   enum: [pending, submitted, confirmed, failed]
 *                 createdAt:
 *                   type: string
 *                   format: date-time
 *       409:
 *         description: Idempotency key reused with a different payload
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       422:
 *         description: Invalid input (e.g. missing or invalid escrowId or amount)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       503:
 *         description: Stellar ledger or notification dependency unavailable
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       500:
 *         $ref: '#/components/responses/InternalError'
 *
 * /api/notifications/unsubscribe:
 *   get:
 *     tags: [Notifications]
 *     summary: Unsubscribe from email notifications (link-based)
 *     description: Used by the unsubscribe link in emails. Returns an HTML confirmation page.
 *     parameters:
 *       - name: email
 *         in: query
 *         required: true
 *         schema:
 *           type: string
 *           format: email
 *       - name: token
 *         in: query
 *         required: true
 *         description: Unsubscribe token from the email link
 *         schema:
 *           type: string
 *       - name: reason
 *         in: query
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Unsubscribed — HTML confirmation page
 *         content:
 *           text/html:
 *             schema:
 *               type: string
 *       400:
 *         description: Missing email or token
 *         content:
 *           text/html:
 *             schema:
 *               type: string
 *   post:
 *     tags: [Notifications]
 *     summary: Unsubscribe from email notifications (API)
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [email, token]
 *             properties:
 *               email:
 *                 type: string
 *                 format: email
 *               token:
 *                 type: string
 *               reason:
 *                 type: string
 *     responses:
 *       200:
 *         description: Unsubscribed successfully
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 email:
 *                   type: string
 *                 unsubscribedAt:
 *                   type: string
 *                   format: date-time
 *       400:
 *         description: Missing email or token
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       500:
 *         $ref: '#/components/responses/InternalError'
 *
 * /api/notifications/subscribe:
 *   post:
 *     tags: [Notifications]
 *     summary: Re-subscribe to email notifications
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [email]
 *             properties:
 *               email:
 *                 type: string
 *                 format: email
 *                 example: "user@example.com"
 *     responses:
 *       200:
 *         description: Re-subscribed successfully
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 email:
 *                   type: string
 *                 unsubscribedAt:
 *                   type: string
 *                   nullable: true
 *       400:
 *         description: Missing email
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       500:
 *         $ref: '#/components/responses/InternalError'
 *
 * /api/notifications/queue:
 *   get:
 *     tags: [Notifications]
 *     summary: Get a snapshot of the email queue
 *     responses:
 *       200:
 *         description: Queue snapshot
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 pending:
 *                   type: integer
 *                 processing:
 *                   type: integer
 *                 failed:
 *                   type: integer
 *       500:
 *         $ref: '#/components/responses/InternalError'
 */
