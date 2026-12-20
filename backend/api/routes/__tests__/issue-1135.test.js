const { assertSignerForEnvelope, recordLedgerState, LEDGER_FLOW_STATES } = require('../exampleDeprecatedRoute.js');

describe('transaction confirmation path (#1135)', () => {
  test('rejects a signer absent from the envelope', () => {
    expect(() => assertSignerForEnvelope({ signatures: [{ hint: Buffer.from('aa', 'hex') }] }, { hint: 'bb' })).toThrow(/signer_not_in_envelope/);
  });
  test('records submission, confirmation, rejection and retry', () => {
    expect(LEDGER_FLOW_STATES).toEqual(['submitted', 'confirmed', 'rejected', 'retrying']);
    expect(recordLedgerState('submitted', { hash: 'x' }).state).toBe('submitted');
  });
});
