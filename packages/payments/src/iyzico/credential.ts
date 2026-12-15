import type { BuyerField } from '../buyer-fields.js';

/**
 * An iyzico account's credential (docs/tahsilat.md "G4a"). The panel sends `{ merchantId,
 * secret }` for every provider; for iyzico `merchantId` is the API key and `secret` the secret
 * key. Only sandbox keys exist for this adapter: both start with `sandbox-` (iyzico contract,
 * section 1). No LIVE adapter is registered, so a LIVE credential is never this adapter's.
 * Kept free of the HTTP client: the main entry (the admin API) uses it too.
 */
export interface IyzicoCredential {
  readonly apiKey: string;
  readonly secretKey: string;
}

const MAX_LENGTH = 128;
const SANDBOX_PREFIX = 'sandbox-';

/** What iyzico requires of the buyer on a Checkout Form (all eight buyer fields). */
export const IYZICO_BUYER_FIELDS: readonly BuyerField[] = Object.freeze([
  'name',
  'surname',
  'email',
  'phone',
  'identityNumber',
  'address',
  'city',
  'country',
]);

const key = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= MAX_LENGTH &&
  value.startsWith(SANDBOX_PREFIX) &&
  // Printable ASCII only: the key travels inside an Authorization header.
  /^[\x21-\x7e]+$/.test(value);

/**
 * The credential's stored form: a JSON object with exactly `merchantId` and `secret`, non-empty
 * strings of at most 128 characters. Only TEST exists: both must be sandbox keys, otherwise this
 * is not this adapter's credential (null).
 */
export function parseIyzicoCredential(bytes: Uint8Array, mode = 'TEST'): IyzicoCredential | null {
  if (mode !== 'TEST') return null;
  try {
    const value: unknown = JSON.parse(Buffer.from(bytes).toString('utf8'));
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
    const keys = Object.keys(value);
    if (keys.length !== 2 || !keys.includes('merchantId') || !keys.includes('secret')) return null;
    const { merchantId, secret } = value as Record<string, unknown>;
    if (!key(merchantId) || !key(secret)) return null;
    return { apiKey: merchantId, secretKey: secret };
  } catch {
    return null;
  }
}
