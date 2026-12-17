import { describe, expect, it, jest } from '@jest/globals';

const log = { error: jest.fn(), info: jest.fn() };
jest.unstable_mockModule('../../config/logger.js', () => ({
  getLogger: () => log,
  requestContext: { run: (_context, callback) => callback() },
}));

const { requestErrorEnvelope, standardErrorEnvelope } = await import(
  '../../api/middleware/requestLogger.js'
);

function response() {
  return {
    headersSent: false,
    status: jest.fn().mockReturnThis(),
    json: jest.fn().mockReturnThis(),
  };
}

describe('request logger error envelope', () => {
  it('returns an observable, stable envelope without exposing unexpected error details', () => {
    const req = { id: 'request-1', correlationId: 'correlation-1' };
    const res = response();

    requestErrorEnvelope(new Error('database password=secret'), req, res, jest.fn());

    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith(
      standardErrorEnvelope('INTERNAL_ERROR', 'Internal server error', 'request-1'),
    );
    expect(log.error).toHaveBeenCalledWith(expect.objectContaining({ requestId: 'request-1' }));
  });

  it('preserves a known client error and its stable code', () => {
    const res = response();
    requestErrorEnvelope(
      { statusCode: 409, code: 'SETTLEMENT_PENDING', message: 'Await ledger confirmation' },
      { id: 'request-2', correlationId: 'correlation-2' },
      res,
      jest.fn(),
    );

    expect(res.status).toHaveBeenCalledWith(409);
    expect(res.json).toHaveBeenCalledWith(
      standardErrorEnvelope('SETTLEMENT_PENDING', 'Await ledger confirmation', 'request-2'),
    );
  });
});
