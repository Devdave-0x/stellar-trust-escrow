/**
 * @openapi
 * /api/disputes:
 *   get:
 *     tags: [Disputes]
 *     summary: List all disputes (paginated)
 *     parameters:
 *       - name: page
 *         in: query
 *         required: false
 *         description: Page number to fetch (1-based). Values below 1 are rejected with 400.
 *         schema:
 *           type: integer
 *           minimum: 1
 *           default: 1
 *           example: 1
 *       - name: limit
 *         in: query
 *         required: false
 *         description: Maximum number of disputes per page. Values below 1 or above 100 are rejected with 400.
 *         schema:
 *           type: integer
 *           minimum: 1
 *           maximum: 100
 *           default: 20
 *           example: 20
 *     responses:
 *       200:
 *         description: Paginated list of disputed escrows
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
 *                 - id: 5
 *                   status: "Disputed"
 *                   clientAddress: "GABC...XYZ"
 *                   freelancerAddress: "GXYZ...ABC"
 *                   totalAmount: "3000000000"
 *               page: 1
 *               limit: 20
 *               total: 3
 *               totalPages: 1
 *               hasNextPage: false
 *               hasPreviousPage: false
 *       400:
 *         description: Invalid pagination input (e.g. page < 1, limit < 1, limit > 100, or non-integer values)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *             example:
 *               error: "Invalid pagination parameters"
 *               message: "limit must be an integer between 1 and 100"
 *               statusCode: 400
 *       429:
 *         $ref: '#/components/responses/TooManyRequests'
 *       500:
 *         $ref: '#/components/responses/InternalError'
 *
 * /api/disputes/{escrowId}:
 *   get:
 *     tags: [Disputes]
 *     summary: Get dispute details for a specific escrow
 *     parameters:
 *       - name: escrowId
 *         in: path
 *         required: true
 *         description: Escrow ID
 *         schema:
 *           type: integer
 *           example: 5
 *     responses:
 *       200:
 *         description: Dispute details
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Escrow'
 *       404:
 *         $ref: '#/components/responses/NotFound'
 *       429:
 *         $ref: '#/components/responses/TooManyRequests'
 *       500:
 *         $ref: '#/components/responses/InternalError'
 */
