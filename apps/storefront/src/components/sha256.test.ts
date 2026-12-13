import { createHash, randomBytes, webcrypto } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { sha256 } from './sha256';
import { storageSlot } from './storageSlot';

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex');
const ascii = (text: string) => new TextEncoder().encode(text);

describe('sha256', () => {
  it.each([
    ['', 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'],
    ['abc', 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'],
    [
      'abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq',
      '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1',
    ],
    [
      'abcdefghbcdefghicdefghijdefghijkefghijklfghijklmghijklmnhijklmnoijklmnopjklmnopqklmnopqrlmnopqrsmnopqrstnopqrstu',
      'cf5b16a778af8380036ce59e7b0492370b249b11e8f07a51afac45037afee9d1',
    ],
  ])('matches the FIPS 180-4 vector for %j', (input, digest) => {
    expect(hex(sha256(ascii(input)))).toBe(digest);
  });

  it('matches the one-million-a vector', () => {
    expect(hex(sha256(new Uint8Array(1_000_000).fill(0x61)))).toBe(
      'cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0',
    );
  });

  it('matches Web Crypto at every padding boundary and on random input', async () => {
    const inputs = [
      ...Array.from({ length: 140 }, (_, n) => new Uint8Array(randomBytes(n))),
      ...[1000, 4096, 65_537].map((n) => new Uint8Array(randomBytes(n))),
      ascii('qr-storage:AbCdEfGhIjKlMnOpQrStUv'),
      ascii('qr-storage:çay ☕'),
    ];
    for (const input of inputs) {
      const expected = new Uint8Array(await webcrypto.subtle.digest('SHA-256', input));
      expect(hex(sha256(input))).toBe(hex(expected));
      expect(hex(sha256(input))).toBe(createHash('sha256').update(input).digest('hex'));
    }
  });
});

describe('storageSlot without Web Crypto', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('gives the same slot as with Web Crypto, as on an insecure http origin', async () => {
    const qr = 'AbCdEfGhIjKlMnOpQrStUv';
    const secure = await storageSlot(qr);
    expect(secure).toBe(
      createHash('sha256')
        .update('qr-storage:' + qr)
        .digest('hex')
        .slice(0, 32),
    );
    vi.stubGlobal('crypto', { getRandomValues: webcrypto.getRandomValues.bind(webcrypto) });
    expect(globalThis.crypto.subtle).toBeUndefined();
    expect(await storageSlot(qr)).toBe(secure);
    vi.stubGlobal('crypto', undefined);
    expect(await storageSlot(qr)).toBe(secure);
  });
});
