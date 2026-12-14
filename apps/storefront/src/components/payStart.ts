import { ApiError, newRequestKey } from './cart';
import type { StartPaymentRequest } from './guestPayApi';
import type { PayRequestBody } from './payAmounts';
import { clearPayAttempt, readPayAttempt, samePayIntent, savePayAttempt } from './payStorage';

export type StartPayArgs = PayRequestBody & {
  readonly buyer?: StartPaymentRequest['buyer'];
  readonly buyerConsent?: boolean | undefined;
};

/** Refusals after which the stored attempt (and its idempotency key) is forgotten. */
const CLEAR_KEY_CODES = new Set([
  'AMOUNT_CHANGED',
  'NOTHING_DUE',
  'ONLINE_DISABLED',
  'BUYER_DATA_REQUIRED',
  'AMOUNT_OUT_OF_RANGE',
  'INVALID_REQUEST',
  'REQUEST_KEY_REUSED',
  'VISIT_CLOSED',
]);

/**
 * Records a start in the tab's storage before it is sent: the same intent (scope, round, amount,
 * exactness) reuses the stored idempotency key, so a start whose answer was lost is not doubled.
 */
export function beginPayAttempt(slot: string, args: StartPayArgs) {
  const intent = {
    scope: args.scope,
    roundId: args.roundId ?? null,
    amountMinor: args.amountMinor,
    exact: args.exact === true,
  };
  const stored = readPayAttempt(slot);
  const same = stored !== null && samePayIntent(stored, intent);
  const key = same ? stored.key : newRequestKey();
  savePayAttempt(slot, {
    ...intent,
    key,
    paymentId: same ? stored.paymentId : null,
    createdAt: Date.now(),
  });
  const request: StartPaymentRequest = {
    scope: args.scope,
    amountMinor: args.amountMinor,
    ...(args.exact ? { exact: true } : {}),
    ...(args.roundId ? { roundId: args.roundId } : {}),
    ...(args.buyer ? { buyer: args.buyer } : {}),
    ...(args.buyerConsent ? { buyerConsent: true } : {}),
  };
  return {
    key,
    request,
    prepaidRoundId: args.scope === 'ROUND' ? (args.roundId ?? null) : null,
    started: (paymentId: string) =>
      savePayAttempt(slot, { ...intent, key, paymentId, createdAt: Date.now() }),
  };
}

/** Forgets the attempt after a refusal that a retry with the same key could not change. */
export function forgetRefusedAttempt(slot: string, error: unknown): void {
  if (!(error instanceof ApiError)) return;
  if (CLEAR_KEY_CODES.has(error.message) || error.status === 401) clearPayAttempt(slot);
}
