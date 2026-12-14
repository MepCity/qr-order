import { credentialBuyerFields, type BuyerField } from '../buyer-fields.js';
import { hmacHex } from '../digest.js';

/**
 * The simulator's wire protocol, shared by its adapter (`@qr/payments/service`) and its server
 * (`@qr/payments/simulator`). The simulator is a provider of its own kind, not an imitation of a
 * real one: an account's credential is a merchant id and a secret the simulator issued
 * (POST /control/merchants), and the buyer fields the merchant requires (`buyerFields`: a
 * merchant created with `requireBuyer` needs the buyer's name and e-mail, as a real provider
 * may); requests and notifications are signed with HMAC-SHA-256 of that secret, which never
 * travels after issue.
 */

/** What happens to a payment, chosen per payment on the hosted page or by the control API. */
export const SIMULATOR_SCENARIOS = Object.freeze([
  'SUCCESS',
  'DECLINED',
  'ABANDONED',
  'NOTIFY_DELAYED',
  'NOTIFY_TWICE',
  'NOTIFY_NEVER',
  'FORGED_SIGNATURE',
  'AMOUNT_MORE',
  'AMOUNT_LESS',
  'CURRENCY_MISMATCH',
  'CAPTURE_AFTER_EXPIRY',
  'REFUND_FAILS',
  'REFUND_UNKNOWN_THEN_SUCCEEDS',
  'REFUND_UNKNOWN_THEN_NOT_FOUND',
] as const);
export type SimulatorScenario = (typeof SIMULATOR_SCENARIOS)[number];

export const isScenario = (value: unknown): value is SimulatorScenario =>
  typeof value === 'string' && (SIMULATOR_SCENARIOS as readonly string[]).includes(value);

/** A merchant-wide fault: every API call times out (`TIMEOUT`) or answers 503 (`ERROR`). */
export type SimulatorFault = 'TIMEOUT' | 'ERROR';

export interface SimulatorCredential {
  readonly merchantId: string;
  readonly secret: string;
  readonly buyerFields: readonly BuyerField[];
}

/** What a merchant created with `requireBuyer` requires of the buyer. */
export const SIMULATOR_BUYER_FIELDS: readonly BuyerField[] = Object.freeze(['name', 'email']);

/** The header the control API requires, with the simulator run's own token. */
export const CONTROL_HEADER = 'x-sim-control';

const MERCHANT = /^sim_[A-Za-z0-9]{16}$/;
const SECRET = /^[A-Za-z0-9_-]{43}$/;

/** The credential's stored form is this JSON; anything else is not a simulator credential. */
export function parseSimulatorCredential(bytes: Buffer): SimulatorCredential | null {
  try {
    const value: unknown = JSON.parse(bytes.toString('utf8'));
    if (typeof value !== 'object' || value === null) return null;
    const { merchantId, secret, buyerFields } = value as Record<string, unknown>;
    if (typeof merchantId !== 'string' || typeof secret !== 'string') return null;
    if (!MERCHANT.test(merchantId) || !SECRET.test(secret)) return null;
    const fields = credentialBuyerFields(buyerFields);
    if (!fields) return null;
    return { merchantId, secret, buyerFields: fields };
  } catch {
    return null;
  }
}

export const isMerchantId = (value: string) => MERCHANT.test(value);

export const SIGNATURE_HEADER = 'x-sim-signature';
export const MERCHANT_HEADER = 'x-sim-merchant';
export const TIMESTAMP_HEADER = 'x-sim-timestamp';
/** How far a signed request's timestamp may be from the simulator's real clock. */
export const REQUEST_SKEW_MS = 5 * 60_000;

/** The string a request signature covers. */
export const requestSigningString = (
  method: string,
  path: string,
  timestamp: string,
  body: string,
) => [method, path, timestamp, body].join('\n');

export function signRequest(
  credential: SimulatorCredential,
  method: string,
  path: string,
  body: string,
  now = Date.now(),
): Record<string, string> {
  const timestamp = String(now);
  return {
    [MERCHANT_HEADER]: credential.merchantId,
    [TIMESTAMP_HEADER]: timestamp,
    [SIGNATURE_HEADER]: hmacHex(
      credential.secret,
      requestSigningString(method, path, timestamp, body),
    ),
  };
}

export type WireState = 'PENDING' | 'CAPTURED' | 'FAILED' | 'EXPIRED' | 'CANCELLED';

/** A payment as the simulator answers it. */
export interface WirePayment {
  readonly reference: string;
  readonly orderCode: string;
  readonly state: WireState;
  readonly amountMinor?: number;
  readonly currency?: string;
  readonly capturedAt?: string;
}

/** A notification body; the signature is the X-Sim-Signature header over these exact bytes. */
export interface WireNotification extends WirePayment {
  readonly merchantId: string;
  readonly eventId: string;
  readonly occurredAt: string;
}

export interface WireRefund {
  readonly refundId: string;
  readonly reference: string;
  readonly paymentReference: string;
  readonly state: 'SUCCEEDED' | 'FAILED' | 'PENDING';
  readonly amountMinor: number;
  readonly currency: string;
  readonly at: string;
}

export const WIRE_STATES: readonly WireState[] = [
  'PENDING',
  'CAPTURED',
  'FAILED',
  'EXPIRED',
  'CANCELLED',
];
