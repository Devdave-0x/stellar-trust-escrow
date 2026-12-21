/**
 * Swagger / OpenAPI configuration for swagger-jsdoc.
 *
 * The full spec is assembled from:
 *  1. The `definition` object below (info, servers, tags, shared components).
 *  2. JSDoc @openapi annotations in the route files (apis glob).
 */

const swaggerDefinition = {
  openapi: '3.0.3',
  info: {
    title: 'Stellar Trust Escrow API',
    version: '1.0.0',
    description: `REST API for the StellarTrustEscrow platform — a decentralised escrow system built on the Stellar blockchain.

## Authentication

Most endpoints require a JWT Bearer token obtained via \`POST /api/auth/login\`.

\`\`\`
Authorization: Bearer <access_token>
\`\`\`

Access tokens expire in **15 minutes**. Use \`POST /api/auth/refresh\` with your refresh token to obtain a new one.

## Rate Limiting

| Scope | Window | Limit |
|---|---|---|
| All \`/api/*\` endpoints | 1 min | 60 req |
| \`GET /api/reputation/leaderboard\` | 1 min | 30 req |

Exceeding the limit returns \`429 Too Many Requests\`.

## Pagination

All collection endpoints return a standard envelope:

\`\`\`json
{
  "data": [...],
  "page": 1,
  "limit": 20,
  "total": 42,
  "totalPages": 3,
  "hasNextPage": true,
  "hasPreviousPage": false
}
\`\`\`

## Escrow Confirmation & Cache Invalidation

Escrow mutations that reach the Stellar ledger (submit, approve, release, dispute, cancel) are
confirmed against the transaction envelope before any cached state is updated.

Cache invalidation rules:

- **On ledger success** — the escrow detail cache entry (\`escrow:{id}\`), the escrow list cache
  (\`escrows:*\`), and any milestone status history cache for the escrow are invalidated
  immediately after confirmation.
- **On ledger rejection** — no cache entry is invalidated; the previously confirmed state is
  preserved and the rejection is returned to the caller.
- **On timeout / unknown outcome** — cache entries are marked stale rather than deleted, and the
  transaction is reported as \`pending\` so the client can retry confirmation without data loss.
- **On retry** — invalidation is idempotent; repeated confirmations for the same transaction hash
  do not produce duplicate side effects.

Signer checks are performed against the signers declared in the Stellar transaction envelope; a
mismatch is rejected before submission and never mutates cached state.

## Export Request Validation

\`GET /api/users/:address/export\` (and related export endpoints) validate the request before any
data is read:

- \`address\` must match \`^G[A-Z2-7]{55}$\`; invalid addresses return \`400\` with
  \`{ "error": "...", "code": "INVALID_ADDRESS" }\`.
- \`format\` must be one of \`json\`, \`csv\`; unsupported formats return \`400\` with
  \`code: "INVALID_EXPORT_FORMAT"\`.
- Optional date range parameters must be valid ISO-8601 timestamps and \`from <= to\`; otherwise
  \`400\` with \`code: "INVALID_DATE_RANGE"\`.

Failure responses:

| Status | Code | Meaning |
|---|---|---|
| 400 | \`INVALID_ADDRESS\` / \`INVALID_EXPORT_FORMAT\` / \`INVALID_DATE_RANGE\` | Request validation failed |
| 404 | \`USER_NOT_FOUND\` | No exportable data for the address |
| 503 | \`EXPORT_DEPENDENCY_UNAVAILABLE\` | Downstream dependency (DB / storage) failed; safe to retry |
| 504 | \`EXPORT_TIMEOUT\` | Export exceeded the configured timeout; safe to retry |

Dependency failures never return a partial or truncated export; the request fails atomically.

## Feature Flag Signer Authorization

Feature-flag write endpoints require an authorized signer:

- The caller's public key must be present in the signers of the Stellar transaction envelope
  associated with the request; unauthorized signers receive \`403\` with
  \`code: "SIGNER_NOT_AUTHORIZED"\`.
- Authorization checks are retried on transient ledger lookup failures (up to 3 attempts with
  exponential backoff). Exhausted retries return \`503\` with \`code: "SIGNER_LOOKUP_UNAVAILABLE"\`.
- Each attempt is bounded by a timeout (default 5s). A timeout returns \`504\` with
  \`code: "SIGNER_LOOKUP_TIMEOUT"\` and is safe to retry.
- Retries are idempotent: a flag update is applied at most once per request, and a retried
  request after a timeout reconciles against the ledger before writing.
`,
=======
    contact: {
      name: 'Stellar Trust Escrow',
      url: 'https://github.com/Stellar-Trust-Escrow/stellar-trust-escrow',
    },
    license: { name: 'MIT' },
  },
  servers: [
    { url: 'http://localhost:4000', description: 'Local development' },
    { url: 'https://api.stellartrustescrow.com', description: 'Production' },
  ],
  tags: [
    { name: 'Auth', description: 'Register, login, token refresh, logout' },
    { name: 'Escrows', description: 'Escrow lifecycle and milestone tracking' },
    { name: 'Users', description: 'User profiles, stats, and data export' },
    { name: 'Reputation', description: 'On-chain reputation scores and leaderboard' },
    { name: 'Disputes', description: 'Dispute listing and detail retrieval' },
    { name: 'Payments', description: 'Stripe-based fiat on-ramp and payment status' },
    { name: 'KYC', description: 'Know-Your-Customer verification via Sumsub' },
    { name: 'Events', description: 'Indexed Stellar contract events' },
    { name: 'Search', description: 'Full-text search over escrows via Elasticsearch' },
    {
      name: 'Notifications',
      description: 'Email notification dispatch and subscription management',
    },
    { name: 'Relayer', description: 'Meta-transaction relaying for gasless interactions' },
    {
      name: 'Audit',
      description: 'Admin-only audit log search and export (requires x-admin-api-key)',
    },
    {
      name: 'Admin',
      description: 'Platform administration — users, disputes, settings (requires x-admin-api-key)',
    },
    { name: 'Health', description: 'Liveness and readiness probes' },
  ],
  components: {
    securitySchemes: {
      BearerAuth: {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'JWT',
        description: 'JWT access token obtained from POST /api/auth/login',
      },
      AdminApiKey: {
        type: 'apiKey',
        in: 'header',
        name: 'x-admin-api-key',
        description: 'Admin API key set via ADMIN_API_KEY environment variable',
      },
    },
    parameters: {
      Page: {
        name: 'page',
        in: 'query',
        description: '1-based page number (values below 1 are normalised to 1)',
        schema: { type: 'integer', default: 1, minimum: 1 },
      },
      Limit: {
        name: 'limit',
        in: 'query',
        description: 'Page size — defaults to 20, capped at 100',
        schema: { type: 'integer', default: 20, minimum: 1, maximum: 100 },
      },
      StellarAddress: {
        name: 'address',
        in: 'path',
        required: true,
        description: 'Stellar public key (G…, 56 characters)',
        schema: { type: 'string', pattern: '^G[A-Z2-7]{55}$', example: 'GABC...XYZ' },
      },
    },
    schemas: {
      Error: {
        type: 'object',
        required: ['error'],
        properties: {
          error: { type: 'string', example: 'Resource not found' },
          code: { type: 'string', example: 'ESCROW_NOT_FOUND' },
        },
      },
      PaginatedResponse: {
        type: 'object',
        required: [
          'data',
          'page',
          'limit',
          'total',
          'totalPages',
          'hasNextPage',
          'hasPreviousPage',
        ],
        properties: {
          data: { type: 'array', items: {} },
          page: { type: 'integer', example: 1 },
          limit: { type: 'integer', example: 20 },
          total: { type: 'integer', example: 42 },
          totalPages: { type: 'integer', example: 3 },
          hasNextPage: { type: 'boolean', example: true },
          hasPreviousPage: { type: 'boolean', example: false },
        },
      },
      Milestone: {
        type: 'object',
        properties: {
          id: { type: 'integer', example: 0 },
          title: { type: 'string', example: 'Initial Designs' },
          amount: { type: 'string', example: '500000000', description: 'Amount in stroops' },
          status: {
            type: 'string',
            enum: ['Pending', 'Submitted', 'Approved', 'Disputed'],
            example: 'Approved',
          },
          submittedAt: { type: 'string', format: 'date-time', nullable: true },
          resolvedAt: { type: 'string', format: 'date-time', nullable: true },
          last_status_change: {
            type: 'object',
            nullable: true,
            properties: {
              fromStatus: { type: 'string', nullable: true, example: 'Submitted' },
              toStatus: { type: 'string', example: 'Approved' },
              changedBy: { type: 'string', example: 'GABC...XYZ' },
              reason: { type: 'string', nullable: true, example: 'Milestone released' },
              createdAt: { type: 'string', format: 'date-time' },
            },
          },
        },
      },
      MilestoneStatusHistoryEntry: {
        type: 'object',
        properties: {
          id: { type: 'string', example: '1' },
          milestoneId: { type: 'integer', example: 5 },
          escrowId: { type: 'string', example: '1' },
          fromStatus: { type: 'string', nullable: true, example: 'Submitted' },
          toStatus: { type: 'string', example: 'Approved' },
          changedBy: { type: 'string', example: 'GABC...XYZ' },
          reason: { type: 'string', nullable: true, example: 'Milestone released' },
          createdAt: { type: 'string', format: 'date-time' },
        },
      },
      Escrow: {
        type: 'object',
        properties: {
          id: { type: 'integer', example: 1 },
          clientAddress: { type: 'string', example: 'GABC...XYZ' },
          freelancerAddress: { type: 'string', example: 'GXYZ...ABC' },
          arbiterAddress: { type: 'string', nullable: true, example: null },
          tokenAddress: { type: 'string', example: 'USDC_CONTRACT' },
          totalAmount: { type: 'string', example: '2000000000', description: 'Total in stroops' },
          remainingBalance: { type: 'string', example: '1500000000' },
          status: {
            type: 'string',
            enum: ['Active', 'Completed', 'Disputed', 'Cancelled'],
            example: 'Active',
          },
          briefHash: { type: 'string', nullable: true, example: 'QmIPFSHash...' },
          deadline: { type: 'string', format: 'date-time', nullable: true },
          createdAt: { type: 'string', format: 'date-time', example: '2025-03-01T00:00:00Z' },
          milestones: { type: 'array', items: { $ref: '#/components/schemas/Milestone' } },
        },
      },
      ReputationRecord: {
        type: 'object',
        properties: {
          address: { type: 'string', example: 'GABC...XYZ' },
          totalScore: { type: 'number', example: 95.5 },
          completedEscrows: { type: 'integer', example: 12 },
          disputedEscrows: { type: 'integer', example: 1 },
          disputesWon: { type: 'integer', example: 1 },
          updatedAt: { type: 'string', format: 'date-time' },
        },
      },
      Tokens: {
        type: 'object',
        properties: {
          accessToken: { type: 'string', example: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...' },
          refreshToken: { type: 'string', example: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...' },
        },
      },
    },
    responses: {
      Unauthorized: {
        description: 'Missing or invalid JWT token',
        content: {
          'application/json': {
            schema: { $ref: '#/components/schemas/Error' },
            example: { error: 'Access denied. No token provided.' },
          },
        },
      },
      Forbidden: {
        description: 'Insufficient permissions',
        content: {
          'application/json': {
            schema: { $ref: '#/components/schemas/Error' },
            example: { error: 'Forbidden' },
          },
        },
      },
      NotFound: {
        description: 'Resource not found',
        content: {
          'application/json': {
            schema: { $ref: '#/components/schemas/Error' },
            example: { error: 'Not found' },
          },
        },
      },
      TooManyRequests: {
        description: 'Rate limit exceeded',
        content: {
          'application/json': {
            schema: { $ref: '#/components/schemas/Error' },
            example: {
              error: 'Too many API requests, please slow down and try again in a minute.',
              code: 'RATE_LIMIT_EXCEEDED',
            },
          },
        },
      },
      BadRequest: {
        description: 'Request validation failed (invalid address, format, or date range)',
        content: {
          'application/json': {
            schema: { $ref: '#/components/schemas/Error' },
            example: { error: 'Invalid Stellar address', code: 'INVALID_ADDRESS' },
          },
        },
      },
      ServiceUnavailable: {
        description:
          'A downstream dependency (ledger, database, or storage) is unavailable; the request is safe to retry',
        content: {
          'application/json': {
            schema: { $ref: '#/components/schemas/Error' },
            example: {
              error: 'Export dependency unavailable',
              code: 'EXPORT_DEPENDENCY_UNAVAILABLE',
            },
          },
        },
      },
      GatewayTimeout: {
        description:
          'The ledger or dependency lookup exceeded its timeout; the request is safe to retry',
        content: {
          'application/json': {
            schema: { $ref: '#/components/schemas/Error' },
            example: { error: 'Signer lookup timed out', code: 'SIGNER_LOOKUP_TIMEOUT' },
          },
        },
      },
      InternalError: {
        description: 'Unexpected server error',
        content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
      },
    },
  },
};

export const swaggerOptions = {
  definition: swaggerDefinition,
  apis: ['./api/routes/*.js', './api/docs/paths/*.js'],
};

export default swaggerDefinition;
