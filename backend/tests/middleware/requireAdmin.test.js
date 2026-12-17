import { beforeEach, describe, expect, it, jest } from '@jest/globals';

process.env.ADMIN_API_KEY = 'test-admin-key';
const { default: requireAdmin, parseAdminPagination } = await import(
  '../../api/middleware/requireAdmin.js'
);

function response() {
  return { status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() };
}

describe('requireAdmin', () => {
  beforeEach(() => jest.clearAllMocks());

  it('authorizes an admin and caps pagination values', () => {
    const req = {
      user: { address: 'GADMIN', roles: ['Admin'] },
      query: { page: '9999999', limit: '9999999' },
      headers: {},
    };
    const next = jest.fn();
    requireAdmin(req, response(), next);

    expect(next).toHaveBeenCalled();
    expect(req.adminPagination).toEqual({ page: 10_000, limit: 100 });
    expect(req.adminAuthorization).toEqual({ method: 'jwt', subject: 'GADMIN' });
  });

  it('rejects malformed pagination values to safe defaults', () => {
    expect(parseAdminPagination({ page: '-1', limit: '25.5' })).toEqual({ page: 1, limit: 25 });
  });

  it('rejects a non-admin without leaking authorization details', () => {
    const res = response();
    requireAdmin({ user: { roles: ['Client'] }, query: {}, headers: {} }, res, jest.fn());
    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith({ error: 'Forbidden: Admin access required.' });
  });
});
