import { describe, expect, it, jest } from '@jest/globals';

jest.unstable_mockModule('../../config/logger.js', () => ({
  createModuleLogger: () => ({ info: jest.fn(), warn: jest.fn() }),
}));

const { default: requireUser, REQUIRE_USER_RETRY_POLICY } =
  await import('../../api/middleware/requireUser.js');

const ADDRESS = `G${'A'.repeat(55)}`;

function response() {
  const res = { status: jest.fn(), json: jest.fn() };
  res.status.mockReturnValue(res);
  return res;
}

describe('requireUser', () => {
  it('records a structured accepted metric for a valid Stellar address', () => {
    const increment = jest.fn();
    const req = { headers: { 'x-user-address': ADDRESS }, method: 'POST', metrics: { increment } };
    const res = response();
    const next = jest.fn();

    requireUser(req, res, next);

    expect(req.userAddress).toBe(ADDRESS);
    expect(next).toHaveBeenCalledTimes(1);
    expect(increment).toHaveBeenCalledWith('escrow_user_identity_checks_total', {
      outcome: 'accepted',
      method: 'POST',
    });
  });

  it('rejects a missing address with a non-retryable stable error code', () => {
    const res = response();
    requireUser({ headers: {}, method: 'GET' }, res, jest.fn());

    expect(res.status).toHaveBeenCalledWith(401);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
      code: 'USER_ADDRESS_REQUIRED',
      retryable: false,
    }));
  });

  it('rejects a non-string address header without invoking the next middleware', () => {
    const res = response();
    const next = jest.fn();
    requireUser({ headers: { 'x-user-address': [ADDRESS] }, method: 'GET' }, res, next);

    expect(res.status).toHaveBeenCalledWith(401);
    expect(next).not.toHaveBeenCalled();
    expect(REQUIRE_USER_RETRY_POLICY).toEqual({ retries: 0, timeoutMs: 0, retryable: false });
  });
});
