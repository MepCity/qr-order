import { createHash, randomBytes } from 'node:crypto';

/** 128 random bits, base64url without padding: always 22 characters. */
export const QR_TOKEN_PATTERN = /^[A-Za-z0-9_-]{22}$/;

export const generateQrToken = () => randomBytes(16).toString('base64url');

export function isQrToken(value: unknown): value is string {
  return typeof value === 'string' && QR_TOKEN_PATTERN.test(value);
}

/** The value stored in qr_links.token_hash and passed to resolve_qr_link. */
export const hashQrToken = (token: string): Buffer =>
  createHash('sha256').update(token, 'utf8').digest();
