import express from 'express';
import request from 'supertest';

import { paginationQueryRules, validate } from '../../api/middleware/validation.js';

function appWithPagination() {
  const app = express();
  app.get('/items', validate(paginationQueryRules()), (_req, res) => res.json({ ok: true }));
  return app;
}

describe('paginationQueryRules', () => {
  it('accepts the documented page and limit boundaries', async () => {
    await request(appWithPagination()).get('/items?page=1&limit=100').expect(200);
  });

  it('rejects a page beyond the bounded database offset range', async () => {
    const response = await request(appWithPagination()).get('/items?page=1000001').expect(400);
    expect(response.body.details).toEqual(expect.arrayContaining([
      expect.objectContaining({ field: 'page' }),
    ]));
  });

  it('rejects a response size over the hard upper bound', async () => {
    const response = await request(appWithPagination()).get('/items?limit=101').expect(400);
    expect(response.body.details).toEqual(expect.arrayContaining([
      expect.objectContaining({ field: 'limit' }),
    ]));
  });
});
