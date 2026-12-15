import { describe, expect, it } from 'vitest';
import {
  INITIALIZE_SIGNED,
  REFUND_SIGNED,
  RETRIEVE_SIGNED,
  checkSignature,
  parseProbeArgs,
  yesNo,
} from '../../src/iyzico/probe-support.js';
import { parseIyzicoJson } from '../../src/iyzico/protocol.js';
import { SECRET, initialized, retrieved, sign } from './iyzico-support.js';

/** The sandbox probe after G4a-fix D: its own signature checks, --token, the y/n answers. */
describe('iyzico probe: signatures checked on their own', () => {
  const json = (value: string | object) =>
    parseIyzicoJson(typeof value === 'string' ? value : JSON.stringify(value));

  it('a retrieve: verified, wrong, absent, or not checked and why', () => {
    expect(checkSignature(json(retrieved()), SECRET, RETRIEVE_SIGNED)).toBe('verified');
    // An answer naming another order is still checked (the old probe called it verified).
    const other = retrieved({ conversationId: 'ORD-OTHER', basketId: 'ORD-OTHER' });
    expect(checkSignature(json(other), SECRET, RETRIEVE_SIGNED)).toBe('verified');
    expect(
      checkSignature(json(retrieved({ signature: 'f'.repeat(64) })), SECRET, RETRIEVE_SIGNED),
    ).toBe('wrong');
    expect(checkSignature(json(retrieved({ signature: null })), SECRET, RETRIEVE_SIGNED)).toBe(
      'absent',
    );
    expect(checkSignature(json({ status: 'success', signature: 5 }), SECRET, RETRIEVE_SIGNED)).toBe(
      'wrong',
    );
    expect(
      checkSignature(
        json({ status: 'success', price: 'abc', signature: 'f'.repeat(64) }),
        SECRET,
        RETRIEVE_SIGNED,
      ),
    ).toBe('not_checked(unreadable_price)');
    expect(checkSignature(null, SECRET, RETRIEVE_SIGNED)).toBe('not_checked(no_json_answer)');
  });

  it('an initialize and a refund', () => {
    expect(checkSignature(json(initialized()), SECRET, INITIALIZE_SIGNED)).toBe('verified');
    expect(checkSignature(json(initialized({ token: 'x' })), SECRET, INITIALIZE_SIGNED)).toBe(
      'wrong',
    );
    expect(checkSignature(json(initialized({ token: undefined })), SECRET, INITIALIZE_SIGNED)).toBe(
      'not_checked(unreadable_token)',
    );
    const refunded = {
      status: 'success',
      paymentId: '22483975',
      price: 0.1,
      currency: 'TRY',
      conversationId: 'probe-refund-1',
      signature: sign('22483975', '0.1', 'TRY', 'probe-refund-1'),
    };
    expect(checkSignature(json(refunded), SECRET, REFUND_SIGNED)).toBe('verified');
    expect(checkSignature(json({ ...refunded, price: 0.2 }), SECRET, REFUND_SIGNED)).toBe('wrong');
  });
});

describe('iyzico probe: arguments and answers', () => {
  it('--token retrieves only', () => {
    expect(parseProbeArgs(['--out', 'r.json', '--token', 'abc-123_X'])).toEqual({
      callback: 'https://example.com/odeme/probe',
      out: 'r.json',
      refund: false,
      noWait: false,
      token: 'abc-123_X',
    });
    for (const bad of [
      ['--out', 'r.json', '--token'],
      ['--out', 'r.json', '--token', 'a b'],
      ['--out', 'r.json', '--token', 'x'.repeat(129)],
      ['--out', 'r.json', '--token', 'abc', '--refund'],
    ])
      expect(parseProbeArgs(bad)).toHaveProperty('error');
  });

  it('records y/n, nothing else', () => {
    expect(yesNo(' Y ')).toBe('y');
    expect(yesNo('yes')).toBe('y');
    expect(yesNo('n')).toBe('n');
    expect(yesNo('No')).toBe('n');
    expect(yesNo('maybe')).toBeNull();
    expect(yesNo('')).toBeNull();
  });
});
