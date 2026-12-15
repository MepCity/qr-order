/**
 * The pure half of the sandbox probe (`pnpm --filter @qr/payments iyzico:probe`): its arguments
 * and the redaction of what it writes. The report holds iyzico's answers, never the API key, the
 * secret key or card data.
 */

import { signatureMatches, signedNumber, str, text } from './protocol.js';

export interface ProbeArgs {
  readonly callback: string;
  readonly out: string;
  readonly refund: boolean;
  readonly noWait: boolean;
  /** Retrieve only this form token (no initialize): what an old or expired token answers. */
  readonly token?: string;
}

export const DEFAULT_CALLBACK = 'https://example.com/odeme/probe';

export const PROBE_USAGE = `Usage: pnpm --filter @qr/payments iyzico:probe -- --out <report.json> [--callback <https url>] [--refund] [--no-wait] [--token <token>]
  --out       where the JSON report is written (required; the file is readable by you only)
  --callback  the callbackUrl sent to initialize (default ${DEFAULT_CALLBACK})
  --refund    after paying, refund 0.10 with refund v2 and read reporting again
  --no-wait   do not wait for a payment: only the unpaid answers are recorded
  --token     only retrieve this form token, nothing else (e.g. the never-paid token a run
              printed, once it has expired)
The sandbox API key and secret key are asked for with hidden input; both start with "sandbox-".`;

const TOKEN = /^[A-Za-z0-9_-]{1,128}$/;

export function parseProbeArgs(argv: readonly string[]): ProbeArgs | { readonly error: string } {
  let callback = DEFAULT_CALLBACK;
  let out: string | null = null;
  let refund = false;
  let noWait = false;
  let token: string | null = null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--') continue;
    if (arg === '--refund') refund = true;
    else if (arg === '--no-wait') noWait = true;
    else if (arg === '--callback' || arg === '--out' || arg === '--token') {
      const value = argv[++i];
      if (value === undefined || value.startsWith('--')) return { error: `${arg} needs a value` };
      if (arg === '--out') out = value;
      else if (arg === '--token') token = value;
      else callback = value;
    } else return { error: `unknown argument: ${arg ?? ''}` };
  }
  if (out === null) return { error: '--out is required' };
  if (!URL.canParse(callback) || new URL(callback).protocol !== 'https:')
    return { error: '--callback must be an https URL' };
  if (refund && noWait) return { error: '--refund needs a paid payment: drop --no-wait' };
  if (token !== null && !TOKEN.test(token)) return { error: '--token is not a form token' };
  if (token !== null && refund) return { error: '--token only retrieves: drop --refund' };
  return { callback, out, refund, noWait, ...(token === null ? {} : { token }) };
}

/**
 * How a signature on one of iyzico's answers checked out, computed on its own from the answer's
 * fields (never from what the adapter's classification concluded): verified, wrong, absent, or
 * not checked and why.
 */
export type SignatureCheck = 'verified' | 'wrong' | 'absent' | `not_checked(${string})`;

/**
 * The fields a signature covers, in order, or why they cannot be read. `parts` returns null for
 * a field that is present but unreadable.
 */
export function checkSignature(
  json: Record<string, unknown> | null,
  secret: string,
  parts: (json: Record<string, unknown>) => readonly (readonly [string, string | null])[],
): SignatureCheck {
  if (!json) return 'not_checked(no_json_answer)';
  if (json.signature === undefined || json.signature === null) return 'absent';
  if (typeof json.signature !== 'string') return 'wrong';
  const fields = parts(json);
  const unreadable = fields.find(([, value]) => value === null);
  if (unreadable) return `not_checked(unreadable_${unreadable[0]})`;
  return signatureMatches(
    secret,
    fields.map(([, value]) => value ?? ''),
    json.signature,
  )
    ? 'verified'
    : 'wrong';
}

/** initialize: conversationId:token (as the answer names them). */
export const INITIALIZE_SIGNED = (json: Record<string, unknown>) =>
  [
    ['conversationId', str(json.conversationId) ?? ''],
    ['token', str(json.token)],
  ] as const;

/** Checkout Form retrieve: paymentStatus:paymentId:currency:basketId:conversationId:paidPrice:price:token. */
export const RETRIEVE_SIGNED = (json: Record<string, unknown>) =>
  [
    ['paymentStatus', text(json.paymentStatus) ?? ''],
    ['paymentId', text(json.paymentId) ?? ''],
    ['currency', str(json.currency) ?? ''],
    ['basketId', str(json.basketId) ?? ''],
    ['conversationId', str(json.conversationId) ?? ''],
    ['paidPrice', signedNumber(json.paidPrice)],
    ['price', signedNumber(json.price)],
    ['token', str(json.token) ?? ''],
  ] as const;

/** refund v2: paymentId:price:currency:conversationId. */
export const REFUND_SIGNED = (json: Record<string, unknown>) =>
  [
    ['paymentId', text(json.paymentId) ?? ''],
    ['price', signedNumber(json.price)],
    ['currency', str(json.currency) ?? ''],
    ['conversationId', str(json.conversationId) ?? ''],
  ] as const;

/** The operator's y/n answer as the report records it; anything else is not an answer. */
export const yesNo = (answer: string): 'y' | 'n' | null => {
  const value = answer.trim().toLowerCase();
  return value === 'y' || value === 'yes' ? 'y' : value === 'n' || value === 'no' ? 'n' : null;
};

/** Whether a key the owner typed is a sandbox key the probe may use. */
export const sandboxKey = (value: string) =>
  value.startsWith('sandbox-') && value.length <= 128 && /^[\x21-\x7e]+$/.test(value);

/** Fields of iyzico's answers that describe the card: never written to the report. */
const CARD_FIELDS = new Set(
  [
    'binNumber',
    'lastFourDigits',
    'cardNumber',
    'cardHolderName',
    'cardToken',
    'cardUserKey',
    'cardAlias',
    'expireMonth',
    'expireYear',
    'expireDate',
    'cvc',
    'cvv',
  ].map((name) => name.toLowerCase()),
);

export const REDACTED = '[redacted]';

/**
 * A copy of `value` without card fields, and with any string that contains one of `secrets`
 * replaced. Keys are compared case-insensitively.
 */
export function redact(value: unknown, secrets: readonly string[]): unknown {
  const live = secrets.filter((secret) => secret.length > 0);
  const walk = (node: unknown): unknown => {
    if (typeof node === 'string')
      return live.some((secret) => node.includes(secret)) ? REDACTED : node;
    if (Array.isArray(node)) return node.map(walk);
    if (typeof node === 'object' && node !== null) {
      const copy: Record<string, unknown> = {};
      for (const [key, inner] of Object.entries(node)) {
        if (CARD_FIELDS.has(key.toLowerCase())) continue;
        if (live.some((secret) => key.includes(secret))) continue;
        copy[key] = walk(inner);
      }
      return copy;
    }
    return node;
  };
  return walk(value);
}

/** The probe's fixed test buyer: no real person (iyzico's documented sample identity number). */
export const PROBE_BUYER = Object.freeze({
  name: 'Deneme',
  surname: 'Alici',
  email: 'deneme@example.com',
  phone: '+905350000000',
  identityNumber: '74300864791',
  address: 'Deneme Mah. Test Sok. No 1',
  city: 'Istanbul',
  country: 'Turkey',
});
