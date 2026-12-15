import type { ProviderPayment, ProviderPaymentState } from '../provider.js';
import {
  IYZICO_CURRENCIES,
  epochMs,
  errorCode,
  int,
  money,
  record,
  signatureMatches,
  signedNumber,
  str,
  text,
} from './protocol.js';

/**
 * How iyzico's answers map to the port's states, as small pure functions so the mapping is easy
 * to change after the sandbox run (`iyzico:probe`) settles what the contract leaves UNCONFIRMED.
 */

/** What a Checkout Form retrieve answer means; `errorCode` is kept for the probe's report. */
export type RetrieveVerdict =
  | { readonly kind: 'payment'; readonly payment: ProviderPayment }
  | { readonly kind: 'not_found'; readonly errorCode: string }
  | {
      readonly kind: 'malformed';
      readonly why: RetrieveProblem;
      readonly errorCode: string | null;
    };

export type RetrieveProblem =
  'SHAPE' | 'SIGNATURE' | 'MISMATCH' | 'FAILURE_CODE' | 'FRAUD_STATUS' | 'AMOUNT';

/**
 * Retrieve failure codes that mean "no such payment for this merchant" (contract section 9).
 * 5122 (observed in the test account, 15 Dec 2026): iyzico has no completed payment for this
 * token now (a form never paid, or after a declined card; the form may still accept another
 * card). An EXPIRED, never paid token answers the same (observed 64 minutes after initialize).
 */
export const RETRIEVE_NOT_FOUND_CODES: readonly string[] = Object.freeze(['5086', '5087', '5122']);

const malformed = (why: RetrieveProblem, code: string | null = null): RetrieveVerdict => ({
  kind: 'malformed',
  why,
  errorCode: code,
});

const CURRENCY = /^[A-Z]{3}$/;

/**
 * A retrieve answer (POST .../checkoutform/auth/ecom/detail) for our order code and token.
 * - `failure` 5086/5087/5122: not_found; any other failure: malformed. 5122 is what a form with no
 *   completed payment answers, expired or not (observed). Any other failure stays malformed:
 *   calling it PENDING could hide a paid order, FAILED could expire one still payable.
 * - The answer must name our order (conversationId, and basketId when present) and our token.
 * - A present signature must match (paymentStatus:paymentId:currency:basketId:conversationId:
 *   paidPrice:price:token, numbers without trailing zeros); an absent one is tolerated.
 * - SUCCESS with fraudStatus 1: CAPTURED for `price` (the order's amount; an instalment
 *   commission is not part of it); fraudStatus 0: PENDING; -1: FAILED; anything else: malformed.
 *   FAILURE: FAILED. Any other paymentStatus (INIT_THREEDS, CALLBACK_THREEDS, ...): PENDING.
 */
export function classifyRetrieve(
  json: Record<string, unknown> | null,
  expected: { readonly orderCode: string; readonly token: string },
  secret: string,
): RetrieveVerdict {
  if (!json) return malformed('SHAPE');
  const status = str(json.status);
  if (status === 'failure') {
    const code = errorCode(json.errorCode);
    if (code !== null && RETRIEVE_NOT_FOUND_CODES.includes(code))
      return { kind: 'not_found', errorCode: code };
    return malformed('FAILURE_CODE', code);
  }
  if (status !== 'success') return malformed('SHAPE');
  const conversationId = str(json.conversationId);
  const token = str(json.token);
  if (conversationId !== expected.orderCode || token !== expected.token)
    return malformed('MISMATCH');
  if (json.basketId !== undefined && json.basketId !== null && json.basketId !== expected.orderCode)
    return malformed('MISMATCH');
  if (json.signature !== undefined && json.signature !== null) {
    const parts = [
      text(json.paymentStatus) ?? '',
      text(json.paymentId) ?? '',
      str(json.currency) ?? '',
      str(json.basketId) ?? '',
      conversationId,
      signedNumber(json.paidPrice),
      signedNumber(json.price),
      token,
    ];
    if (parts.some((part) => part === null)) return malformed('SIGNATURE');
    if (!signatureMatches(secret, parts as string[], json.signature)) return malformed('SIGNATURE');
  }
  const base = { kind: 'payment' as const, reference: token, orderCode: conversationId };
  const paymentStatus = json.paymentStatus;
  if (typeof paymentStatus !== 'string') return malformed('SHAPE');
  const state = (value: ProviderPaymentState): RetrieveVerdict => ({
    kind: 'payment',
    payment: { ...base, state: value },
  });
  if (paymentStatus === 'FAILURE') return state('FAILED');
  if (paymentStatus !== 'SUCCESS') return state('PENDING');
  const fraud = int(json.fraudStatus);
  if (fraud === 0) return state('PENDING');
  if (fraud === -1) return state('FAILED');
  if (fraud !== 1) return malformed('FRAUD_STATUS');
  const amountMinor = money(json.price);
  const currency = str(json.currency);
  if (amountMinor === null || amountMinor <= 0 || currency === null || !CURRENCY.test(currency))
    return malformed('AMOUNT');
  const capturedAt = epochMs(json.systemTime);
  return {
    kind: 'payment',
    payment: {
      ...base,
      state: 'CAPTURED',
      amountMinor,
      currency,
      ...(capturedAt ? { capturedAt } : {}),
    },
  };
}

