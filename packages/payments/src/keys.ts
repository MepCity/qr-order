import {
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  type KeyObject,
} from 'node:crypto';

/**
 * Sealing keys (docs/tahsilat.md "Mühürleme"): X25519 key pairs, each with a version number. The
 * API and the panel's writes seal with the current public key; only the payments service holds
 * the private keys, every version still referenced by a stored row.
 *
 * Text forms, as the environment carries them (no secret is ever derived from or logged with
 * them):
 * - public key: `v<version>:<base64url of the 32 raw bytes>`;
 * - private keys: a comma list of `v<version>:<base64url of the PKCS #8 DER>`.
 */

export interface PublicSealingKey {
  readonly version: number;
  readonly key: KeyObject;
  /** The 32 raw bytes, bound into every sealed blob. */
  readonly raw: Buffer;
}

export interface PrivateSealingKey {
  readonly version: number;
  readonly key: KeyObject;
  /** The raw public half, to bind as the recipient when opening. */
  readonly publicRaw: Buffer;
}

/** The DER prefix of an X25519 SubjectPublicKeyInfo; the raw key follows. */
const SPKI_PREFIX = Buffer.from('302a300506032b656e032100', 'hex');
const VERSIONED = /^v([1-9][0-9]{0,8}):([A-Za-z0-9_-]+)$/;

export class SealingKeyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SealingKeyError';
  }
}

function rawOf(key: KeyObject): Buffer {
  const der = key.export({ format: 'der', type: 'spki' });
  if (
    der.length !== SPKI_PREFIX.length + 32 ||
    !der.subarray(0, SPKI_PREFIX.length).equals(SPKI_PREFIX)
  )
    throw new SealingKeyError('not an X25519 key');
  return Buffer.from(der.subarray(SPKI_PREFIX.length));
}

function split(text: string): { version: number; data: Buffer } {
  const match = VERSIONED.exec(text.trim());
  if (!match?.[1] || !match[2]) throw new SealingKeyError('a key is v<version>:<base64url>');
  return { version: Number(match[1]), data: Buffer.from(match[2], 'base64url') };
}

export function publicKeyFromRaw(version: number, raw: Buffer): PublicSealingKey {
  if (!Number.isSafeInteger(version) || version < 1 || raw.length !== 32)
    throw new SealingKeyError('a public key is a version and 32 bytes');
  const key = createPublicKey({
    key: Buffer.concat([SPKI_PREFIX, raw]),
    format: 'der',
    type: 'spki',
  });
  return { version, key, raw: Buffer.from(raw) };
}

/** Parses `v<version>:<base64url raw>`; throws SealingKeyError (never echoing the input). */
export function parsePublicKey(text: string): PublicSealingKey {
  const { version, data } = split(text);
  try {
    return publicKeyFromRaw(version, data);
  } catch {
    throw new SealingKeyError('not an X25519 public key');
  }
}

/** Parses the comma list of private keys; versions must be distinct. */
export function parsePrivateKeys(text: string): ReadonlyMap<number, PrivateSealingKey> {
  const keys = new Map<number, PrivateSealingKey>();
  for (const entry of text.split(',').filter((part) => part.trim() !== '')) {
    const { version, data } = split(entry);
    let key: KeyObject;
    try {
      key = createPrivateKey({ key: data, format: 'der', type: 'pkcs8' });
    } catch {
      throw new SealingKeyError('not a PKCS #8 private key');
    }
    if (key.asymmetricKeyType !== 'x25519') throw new SealingKeyError('not an X25519 key');
    if (keys.has(version)) throw new SealingKeyError('a key version appears twice');
    keys.set(version, { version, key, publicRaw: rawOf(createPublicKey(key)) });
  }
  if (keys.size === 0) throw new SealingKeyError('no private key');
  return keys;
}

export interface GeneratedKeyPair {
  readonly version: number;
  /** For QR_PAYMENTS_PUBLIC_KEY (API). */
  readonly publicKey: string;
  /** One entry of QR_PAYMENTS_PRIVATE_KEYS (payments service only). */
  readonly privateKey: string;
}

export function generateSealingKeyPair(version: number): GeneratedKeyPair {
  if (!Number.isSafeInteger(version) || version < 1 || version > 999_999_999)
    throw new SealingKeyError('a key version is 1–999999999');
  const { publicKey, privateKey } = generateKeyPairSync('x25519');
  const der = privateKey.export({ format: 'der', type: 'pkcs8' });
  return {
    version,
    publicKey: `v${version}:${rawOf(publicKey).toString('base64url')}`,
    privateKey: `v${version}:${der.toString('base64url')}`,
  };
}

/** The public half of a private key, in the public text form (rotation checks, the lab). */
export function publicKeyOf(key: PrivateSealingKey): string {
  return `v${key.version}:${key.publicRaw.toString('base64url')}`;
}
