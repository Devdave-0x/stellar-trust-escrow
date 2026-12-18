import { jest } from '@jest/globals';

const prismaMock = {
  tenant: {
    findUnique: jest.fn(),
    findFirst: jest.fn(),
  },
};

jest.unstable_mockModule('../lib/prisma.js', () => ({ default: prismaMock }));

const { createResolveTenant } = await import('../api/middleware/resolveTenant.js');
const {
  attachTenantPagination,
  createTenantMiddleware,
} = await import('../api/middleware/tenant.js');

function response() {
  return {
    statusCode: 200,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
    setHeader: jest.fn(),
    locals: {},
  };
}

beforeEach(() => jest.clearAllMocks());

describe('resolveTenant retry and signer boundary', () => {
  it('retries a transient lookup once and resolves the tenant', async () => {
    const database = {
      tenant: {
        findUnique: jest
          .fn()
          .mockRejectedValueOnce({ code: 'P1001', name: 'PrismaClientInitializationError' })
          .mockResolvedValueOnce({ id: 7, slug: 'acme' }),
      },
    };
    const middleware = createResolveTenant({ database, timeoutMs: 50, logger: { warn: jest.fn() } });
    const req = { headers: { 'x-tenant-id': '7' } };
    const res = response();
    const next = jest.fn();

    await middleware(req, res, next);

    expect(database.tenant.findUnique).toHaveBeenCalledTimes(2);
    expect(req.tenant).toEqual({ id: 7, slug: 'acme' });
    expect(next).toHaveBeenCalledTimes(1);
  });

  it('rejects a header tenant that conflicts with authenticated tenant scope', async () => {
    const middleware = createResolveTenant({ database: prismaMock });
    const req = { headers: { 'x-tenant-id': '2' }, user: { tenantId: '1' } };
    const res = response();

    await middleware(req, res, jest.fn());

    expect(res.statusCode).toBe(403);
    expect(res.body.code).toBe('TENANT_CONTEXT_CONFLICT');
    expect(prismaMock.tenant.findUnique).not.toHaveBeenCalled();
  });
});

describe('tenant middleware pagination and idempotency', () => {
  it('rejects an unbounded list limit before tenant lookup', () => {
    const req = { query: { limit: '101' } };
    const res = response();

    expect(attachTenantPagination(req, res)).toBe(false);
    expect(res.statusCode).toBe(400);
    expect(res.body.code).toBe('TENANT_PAGINATION_INVALID');
  });

  it('does not resolve the same active tenant twice in one request', async () => {
    const database = {
      tenant: {
        findFirst: jest.fn().mockResolvedValue({ id: 'tenant-1', slug: 'acme', status: 'active' }),
      },
    };
    const middleware = createTenantMiddleware({ database, logger: { debug: jest.fn(), warn: jest.fn(), error: jest.fn() } });
    const req = { headers: { 'x-tenant-slug': 'acme' }, query: {} };
    const first = response();
    const second = response();

    await middleware(req, first, jest.fn());
    await middleware(req, second, jest.fn());

    expect(database.tenant.findFirst).toHaveBeenCalledTimes(1);
  });
});
