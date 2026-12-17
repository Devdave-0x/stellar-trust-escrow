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
import { idempotencyMiddleware } from '../middleware/idempotency.js';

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
 * Document the Idempotency-Key contract on the served OpenAPI spec.
 *
 * Escrow refund recovery retries may be replayed by clients after a
 * network timeout or an unconfirmed Stellar ledger submission. Callers
 * should send an `Idempotency-Key` header so duplicate requests are
 * deduplicated and the original ledger outcome (success, rejection, or
 * retryable failure) is returned instead of re-submitting a transaction.
 */
function withIdempotencyContract(spec) {
  if (!spec || typeof spec !== 'object') return spec;

  const components = (spec.components = spec.components || {});
  const parameters = (components.parameters = components.parameters || {});
  parameters.IdempotencyKey = {
    name: 'Idempotency-Key',
    in: 'header',
    required: false,
    description:
      'Client-generated key used to deduplicate retried escrow requests ' +
      '(e.g. refund recovery). Replays return the original response, ' +
      'including Stellar ledger success/rejection/retry outcomes.',
    schema: { type: 'string', minLength: 1, maxLength: 255 },
  };

  const responses = (components.responses = components.responses || {});
  responses.IdempotencyConflict = {
    description:
      'The Idempotency-Key was reused with a different request payload.',
    content: {
      'application/json': {
        schema: {
          type: 'object',
          properties: {
            success: { type: 'boolean', example: false },
            error: {
              type: 'object',
              properties: {
                code: { type: 'string', example: 'IDEMPOTENCY_CONFLICT' },
                message: { type: 'string' },
              },
            },
          },
        },
      },
    },
  };

  return spec;
}

const documentedSpec = withIdempotencyContract(swaggerSpec);

/**
 * Standard error envelope used when docs dependencies fail.
 * @param {string} code
 * @param {string} message
 */
function sendError(res, status, code, message) {
  res.status(status).json({
    success: false,
    error: { code, message },
  });
}

/**
 * Attach Swagger UI and JSON spec endpoints to an Express app.
 * @param {import('express').Application} app
 */
export function setupSwagger(app) {
  // Serve raw OpenAPI JSON spec (idempotent: safe to retry)
  app.get(
    '/api/docs/json',
    idempotencyMiddleware({ scope: 'swagger-docs-json' }),
    (_req, res) => {
      if (!documentedSpec) {
        return sendError(
          res,
          503,
          'SWAGGER_SPEC_UNAVAILABLE',
          'OpenAPI specification is not available',
        );
      }
      res.setHeader('Content-Type', 'application/json');
      res.send(documentedSpec);
    },
  );

  // Serve interactive Swagger UI
  app.use(
    '/api/docs',
    idempotencyMiddleware({ scope: 'swagger-docs-ui' }),
    swaggerUi.serve,
    swaggerUi.setup(documentedSpec, {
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

export { swaggerSpec, documentedSpec, withIdempotencyContract };
