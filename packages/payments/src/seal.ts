import {
  createCipheriv,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
} from 'node:crypto';
import type { PublicSealingKey } from './keys.js';

/**
 * Sealing (docs/tahsilat.md "Mühürleme", G2a): X25519 key agreement with a fresh ephemeral key,
 * HKDF-SHA-256, AES-256-GCM. What a blob is for and whom it belongs to is bound as additional
 * data, so a blob opens only for the same purpose and owner:
 *
 * - `credential`: a payment account's provider credential, bound to the tenant, the provider, the
 *   mode and the credential version (set_payment_account takes the same four; the database
 *   refuses a version not above every earlier one, so an old blob written back does not open).
 *   Not to the account id: the admin API seals before set_payment_account creates the account
 *   (deviation, see docs/tahsilat.md "G2a").
 * - `buyer`: buyer data the guest API seals before guest_start_payment, bound to the tenant and
 *   the payment's request key (payments.request_key, the guest's idempotency key): the blob of one
 *   payment does not open for another. The guest API learns neither the account nor the payment
 *   id first (deviation, ibid.).
 * - `event`: a raw provider notification the hooks endpoint seals, bound to the account (the
 *   endpoint does not know the tenant; an account id is unique and never changes tenant).
 *
 * Layout: format byte 0x01, key version (uint32 BE), ephemeral public key (32), nonce (12),
 * ciphertext, tag (16). The header is part of the additional data.
 */

export type SealContext =
  | {
      readonly purpose: 'credential';
      readonly tenantId: string;
      readonly provider: string;
      readonly mode: string;
      readonly credentialVersion: number;
    }
  | { readonly purpose: 'buyer'; readonly tenantId: string; readonly requestKey: string }
  | { readonly purpose: 'event'; readonly accountId: string };

export type SealPurpose = SealContext['purpose'];

export const SEAL_FORMAT = 0x01;
export const SEAL_HEADER_BYTES = 1 + 4 + 32 + 12;
export const SEAL_TAG_BYTES = 16;
/** Bytes a sealed blob adds to its plaintext. */
export const SEAL_OVERHEAD = SEAL_HEADER_BYTES + SEAL_TAG_BYTES;

const LABEL = 'qr-seal/1';
const FIELD = /^[\x21-\x7e]{1,128}$/;

/** The context as additional data: purpose and its fields in a fixed order, no ambiguity. */
export function contextBytes(context: SealContext): Buffer {
  if (
    context.purpose === 'credential' &&
    !(Number.isSafeInteger(context.credentialVersion) && context.credentialVersion > 0)
  )
    throw new TypeError('a credential version is a positive integer');
  const fields: string[] =
    context.purpose === 'credential'
      ? [context.tenantId, context.provider, context.mode, String(context.credentialVersion)]
      : context.purpose === 'buyer'
        ? [context.tenantId, context.requestKey]
        : [context.accountId];
  for (const field of fields)
    if (!FIELD.test(field)) throw new TypeError('a seal context field is printable ASCII');
  return Buffer.from([LABEL, context.purpose, ...fields].join('\n'), 'utf8');
}

export function sealHeader(version: number, ephemeral: Buffer, nonce: Buffer): Buffer {
  const header = Buffer.alloc(SEAL_HEADER_BYTES);
  header.writeUInt8(SEAL_FORMAT, 0);
  header.writeUInt32BE(version, 1);
  ephemeral.copy(header, 5);
  nonce.copy(header, 37);
  return header;
}

/** The AES key of one blob: HKDF over the shared secret, salted with both public keys. */
export function blobKey(
  shared: Buffer,
  ephemeral: Buffer,
  recipient: Buffer,
  purpose: SealPurpose,
): Buffer {
  // RFC 7748: an all-zero shared secret means a low-order point; never use it.
  if (shared.length !== 32 || shared.every((byte) => byte === 0))
    throw new TypeError('invalid key agreement');
  return Buffer.from(
    hkdfSync('sha256', shared, Buffer.concat([ephemeral, recipient]), `${LABEL} ${purpose}`, 32),
  );
}

export function additionalData(header: Buffer, context: SealContext): Buffer {
  return Buffer.concat([header, contextBytes(context)]);
}

/** Seals `plaintext` for the holder of `key`'s private half, for `context` only. */
export function seal(key: PublicSealingKey, plaintext: Uint8Array, context: SealContext): Buffer {
  const { publicKey, privateKey } = generateKeyPairSync('x25519');
  const ephemeral = rawPublic(publicKey.export({ format: 'der', type: 'spki' }));
  const shared = diffieHellman({ privateKey, publicKey: key.key });
  const nonce = randomBytes(12);
  const header = sealHeader(key.version, ephemeral, nonce);
  const aesKey = blobKey(shared, ephemeral, key.raw, context.purpose);
  const cipher = createCipheriv('aes-256-gcm', aesKey, nonce);
  cipher.setAAD(additionalData(header, context));
  const body = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  aesKey.fill(0);
  shared.fill(0);
  return Buffer.concat([header, body, cipher.getAuthTag()]);
}

/** The key version a sealed blob names (0 when it is not a sealed blob at all). */
export function sealedKeyVersion(blob: Uint8Array): number {
  const buffer = Buffer.from(blob.buffer, blob.byteOffset, blob.byteLength);
  if (buffer.length < SEAL_OVERHEAD || buffer.readUInt8(0) !== SEAL_FORMAT) return 0;
  return buffer.readUInt32BE(1);
}

function rawPublic(der: Buffer): Buffer {
  return Buffer.from(der.subarray(der.length - 32));
}
