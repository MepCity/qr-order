import { describe, expect, it } from 'vitest';
import * as main from '../../src/index.js';
import {
  SEAL_OVERHEAD,
  SealingKeyError,
  generateSealingKeyPair,
  parsePublicKey,
  seal,
  sealedKeyVersion,
  type SealContext,
} from '../../src/index.js';
import { OpenError, open, parsePrivateKeys } from '../../src/service.js';

const pair = generateSealingKeyPair(1);
const pub = parsePublicKey(pair.publicKey);
const keys = parsePrivateKeys(pair.privateKey);
const tenant = '7f0c2c55-4f5b-4b8e-9a51-0b6a8c1f2d10';
const account = '0e1d9e2b-5b1a-4a54-8b0e-6a3c2f1d9b77';
const credential: SealContext = {
  purpose: 'credential',
  tenantId: tenant,
  provider: 'SIMULATOR',
  mode: 'TEST',
  credentialVersion: 3,
};
const requestKey = '5d1c7a8e-2f3b-4c6d-9e0f-1a2b3c4d5e6f';
const secret = Buffer.from('{"merchantId":"sim_x","secret":"s3cr3t"}');

const reason = (fn: () => unknown) => {
  try {
    fn();
    return 'opened';
  } catch (error) {
    return error instanceof OpenError ? error.reason : String(error);
  }
};

describe('sealing', () => {
  it('opens what it sealed, only with the same context and the key version the row names', () => {
    const blob = seal(pub, secret, credential);
    expect(blob.length).toBe(secret.length + SEAL_OVERHEAD);
    expect(sealedKeyVersion(blob)).toBe(1);
    expect(open(keys, blob, credential, 1).equals(secret)).toBe(true);
    expect(open(keys, blob, credential).equals(secret)).toBe(true);
    expect(reason(() => open(keys, blob, credential, 2))).toBe('KEY_VERSION_MISMATCH');
    // Two seals of the same plaintext differ (fresh ephemeral key and nonce).
    expect(seal(pub, secret, credential).equals(blob)).toBe(false);
  });

  it('refuses another purpose, tenant, provider, mode, credential version or account', () => {
    const blob = seal(pub, secret, credential);
    const others: SealContext[] = [
      { ...credential, tenantId: '00000000-0000-4000-8000-000000000000' },
      { ...credential, provider: 'IYZICO' },
      { ...credential, mode: 'LIVE' },
      // Finding 10: a credential written back under a newer version does not open.
      { ...credential, credentialVersion: 4 },
      { ...credential, credentialVersion: 2 },
      { purpose: 'buyer', tenantId: tenant, requestKey },
      { purpose: 'event', accountId: account },
    ];
    for (const context of others) expect(reason(() => open(keys, blob, context))).toBe('REJECTED');
    const event = seal(pub, secret, { purpose: 'event', accountId: account });
    expect(open(keys, event, { purpose: 'event', accountId: account }).equals(secret)).toBe(true);
    expect(reason(() => open(keys, event, { purpose: 'event', accountId: tenant }))).toBe(
      'REJECTED',
    );
    expect(
      reason(() => open(keys, event, { purpose: 'buyer', tenantId: account, requestKey })),
    ).toBe('REJECTED');
    const buyer = seal(pub, secret, { purpose: 'buyer', tenantId: tenant, requestKey });
    expect(reason(() => open(keys, buyer, { purpose: 'event', accountId: tenant }))).toBe(
      'REJECTED',
    );
    // Finding 10: one payment's buyer data do not open for another payment of the tenant.
    expect(
      open(keys, buyer, { purpose: 'buyer', tenantId: tenant, requestKey }).equals(secret),
    ).toBe(true);
    expect(
      reason(() =>
        open(keys, buyer, {
          purpose: 'buyer',
          tenantId: tenant,
          requestKey: '00000000-0000-4000-8000-000000000001',
        }),
      ),
    ).toBe('REJECTED');
    expect(() => seal(pub, secret, { ...credential, credentialVersion: 0 })).toThrow(TypeError);
  });

  it('refuses a blob tampered anywhere, and a foreign key', () => {
    const blob = seal(pub, secret, credential);
    for (let at = 0; at < blob.length; at++) {
      const copy = Buffer.from(blob);
      copy[at] = (copy[at] ?? 0) ^ 0x01;
      const result = reason(() => open(keys, copy, credential));
      expect({ at, ok: result !== 'opened' }).toEqual({ at, ok: true });
    }
    expect(reason(() => open(keys, blob.subarray(0, blob.length - 1), credential))).toBe(
      'REJECTED',
    );
    expect(reason(() => open(keys, blob.subarray(0, 20), credential))).toBe('MALFORMED');
    expect(reason(() => open(keys, Buffer.alloc(0), credential))).toBe('MALFORMED');
    const stranger = parsePrivateKeys(generateSealingKeyPair(1).privateKey);
    expect(reason(() => open(stranger, blob, credential))).toBe('REJECTED');
  });

  it('rotates: old blobs open while their private key is kept, new ones use the new version', () => {
    const second = generateSealingKeyPair(2);
    const both = parsePrivateKeys(pair.privateKey + ',' + second.privateKey);
    const old = seal(pub, secret, credential);
    const fresh = seal(parsePublicKey(second.publicKey), secret, credential);
    expect(sealedKeyVersion(fresh)).toBe(2);
    expect(open(both, old, credential, 1).equals(secret)).toBe(true);
    expect(open(both, fresh, credential, 2).equals(secret)).toBe(true);
    // A service that dropped version 1 cannot open what it sealed.
    expect(reason(() => open(parsePrivateKeys(second.privateKey), old, credential))).toBe(
      'UNKNOWN_KEY_VERSION',
    );
    // A blob claiming another version than it was sealed with fails authentication.
    const relabelled = Buffer.from(fresh);
    relabelled.writeUInt32BE(1, 1);
    expect(reason(() => open(both, relabelled, credential))).toBe('REJECTED');
  });

  it('parses keys strictly and never echoes them in errors', () => {
    const bad = ['', 'v0:AAAA', 'v1:', '1:' + pair.publicKey.slice(3), 'v1:' + 'A'.repeat(10)];
    for (const text of bad) {
      expect(() => parsePublicKey(text)).toThrow(SealingKeyError);
      try {
        parsePublicKey(text);
      } catch (error) {
        if (text.length > 4) expect(String(error)).not.toContain(text.slice(3));
      }
    }
    expect(() => parsePrivateKeys(pair.publicKey)).toThrow(SealingKeyError);
    expect(() => parsePrivateKeys(pair.privateKey + ',' + pair.privateKey)).toThrow(/twice/);
    expect(() => parsePrivateKeys('')).toThrow(SealingKeyError);
    try {
      parsePrivateKeys(pair.privateKey.slice(0, -4) + 'AAAA');
    } catch (error) {
      expect(String(error)).not.toContain(pair.privateKey.slice(3, 20));
    }
  });

  it('keeps the opening half out of the main entry', () => {
    expect(Object.keys(main)).not.toContain('open');
    expect(Object.keys(main)).not.toContain('parsePrivateKeys');
    expect(Object.keys(main)).not.toContain('SimulatorAdapter');
  });
});
