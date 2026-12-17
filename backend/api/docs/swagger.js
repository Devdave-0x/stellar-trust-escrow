/**
 * Swagger UI setup for the Stellar Trust Escrow API.
 *
 * Mounts:
 *   GET /api/docs       — Swagger UI (interactive)
 *   GET /api/docs/json  — Raw OpenAPI JSON spec
 */

import swaggerJsdoc from 'swagger-jsdoc';
import swaggerUi from 'swagger-ui-express';
import { swaggerOptions } from './swaggerConfig.js';
import { fileURLToPath } from 'url';
import path from 'path';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Resolve api glob relative to the backend root (two levels up from this file)
const backendRoot = path.resolve(__dirname, '..', '..');

const resolvedOptions = {
  ...swaggerOptions,
  apis: [
    path.join(backendRoot, 'api', 'routes', '*.js'),
    path.join(backendRoot, 'api', 'docs', 'paths', '*.js'),
  ],
};

const swaggerSpec = swaggerJsdoc(resolvedOptions);

/**
 * Shared pagination query parameters used by list endpoints (e.g. MFA list, #1042).
 * `limit` is bounded server-side; values above the maximum are rejected with the
 * standard error envelope rather than silently truncated.
 */
const paginationParameters = [
  {
    name: 'page',
    in: 'query',
    required: false,
    description: '1-based page number. Defaults to 1.',
    schema: { type: 'integer', minimum: 1, default: 1 },
  },
  {
    name: 'limit',
    in: 'query',
    required: false,
    description:
      'Maximum number of records per page. Must be between 1 and 100 (upper bound enforced by the API).',
    schema: { type: 'integer', minimum: 1, maximum: 100, default: 20 },
  },
];

/**
 * Standard error envelope returned by all API error paths, including the payment
 * ledger observability path (#1048). Every failure — validation, authorization,
 * Stellar ledger rejection, or dependency failure — is returned in this shape.
 */
const standardErrorEnvelope = {
  type: 'object',
  required: ['success', 'error'],
  properties: {
    success: { type: 'boolean', example: false },
    error: {
      type: 'object',
      required: ['code', 'message'],
      properties: {
        code: {
          type: 'string',
          description: 'Machine-readable error code (e.g. VALIDATION_ERROR, LEDGER_REJECTED, DEPENDENCY_FAILURE).',
          example: 'LEDGER_REJECTED',
        },
        message: { type: 'string', example: 'Transaction rejected by the Stellar ledger.' },
        details: {
          type: 'object',
          description: 'Optional structured context (field errors, ledger result codes, retry hints).',
          additionalProperties: true,
        },
      },
    },
  },
};

/**
 * Audit assertion metadata attached to ownership state transitions (#1046).
 * Each transition records the acting signer, the Stellar transaction hash, and
 * the resulting state so the change is observable and verifiable.
 */
const ownershipTransitionAuditSchema = {
  type: 'object',
  required: ['fromState', 'toState', 'actor', 'transactionHash', 'timestamp'],
  properties: {
    fromState: { type: 'string', example: 'PENDING' },
    toState: { type: 'string', example: 'ACTIVE' },
    actor: { type: 'string', description: 'Signer public key authorized for the transition.', example: 'GABC...XYZ' },
    transactionHash: { type: 'string', description: 'Stellar transaction hash confirming the transition.' },
    timestamp: { type: 'string', format: 'date-time' },
  },
};

/**
 * Cache invalidation rules for the payment confirmation path (#1047).
 * Documented so clients know which cached resources are refreshed after a
 * confirmed Stellar transaction.
 */
const paymentConfirmationCacheRules = {
  summary: 'Cache invalidation on payment confirmation',
  description: [
    'When a payment transaction is confirmed on the Stellar ledger, the API invalidates:',
    '- `escrow:{escrowId}` — escrow balance and status cache entries.',
    '- `payment:{paymentId}` — individual payment record cache entries.',
    '- `escrow:{escrowId}:payments` — paginated payment list caches for the escrow.',
    '',
    'Invalidation occurs only after ledger confirmation (not on submission). If the',
    'ledger rejects the transaction, no cache entries are invalidated. On transient',
    'ledger failures the confirmation is retried and caches are invalidated once the',
    'retry succeeds.',
  ].join('\n'),
};

// Attach the shared contract components so path definitions can reference them.
swaggerSpec.components = swaggerSpec.components || {};
swaggerSpec.components.schemas = swaggerSpec.components.schemas || {};
swaggerSpec.components.schemas.StandardErrorEnvelope = standardErrorEnvelope;
swaggerSpec.components.schemas.OwnershipTransitionAudit = ownershipTransitionAuditSchema;
swaggerSpec.components.parameters = swaggerSpec.components.parameters || {};
swaggerSpec.components.parameters.Page = paginationParameters[0];
swaggerSpec.components.parameters.Limit = paginationParameters[1];
swaggerSpec.components['x-cache-invalidation-rules'] = paymentConfirmationCacheRules;

/**
 * Attach Swagger UI and JSON spec endpoints to an Express app.
 * @param {import('express').Application} app
 */
export function setupSwagger(app) {
  // Serve raw OpenAPI JSON spec
  app.get('/api/docs/json', (_req, res) => {
    res.setHeader('Content-Type', 'application/json');
    res.send(swaggerSpec);
  });

  // Serve interactive Swagger UI
  app.use(
    '/api/docs',
    swaggerUi.serve,
    swaggerUi.setup(swaggerSpec, {
      customSiteTitle: 'Stellar Trust Escrow API Docs',
      customCss: '.swagger-ui .topbar { background-color: #1a1a2e; }',
      swaggerOptions: {
        persistAuthorization: true,
        displayRequestDuration: true,
        filter: true,
        tryItOutEnabled: true,
      },
    }),
  );

  console.log('[Swagger] API docs available at /api/docs');
}

export { swaggerSpec };
