import { describe, expect, it } from 'vitest';
import {
  HOOK_BODY_LIMIT,
  HOOK_PROFILES,
  SIMULATOR_HOOK_PROFILE,
  credentialFingerprint,
  encodeEnvelope,
  envelopeDigest,
  hookProfile,
} from '../../src/index.js';
import { constantTimeEqual, decodeEnvelope, hmacHex, verifyHmacHex } from '../../src/service.js';

describe('signatures', () => {
  it('verifies HMAC-SHA-256 signatures exactly, in either hex case', () => {
    const signature = hmacHex('secret', 'body');
    expect(signature).toMatch(/^[0-9a-f]{64}$/);
    expect(verifyHmacHex('secret', 'body', signature)).toBe(true);
    expect(verifyHmacHex('secret', 'body', signature.toUpperCase())).toBe(true);
    expect(verifyHmacHex('secret', 'body!', signature)).toBe(false);
    expect(verifyHmacHex('Secret', 'body', signature)).toBe(false);
    expect(verifyHmacHex('secret', 'body', signature.slice(0, 63))).toBe(false);
    expect(verifyHmacHex('secret', 'body', '')).toBe(false);
  });

  it('compares in constant time over hashes, whatever the lengths', () => {
    expect(constantTimeEqual('abc', 'abc')).toBe(true);
    expect(constantTimeEqual('abc', 'abd')).toBe(false);
    expect(constantTimeEqual('abc', 'abcd')).toBe(false);
    expect(constantTimeEqual(Buffer.from('x'), 'x')).toBe(true);
  });
});

describe('credential fingerprint', () => {
  it('fits the stored format, is stable, and changes with any input', () => {
    const credential = Buffer.from('{"merchantId":"a","secret":"b"}');
    const fp = credentialFingerprint('t', 'SIMULATOR', 'TEST', credential);
    expect(fp).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
    expect(fp).toHaveLength(22);
    expect(credentialFingerprint('t', 'SIMULATOR', 'TEST', credential)).toBe(fp);
    expect(credentialFingerprint('u', 'SIMULATOR', 'TEST', credential)).not.toBe(fp);
    expect(credentialFingerprint('t', 'SIMULATOR', 'LIVE', credential)).not.toBe(fp);
    expect(credentialFingerprint('t', 'SIMULATOR', 'TEST', Buffer.from('x'))).not.toBe(fp);
    expect(fp).not.toContain('secret');
  });
});

describe('hook envelopes', () => {
  const profile = SIMULATOR_HOOK_PROFILE;

  it('keeps only the profile headers and the exact body bytes', () => {
    const body = Buffer.from([0, 1, 2, 255, 10, 13]);
    const envelope = encodeEnvelope(
      profile,
      { 'x-sim-signature': 'abc', cookie: 'nope', authorization: 'nope' },
      body,
    );
    const decoded = decodeEnvelope(envelope);
    expect(decoded?.headers).toEqual({ 'x-sim-signature': 'abc' });
    expect(decoded?.body.equals(body)).toBe(true);
    expect(decodeEnvelope(encodeEnvelope(profile, {}, body))?.headers).toEqual({});
    expect(decodeEnvelope(Buffer.from([9, 0]))).toBeNull();
    expect(decodeEnvelope(Buffer.from([1, 1, 0]))).toBeNull();
  });

  it('digests body and signature together, and limits sizes', () => {
    const body = Buffer.from('{"a":1}');
    const one = envelopeDigest(encodeEnvelope(profile, { 'x-sim-signature': 'a' }, body));
    const same = envelopeDigest(encodeEnvelope(profile, { 'x-sim-signature': 'a' }, body));
    const forged = envelopeDigest(encodeEnvelope(profile, { 'x-sim-signature': 'b' }, body));
    expect(one).toHaveLength(32);
    expect(one.equals(same)).toBe(true);
    expect(one.equals(forged)).toBe(false);
    // Finding 7b: each profile has its own limit (the simulator's notification is small).
    expect(profile.bodyLimit).toBe(2048);
    expect(() => encodeEnvelope(profile, {}, Buffer.alloc(profile.bodyLimit + 1))).toThrow(
      RangeError,
    );
    expect(encodeEnvelope(profile, {}, Buffer.alloc(profile.bodyLimit)).length).toBe(
      profile.bodyLimit + 2,
    );
    const wide = { ...profile, bodyLimit: 1024 * 1024 };
    expect(() => encodeEnvelope(wide, {}, Buffer.alloc(HOOK_BODY_LIMIT + 1))).toThrow(RangeError);
    expect(() => encodeEnvelope(profile, { 'x-sim-signature': 'x'.repeat(257) }, body)).toThrow(
      RangeError,
    );
  });

  it('knows each provider and nothing else', () => {
    expect(hookProfile('SIMULATOR')?.reply).toEqual({
      status: 200,
      contentType: 'text/plain; charset=utf-8',
      body: 'OK',
    });
    // Decision 59: a provider without an adapter has no profile (its accounts' endpoint is 404).
    // IYZICO has its sandbox adapter since G4a.
    expect(hookProfile('IYZICO')?.headers).toEqual(['x-iyz-signature-v3']);
    expect(hookProfile('PAYTR')).toBeUndefined();
    expect(Object.keys(HOOK_PROFILES)).toEqual(['SIMULATOR', 'IYZICO']);
    expect(hookProfile('toString')).toBeUndefined();
    expect(hookProfile('__proto__')).toBeUndefined();
  });
});
