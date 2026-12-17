import { describe, expect, it, jest } from '@jest/globals';

import {
  evaluatePasswordStrength,
  validatePasswordStrength,
} from '../../api/middleware/passwordStrength.js';

function response() {
  return { status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() };
}

describe('password strength middleware', () => {
  it('returns the same result for repeated recovery input without retaining it', () => {
    const password = 'SafePassword1!';
    expect(evaluatePasswordStrength(password)).toEqual(evaluatePasswordStrength(password));
    expect(evaluatePasswordStrength(password).valid).toBe(true);
  });

  it('returns the existing structured 400 response for a non-string body value', () => {
    const res = response();
    const next = jest.fn();
    validatePasswordStrength()({ body: { password: { unexpected: true } } }, res, next);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ error: 'Password does not meet strength requirements' }),
    );
    expect(next).not.toHaveBeenCalled();
  });
});
