import { randomBytes } from 'node:crypto';
import { constantTimeEqual, hmacHex } from '../digest.js';
import type { IyzicoCredential } from './credential.js';

/**
 * iyzico's wire protocol as the adapter uses it, from the contract compiled on 2026-12-15
 * (docs/tahsilat.md "G4a"; the scratch contract lists its sources). Pure helpers only: hosts,
 * request authentication (IYZWSv2), money as decimal strings, JSON with exact number text, and
 * the response signatures. Nothing here logs or keeps a value.
 */

/**
 * The hosts per mode. Only TEST (sandbox) is verified and only TEST has an adapter. LIVE is
 * deliberately null: no LIVE code path exists until a sandbox run has settled the UNCONFIRMED
 * items (`pnpm --filter @qr/payments iyzico:probe`); then its hosts go here (contract section 1:
 * api https://api.iyzipay.com) together with a LIVE adapter and its review.
 */
export const IYZICO_HOSTS = Object.freeze({
  TEST: Object.freeze({
    api: 'https://sandbox-api.iyzipay.com',
    page: 'https://sandbox-cpp.iyzipay.com',
  }),
  LIVE: null,
});

export const IYZICO_PATHS = Object.freeze({
  initialize: '/payment/iyzipos/checkoutform/initialize/auth/ecom',
  retrieve: '/payment/iyzipos/checkoutform/auth/ecom/detail',
  refund: '/v2/payment/refund',
  cancel: '/payment/cancel',
  reportingDetails: '/v2/reporting/payment/details',
  reportingTransactions: '/v2/reporting/payment/transactions',
});

/** The notification's signature header (HPP format, contract section 6). */
export const IYZICO_SIGNATURE_HEADER = 'x-iyz-signature-v3';
export const IYZICO_CLIENT_VERSION = 'qr-platform-1';

/** Currencies the Checkout Form documents (contract section 3); all have two decimals. */
export const IYZICO_CURRENCIES: readonly string[] = Object.freeze([
  'TRY',
  'USD',
  'EUR',
  'GBP',
  'NOK',
  'CHF',
]);

/** Prices at or over 100,000.00 are refused by iyzico (error 5008) unless raised per account. */
export const IYZICO_MAX_MINOR_EXCLUSIVE = 10_000_000;

/**
 * How long a Checkout Form may still be paid after we recorded its payment ended unpaid: the
 * form's token lives 30 minutes (tokenExpireTime 1800 s) and cannot be closed by us, plus five
 * minutes for clocks and the provider's own processing. The payments service asks once more
 * that long after the end (ProviderAdapter.sessionOutlivesMs).
 */
export const IYZICO_SESSION_OUTLIVES_MS = 35 * 60_000;

export const newRandomKey = () => randomBytes(16).toString('hex');

/** The string IYZWSv2 signs: random key, the path without query, the exact body (or nothing). */
export const authPayload = (randomKey: string, path: string, body: string) =>
  randomKey + path + body;

/**
 * The request headers (contract section 2). `path` is the URI path only; for a GET the body is
 * empty, so only randomKey + path is signed (docs, Java and PHP SDKs).
 */
export function authHeaders(
  credential: IyzicoCredential,
  path: string,
  body: string,
  randomKey: string,
): Record<string, string> {
  const signature = hmacHex(credential.secretKey, authPayload(randomKey, path, body));
  const auth = `apiKey:${credential.apiKey}&randomKey:${randomKey}&signature:${signature}`;
  return {
    authorization: 'IYZWSv2 ' + Buffer.from(auth, 'utf8').toString('base64'),
    'content-type': 'application/json',
    accept: 'application/json',
    'x-iyzi-rnd': randomKey,
    'x-iyzi-client-version': IYZICO_CLIENT_VERSION,
  };
}

// ---------------------------------------------------------------------------------------------
// Money

/** Minor units as iyzico's decimal string with two decimals: 12345 -> "123.45", 100 -> "1.00". */
export function minorToDecimal(minor: number): string {
  if (!Number.isSafeInteger(minor) || minor < 0) throw new RangeError('minor units');
  const digits = String(minor).padStart(3, '0');
  return digits.slice(0, -2) + '.' + digits.slice(-2);
}

const DECIMAL = /^(0|[1-9][0-9]*)(?:\.([0-9]{1,8}))?$/;

/**
 * A plain non-negative decimal (as iyzico's JSON number text or string) in minor units, by
 * string arithmetic only: "5.20000000" -> 520. Null for anything else: an exponent, a sign, more
 * than 8 decimals, a value that is not a whole minor unit, or one past the safe integers.
 */
export function decimalToMinor(text: string): number | null {
  const match = DECIMAL.exec(text);
  if (!match) return null;
  const whole = match[1] ?? '0';
  const fraction = match[2] ?? '';
  if (/[1-9]/.test(fraction.slice(2))) return null;
  const minor = Number(whole + fraction.slice(0, 2).padEnd(2, '0'));
  return Number.isSafeInteger(minor) ? minor : null;
}

