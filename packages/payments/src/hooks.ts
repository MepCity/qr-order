import { createHash } from 'node:crypto';
import type { PaymentProvider } from '@qr/domain';
import type { HookProfile } from './hook-profile.js';
import { PROVIDER_DESCRIPTORS } from './providers.js';

/**
 * The hooks endpoint's side of notifications: each provider's profile (from its descriptor) and
 * the stored envelope of a notification.
 */
export type { HookProfile, HookReply } from './hook-profile.js';
export { IYZICO_HOOK_PROFILE } from './iyzico/descriptor.js';
export { SIMULATOR_HOOK_PROFILE } from './simulator/descriptor.js';

/** The largest notification body of any profile (docs/tahsilat.md "Bildirimler"). */
export const HOOK_BODY_LIMIT = 64 * 1024;
const HEADER_VALUE_LIMIT = 256;
const ENVELOPE_FORMAT = 0x01;

/**
 * The profile of each provider that has one, from the providers' descriptors (decision 59: a
 * provider without a descriptor does not exist for the system; its accounts' endpoint answers
 * 404, like an unknown account).
 */
export const HOOK_PROFILES: Readonly<Partial<Record<PaymentProvider, HookProfile>>> = Object.freeze(
  Object.fromEntries(
    PROVIDER_DESCRIPTORS.flatMap((descriptor) =>
      descriptor.hookProfile ? [[descriptor.provider, descriptor.hookProfile]] : [],
    ),
  ),
);

export function hookProfile(provider: string): HookProfile | undefined {
  return Object.hasOwn(HOOK_PROFILES, provider)
    ? HOOK_PROFILES[provider as PaymentProvider]
    : undefined;
}

/** A notification as stored: the profile's headers (lower-case names) and the raw body. */
export interface HookEnvelope {
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Buffer;
}

/**
 * The stored form: format byte, header count, then per header name and value (each a uint16
 * length and bytes), then the body. Names in the profile's order; a header the request lacks is
 * left out. A value over 256 bytes or a body over the profile's limit is refused (RangeError).
 */
export function encodeEnvelope(
  profile: HookProfile,
  headers: Readonly<Record<string, string | string[] | undefined>>,
  body: Buffer,
): Buffer {
  if (body.length > Math.min(profile.bodyLimit, HOOK_BODY_LIMIT))
    throw new RangeError('body too large');
  const parts: Buffer[] = [];
  let count = 0;
  for (const name of profile.headers) {
    const raw = headers[name];
    if (typeof raw !== 'string') continue;
    const value = Buffer.from(raw, 'utf8');
    if (value.length > HEADER_VALUE_LIMIT) throw new RangeError('header too large');
    const nameBytes = Buffer.from(name, 'utf8');
    const lengths = Buffer.alloc(4);
    lengths.writeUInt16BE(nameBytes.length, 0);
    lengths.writeUInt16BE(value.length, 2);
    parts.push(lengths.subarray(0, 2), nameBytes, lengths.subarray(2), value);
    count++;
  }
  return Buffer.concat([Buffer.from([ENVELOPE_FORMAT, count]), ...parts, body]);
}

/** Reads a stored envelope back; null when it is not one. */
export function decodeEnvelope(bytes: Buffer): HookEnvelope | null {
  if (bytes.length < 2 || bytes[0] !== ENVELOPE_FORMAT) return null;
  const count = bytes[1] ?? 0;
  const headers: Record<string, string> = {};
  let at = 2;
  for (let i = 0; i < count; i++) {
    if (at + 2 > bytes.length) return null;
    const nameLength = bytes.readUInt16BE(at);
    const name = bytes.subarray(at + 2, at + 2 + nameLength).toString('utf8');
    at += 2 + nameLength;
    if (at + 2 > bytes.length) return null;
    const valueLength = bytes.readUInt16BE(at);
    if (at + 2 + valueLength > bytes.length) return null;
    headers[name] = bytes.subarray(at + 2, at + 2 + valueLength).toString('utf8');
    at += 2 + valueLength;
  }
  return { headers, body: Buffer.from(bytes.subarray(at)) };
}

/**
 * The digest a notification is stored under (one row per account and digest): SHA-256 of the
 * envelope, so the same body with another signature is another notification (a forged copy
 * cannot shadow the genuine one), and the same delivery twice is one.
 */
export const envelopeDigest = (envelope: Buffer): Buffer =>
  createHash('sha256').update(envelope).digest();
