import type { PaymentState } from '@qr/domain';
import type { MessageKey, Params } from '../i18n/messages';
import { ApiError, withNewDraftKey, type Cart, type CartItem, type Receipt } from './cart';
import { GuestOpError } from './guestApi';
import { normalizeSelections, type Selection } from './options';

export { BackoffPoller, nextBackoffMs, type BackoffPollerOptions } from './backoffPoller';
export {
  clampPayAmount,
  computeEqualSplitMinor,
  minorToPayInput,
  parsePayMajorToMinor,
} from './payAmounts';
export { navigateToProvider, parsePaymentRedirect } from './payNavigation';

/**
 * Refusals that mean the amount the guest saw is no longer what can be paid: the bill is read
 * again and the guest confirms the new amount. Never retried automatically.
 */
export const AMOUNT_REFUSALS: ReadonlySet<string> = new Set([
  'AMOUNT_CHANGED',
  'AMOUNT_OUT_OF_RANGE',
  'NOTHING_DUE',
]);

export function isAmountRefusal(error: unknown): boolean {
  return error instanceof ApiError && AMOUNT_REFUSALS.has(error.message);
}

export interface PaymentErrorSpec {
  readonly key: MessageKey;
  readonly params?: Params;
}

/** Maps any guest payment API error to a catalog message key and interpolation params. */
export function mapGuestPaymentError(error: unknown): PaymentErrorSpec {
  if (!(error instanceof ApiError)) return { key: 'problem.offline' };
  const code = error.message;
  if (code === 'AMOUNT_CHANGED') return { key: 'pay.error.amountChanged' };
  if (code === 'NOTHING_DUE') return { key: 'pay.error.nothingDue' };
  if (code === 'ONLINE_DISABLED') return { key: 'pay.error.onlineDisabled' };
  if (code === 'PAYMENT_IN_PROGRESS') return { key: 'pay.error.inProgress' };
  if (code === 'PAYMENTS_UNAVAILABLE') return { key: 'pay.error.unavailable' };
  if (code === 'BUYER_DATA_REQUIRED') return { key: 'pay.error.buyerRequired' };
  if (code === 'AMOUNT_OUT_OF_RANGE') return { key: 'pay.error.amountRange' };
  if (code === 'INVALID_REQUEST') return { key: 'pay.error.invalid' };
  if (code === 'REQUEST_KEY_REUSED') return { key: 'pay.error.keyReused' };
  if (code === 'INVALID_TRANSITION') return { key: 'pay.error.ended' };
  if (code === 'VISIT_CLOSED' || error.status === 401) return { key: 'problem.session' };
  if (code === 'PAYMENT_LIMIT' || error.status === 429) {
    const secs = error instanceof GuestOpError ? error.retryAfterSeconds : undefined;
    return secs && secs > 0
      ? { key: 'pay.error.limitRetry', params: { seconds: secs } }
      : { key: 'pay.error.limit' };
  }
  return { key: 'pay.error.generic' };
}

/** Maps a payment state (and optional cancelRequested flag) to a catalog status key. */
export function paymentStateKey(state: PaymentState, cancelRequested = false): MessageKey {
  if ((state === 'CREATED' || state === 'PENDING') && cancelRequested) {
    return 'pay.state.cancelling';
  }
  switch (state) {
    case 'CREATED':
    case 'PENDING':
      return 'pay.state.inProgress';
    case 'CAPTURED':
      return 'pay.state.captured';
    case 'FAILED':
      return 'pay.state.failed';
    case 'EXPIRED':
      return 'pay.state.expired';
    case 'CANCELLED':
      return 'pay.state.cancelled';
  }
}

/** Rebuilds an editable cart draft from a failed/cancelled prepaid receipt (no new storage mechanism). */
export function restoreCartFromReceipt(current: Cart, receipt: Receipt): Cart {
  const restoredItems: CartItem[] = receipt.items.map((line) => {
    const byGroup = new Map<string, string[]>();
    for (const sel of line.selections) {
      if (!sel.groupId || !sel.choiceId) continue;
      const list = byGroup.get(sel.groupId) ?? [];
      if (!list.includes(sel.choiceId)) list.push(sel.choiceId);
      byGroup.set(sel.groupId, list);
    }
    const selections: Selection[] = normalizeSelections(
      [...byGroup.entries()].map(([groupId, choiceIds]) => ({ groupId, choiceIds })),
    );
    return {
      productId: line.productId,
      expectedUnitMinor: line.unitMinor,
      quantity: line.quantity,
      note: line.note,
      selections,
    };
  });
  return withNewDraftKey({
    ...current,
    items: restoredItems,
    note: receipt.note,
    method: receipt.method,
  });
}