/**
 * A JSON number's text as Java's BigDecimal.stripTrailingZeros().toPlainString() writes it,
 * which iyzico signs ("50.00" -> "50", "10.510" -> "10.51", "0E-8" -> "0"). Null when the text is
 * not a number.
 */
export function plainDecimal(text: string): string | null {
  const match = /^(-?)([0-9]+)(?:\.([0-9]+))?(?:[eE]([+-]?[0-9]+))?$/.exec(text);
  if (!match) return null;
  const sign = match[1] ?? '';
  const digits = (match[2] ?? '') + (match[3] ?? '');
  const exponent = Number(match[4] ?? '0');
  if (!Number.isSafeInteger(exponent) || Math.abs(exponent) > 1000) return null;
  // The decimal point sits after `point` digits.
  const point = (match[2] ?? '').length + exponent;
  let whole: string;
  let fraction: string;
  if (point <= 0) {
    whole = '0';
    fraction = '0'.repeat(-point) + digits;
  } else if (point >= digits.length) {
    whole = digits + '0'.repeat(point - digits.length);
    fraction = '';
  } else {
    whole = digits.slice(0, point);
    fraction = digits.slice(point);
  }
  whole = whole.replace(/^0+(?=[0-9])/, '');
  fraction = fraction.replace(/0+$/, '');
  const value = fraction ? `${whole}.${fraction}` : whole;
  return value === '0' ? '0' : sign + value;
}

// ---------------------------------------------------------------------------------------------
// JSON with the exact text of its numbers

/** A JSON number kept as its source text (no float round trip). */
export class RawNumber {
  constructor(readonly text: string) {}
}

/**
 * Parses iyzico's JSON keeping every number's exact text (JSON.parse source text access, Node
 * 21+). Without it, only safe integers are kept; any other number is unusable (empty text).
 * Null when the body is not a JSON object.
 */
export function parseIyzicoJson(bytes: Buffer | string): Record<string, unknown> | null {
  try {
    const text = typeof bytes === 'string' ? bytes : bytes.toString('utf8');
    const value: unknown = JSON.parse(
      text,
      (_key: string, raw: unknown, context?: { source?: string }) => {
        if (typeof raw !== 'number') return raw;
        if (typeof context?.source === 'string') return new RawNumber(context.source);
        return new RawNumber(Number.isSafeInteger(raw) ? String(raw) : '');
      },
    );
    return record(value);
  } catch {
    return null;
  }
}

export const record = (value: unknown): Record<string, unknown> | null =>
  typeof value === 'object' &&
  value !== null &&
  !Array.isArray(value) &&
  !(value instanceof RawNumber)
    ? (value as Record<string, unknown>)
    : null;

/** A string field. */
export const str = (value: unknown): string | null => (typeof value === 'string' ? value : null);

/** A string, or a JSON number's exact text (iyzico sends ids and codes either way). */
export const text = (value: unknown): string | null =>
  typeof value === 'string' ? value : value instanceof RawNumber && value.text ? value.text : null;

/** An integer field (number or numeric string) as a safe integer. */
export function int(value: unknown): number | null {
  const raw = text(value);
  if (raw === null || !/^-?[0-9]{1,16}$/.test(raw)) return null;
  const parsed = Number(raw);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

/** A money field (number or string) in minor units. */
export const money = (value: unknown): number | null => {
  const raw = text(value);
  return raw === null ? null : decimalToMinor(raw);
};

/** A money field as iyzico signs it ('' when absent, as Java's null). */
export function signedNumber(value: unknown): string | null {
  if (value === undefined || value === null) return '';
  const raw = text(value);
  return raw === null ? null : plainDecimal(raw);
}

/** An error code (number or string) safe to carry in a refusal code. */
export function errorCode(value: unknown): string | null {
  const raw = text(value);
  return raw !== null && /^[A-Za-z0-9_]{1,20}$/.test(raw) ? raw : null;
}

/** An epoch-milliseconds field as a date between 2000 and 2100; null otherwise. */
export function epochMs(value: unknown): Date | null {
  const ms = int(value);
  if (ms === null || ms < Date.UTC(2000, 0, 1) || ms > Date.UTC(2100, 0, 1)) return null;
  return new Date(ms);
}

// ---------------------------------------------------------------------------------------------
// Response signatures (contract sections 3, 5, 7): HMAC-SHA-256 hex of the values joined by ':'

/** Whether a present signature matches `parts`; a signature that is not a string never does. */
export function signatureMatches(secret: string, parts: readonly string[], given: unknown) {
  return (
    typeof given === 'string' &&
    constantTimeEqual(given.toLowerCase(), hmacHex(secret, parts.join(':')))
  );
}
