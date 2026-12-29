import { describe, expect, it } from 'bun:test';
import { BankCommunicationError } from '@davidvornholt/lib-fints';
import { callFailure } from './errors';

const refused = () =>
  Object.assign(new Error('Unable to connect'), { code: 'ECONNREFUSED' });

describe('callFailure', () => {
  it('counts a refused connection as never reaching the bank', () => {
    const failure = callFailure('Balance request failed', refused());
    expect(failure._tag).toBe('BankUnreachableError');
    expect(failure.message).toContain('Check KONTOR_FINTS_URL');
  });

  // The transfer steps throw lib-fints's own error, with the connection's
  // error as its cause.
  it('counts a refused connection behind a transfer step the same', () => {
    const thrown = new BankCommunicationError('Unable to connect', {
      cause: refused(),
    });
    expect(callFailure('Transfer failed', thrown)._tag).toBe(
      'BankUnreachableError',
    );
  });

  it('counts any other failure of the exchange as unclear', () => {
    const thrown = new BankCommunicationError(
      'Request failed with status code 503',
    );
    expect(callFailure('Transfer failed', thrown)._tag).toBe('BankCallError');
  });
});
