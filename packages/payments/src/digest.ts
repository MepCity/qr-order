import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

/**
 * The fingerprint the panel shows for a payment account's credential (payment_accounts
 * .fingerprint, `^[A-Za-z0-9_-]{8,64}$`): 22 base64url characters (132 bits) of a SHA-256 over
 * the tenant, provider, mode and the credential's bytes. It lets an owner tell whether a
 * credential changed; it is no way back to the credential, whose secrets are long random keys.
 */
export function credentialFingerprint(
  tenantId: string,
  provider: string,
  mode: string,
  credential: Uint8Array,
): string {
  return createHash('sha256')
    .update(['qr-fingerprint/1', tenantId, provider, mode, ''].join('\n'))
    .update(credential)
    .digest('base64url')
    .slice(0, 22);
}

/** HMAC-SHA-256 of `data` under `secret`, lower-case hex. */
export function hmacHex(secret: string | Buffer, data: string | Buffer): string {
  return createHmac('sha256', secret).update(data).digest('hex');
}

/**
 * Whether `given` equals `expected`, in time independent of where they differ. Both are hashed
 * first, so their lengths leak nothing and the comparison always runs over 32 bytes.
 */
export function constantTimeEqual(given: string | Buffer, expected: string | Buffer): boolean {
  const a = createHash('sha256').update(given).digest();
  const b = createHash('sha256').update(expected).digest();
  return timingSafeEqual(a, b) && Buffer.byteLength(given) === Buffer.byteLength(expected);
}

/** Verifies a hex HMAC-SHA-256 signature in constant time. */
export const verifyHmacHex = (secret: string | Buffer, data: string | Buffer, signature: string) =>
  constantTimeEqual(signature.toLowerCase(), hmacHex(secret, data));
