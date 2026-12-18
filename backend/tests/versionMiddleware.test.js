import { jest } from '@jest/globals';
import { EventEmitter } from 'node:events';
import { versioning } from '../api/middleware/version.js';
import { apiVersionRequestsTotal } from '../lib/metrics.js';

function response(statusCode) {
  const res = new EventEmitter();
  res.statusCode = statusCode;
  res.setHeader = jest.fn();
  return res;
}

describe('versioning middleware', () => {
  afterEach(() => jest.restoreAllMocks());

  it('sets the negotiated version and records the final response status class', () => {
    const req = { id: 'request-1' };
    const res = response(503);
    const next = jest.fn();
    const metric = jest.spyOn(apiVersionRequestsTotal, 'inc');

    versioning('v1')(req, res, next);
    res.emit('finish');

    expect(req.apiVersion).toBe('v1');
    expect(res.setHeader).toHaveBeenCalledWith('X-API-Version', 'v1');
    expect(metric).toHaveBeenCalledWith({ api_version: 'v1', status_class: '5xx' });
    expect(next).toHaveBeenCalledTimes(1);
  });
});
