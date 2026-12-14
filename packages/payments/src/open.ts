import { createDecipheriv, createPublicKey, diffieHellman } from 'node:crypto';
import type { PrivateSealingKey } from './keys.js';
import {
  SEAL_FORMAT,
  SEAL_HEADER_BYTES,
  SEAL_OVERHEAD,
  SEAL_TAG_BYTES,
  additionalData,
  blobKey,
  type SealContext,
} from './seal.js';

/**
 * Opening sealed blobs: the payments service only. Exported from `@qr/payments/service`, never
 * from the package's main entry, which the API imports (a unit test and a lint rule keep the API,
 * the panel and the storefront away from this entry).
 */

export type OpenFailure = 'MALFORMED' | 'UNKNOWN_KEY_VERSION' | 'KEY_VERSION_MISMATCH' | 'REJECTED';

export class OpenError extends Error {
  constructor(readonly reason: OpenFailure) {
    super('a sealed blob could not be opened: ' + reason);
    this.name = 'OpenError';
  }
}

const SPKI_PREFIX = Buffer.from('302a300506032b656e032100', 'hex');

/**
 * Opens `blob` for `context` with the private key of the version the blob names. `expected`:
 * the key version the database row carries alongside the blob; it must agree. Every failure
 * (tampered, wrong purpose or owner, unknown key) is an OpenError without detail about content.
 */
export function open(
  keys: ReadonlyMap<number, PrivateSealingKey>,
  blob: Uint8Array,
  context: SealContext,
  expected?: number | null,
): Buffer {
  const buffer = Buffer.from(blob.buffer, blob.byteOffset, blob.byteLength);
  if (buffer.length < SEAL_OVERHEAD || buffer.readUInt8(0) !== SEAL_FORMAT)
    throw new OpenError('MALFORMED');
  const version = buffer.readUInt32BE(1);
  if (expected !== undefined && expected !== null && expected !== version)
    throw new OpenError('KEY_VERSION_MISMATCH');
  const key = keys.get(version);
  if (!key) throw new OpenError('UNKNOWN_KEY_VERSION');
  const header = buffer.subarray(0, SEAL_HEADER_BYTES);
  const ephemeral = Buffer.from(buffer.subarray(5, 37));
  const nonce = buffer.subarray(37, SEAL_HEADER_BYTES);
  const body = buffer.subarray(SEAL_HEADER_BYTES, buffer.length - SEAL_TAG_BYTES);
  const tag = buffer.subarray(buffer.length - SEAL_TAG_BYTES);
  let aesKey: Buffer | undefined;
  try {
    const peer = createPublicKey({
      key: Buffer.concat([SPKI_PREFIX, ephemeral]),
      format: 'der',
      type: 'spki',
    });
    const shared = diffieHellman({ privateKey: key.key, publicKey: peer });
    aesKey = blobKey(shared, ephemeral, key.publicRaw, context.purpose);
    shared.fill(0);
    const decipher = createDecipheriv('aes-256-gcm', aesKey, nonce);
    decipher.setAAD(additionalData(header, context));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(body), decipher.final()]);
  } catch {
    throw new OpenError('REJECTED');
  } finally {
    aesKey?.fill(0);
  }
}
