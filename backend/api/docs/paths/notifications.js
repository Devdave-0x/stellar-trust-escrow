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
 *               properties:
 *                 queued:
 *                   type: boolean
 *                 ledger:
 *                   type: object
 *                   description: |
 *                     Stellar ledger lifecycle for the escrow transaction backing
 *                     this notification. Signer checks are aligned with the
 *                     transaction envelope; rejected transactions are surfaced
 *                     for retry rather than silently dropped.
 *                   properties:
 *                     status:
 *                       type: string
 *                       enum: [submitted, confirmed, rejected, retry_pending]
 *                     txHash:
 *                       type: string
 *                       nullable: true
 *                     attempts:
 *                       type: integer
 *                       minimum: 0
 *       400:
 *         description: Missing required fields or unsupported event type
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
 *     description: |
 *       Returns a paginated snapshot of the email notification queue.
 *       Pagination is bounded: `page` starts at 1 and `limit` is capped at 100
 *       to prevent unbounded scans of the queue.
 *
 *       Observability: each queued notification carries the Stellar ledger
 *       lifecycle state of the escrow transaction it was derived from
 *       (`submitted`, `confirmed`, `rejected`, `retry_pending`). Signer checks
 *       are aligned with the Stellar transaction envelope, so a notification is
 *       only dispatched once the envelope's signer set has been validated.
 *     parameters:
 *       - name: page
 *         in: query
 *         required: false
 *         description: 1-based page number. Values below 1 are rejected with 400.
 *         schema:
 *           type: integer
 *           minimum: 1
 *           default: 1
 *       - name: limit
 *         in: query
 *         required: false
 *         description: Maximum number of queue entries per page. Values above 100 are rejected with 400.
 *         schema:
 *           type: integer
 *           minimum: 1
 *           maximum: 100
 *           default: 20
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
 *                 page:
 *                   type: integer
 *                   minimum: 1
 *                   default: 1
 *                 limit:
 *                   type: integer
 *                   minimum: 1
 *                   maximum: 100
 *                   default: 20
 *                 total:
 *                   type: integer
 *                   description: Total number of queue entries matching the snapshot
 *                 ledger:
 *                   type: object
 *                   description: Stellar ledger observability for the queue snapshot
 *                   properties:
 *                     submitted:
 *                       type: integer
 *                       description: Notifications whose ledger transaction was submitted
 *                     confirmed:
 *                       type: integer
 *                       description: Notifications whose ledger transaction was confirmed
 *                     rejected:
 *                       type: integer
 *                       description: Notifications whose ledger transaction was rejected
 *                     retryPending:
 *                       type: integer
 *                       description: Notifications awaiting a ledger retry
 *       400:
 *         description: Invalid pagination input (page < 1 or limit outside 1..100)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       500:
 *         $ref: '#/components/responses/InternalError'
 *
 * Regression check (pagination bounds and error contract):
 * - GET /api/notifications/queue?page=0 -> 400 with Error envelope
 * - GET /api/notifications/queue?limit=0 -> 400 with Error envelope
 * - GET /api/notifications/queue?limit=101 -> 400 with Error envelope
 * - GET /api/notifications/queue (no params) -> 200 with page=1, limit=20
 * - GET /api/notifications/queue?page=2&limit=100 -> 200 with page=2, limit=100
 * - Dependency failure on the queue store -> 500 with Error envelope (no silent data loss)
 */