/** A payment of a reporting answer (GET /v2/reporting/payment/details), as we use it. */
export interface ReportedPayment {
  readonly paymentId: string;
  readonly state: 'CAPTURED' | 'PENDING';
  readonly amountMinor: number;
  readonly paidMinor: number | null;
  readonly currency: string;
  readonly at: Date | null;
  readonly raw: Record<string, unknown>;
}

/**
 * "yyyy-MM-dd HH:mm:ss" or "yyyy-MM-ddTHH:mm:ssZ", read as Turkey time (UTC+3). Observed in the
 * test account (15 Dec 2026): reporting's createdDate ends in "Z" but its clock value is Turkey
 * local time, not UTC, so the "Z" is ignored.
 */
export function istanbulTime(value: unknown): Date | null {
  const raw = str(value);
  const match = raw && /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})(?:\.\d{1,3})?Z?$/.exec(raw);
  if (!match) return null;
  const at = new Date(`${match[1]}T${match[2]}+03:00`);
  return Number.isNaN(at.getTime()) ? null : at;
}

/**
 * The payments of a reporting answer for our order code: null when the answer is not usable
 * (failure, shape, another order, a status outside 1/2/3). paymentStatus 1: CAPTURED for
 * `price`; 2 and 3 (failure or 3DS in progress, contract section 8b): PENDING.
 */
export function readReportedPayments(
  json: Record<string, unknown> | null,
  orderCode: string,
): ReportedPayment[] | null {
  if (!json || str(json.status) !== 'success' || !Array.isArray(json.payments)) return null;
  const payments: ReportedPayment[] = [];
  for (const item of json.payments) {
    const entry = record(item);
    if (!entry) return null;
    const paymentId = text(entry.paymentId);
    const status = int(entry.paymentStatus);
    const amountMinor = money(entry.price);
    const currency = str(entry.currency);
    if (
      paymentId === null ||
      !/^[0-9A-Za-z_-]{1,64}$/.test(paymentId) ||
      str(entry.paymentConversationId) !== orderCode ||
      amountMinor === null ||
      currency === null ||
      !IYZICO_CURRENCIES.includes(currency) ||
      (status !== 1 && status !== 2 && status !== 3)
    )
      return null;
    payments.push({
      paymentId,
      state: status === 1 ? 'CAPTURED' : 'PENDING',
      amountMinor,
      paidMinor: money(entry.paidPrice),
      currency,
      at: istanbulTime(entry.createdDate),
      raw: entry,
    });
  }
  return payments;
}

/** A notification's status (HPP format): only SUCCESS and FAILURE are definite claims. */
export const webhookState = (status: string): ProviderPaymentState =>
  status === 'SUCCESS' ? 'CAPTURED' : status === 'FAILURE' ? 'FAILED' : 'PENDING';

/**
 * A refund or cancel status in reporting: the number 1 (observed for a successful refund) or
 * '1', or 'SUCCESS' in any case, is succeeded; everything else, failures included, stays pending
 * (a wrong 'failed' would send a retry refund).
 */
export function reportedRefundState(value: unknown): 'succeeded' | 'pending' {
  const raw = text(value);
  return raw === '1' || raw?.toUpperCase() === 'SUCCESS' ? 'succeeded' : 'pending';
}
