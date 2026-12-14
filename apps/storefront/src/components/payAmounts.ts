import { minorDigits } from '../i18n/format';
import type { MessageKey } from '../i18n/messages';
import type { GuestBillDto, GuestBillRoundDto, StartPaymentRequest } from './guestPayApi';

/*
 * Amounts of the guest's pay choices. Every amount comes from the bill the API sent
 * (ownAvailableMinor, tableAvailableMinor, customMinMinor/customMaxMinor, a round's
 * availableMinor): the screen never derives what is payable. The amount shown on the pay button
 * is exactly the amount sent (payRequestFor), and own/table/round are sent with `exact`, so the
 * server refuses (409 AMOUNT_CHANGED) instead of charging a different amount.
 */

export type BillPayChoice = 'own' | 'table' | 'custom';

export type PayRequestBody = Pick<StartPaymentRequest, 'scope' | 'roundId' | 'amountMinor'> & {
  readonly amountMinor: number;
  readonly exact?: true;
};

/** Clamps a desired payment amount (minor units) to [minAmountMinor, maxAvailableMinor]. */
export function clampPayAmount(
  amountMinor: number,
  minAmountMinor: number,
  maxAvailableMinor: number,
): number {
  if (!Number.isFinite(maxAvailableMinor) || maxAvailableMinor <= 0) return 0;
  const max = Math.floor(maxAvailableMinor);
  const min = Math.max(1, Math.floor(minAmountMinor));
  if (max <= min) return max;
  const wanted = Number.isFinite(amountMinor) ? Math.floor(amountMinor) : min;
  return Math.max(min, Math.min(max, wanted));
}

/** Computes an equal-split share (client helper), rounded up to the minor unit and clamped. */
export function computeEqualSplitMinor(
  payableMinor: number,
  people: number,
  minAmountMinor: number,
): number {
  if (!Number.isFinite(payableMinor) || payableMinor <= 0) return 0;
  const count = Number.isFinite(people) ? Math.max(1, Math.floor(people)) : 1;
  const share = Math.ceil(payableMinor / count);
  return clampPayAmount(share, minAmountMinor, payableMinor);
}

/** The split helper's share of what a custom amount may be right now. */
export function splitShareMinor(bill: GuestBillDto, people: number): number {
  return computeEqualSplitMinor(bill.customMaxMinor, people, bill.customMinMinor);
}

/**
 * Parses a major-unit string into integer minor units without floats. One decimal separator,
 * comma or dot ("120", "120,5", "120.50"); grouping separators are refused rather than guessed.
 */
export function parsePayMajorToMinor(raw: string, currency: string): number | null {
  const digits = minorDigits(currency);
  const cleaned = raw.trim().replace(/\s+/g, '');
  if (!cleaned || cleaned.startsWith('-')) return null;
  const unsigned = cleaned.startsWith('+') ? cleaned.slice(1) : cleaned;
  const dots = (unsigned.match(/\./g) ?? []).length;
  const commas = (unsigned.match(/,/g) ?? []).length;
  if (dots + commas > 1) return null;
  const sep = dots === 1 ? '.' : commas === 1 ? ',' : null;
  const [wholeRaw = '', fracRaw = ''] = sep ? unsigned.split(sep) : [unsigned, ''];
  if (!/^\d+$/.test(wholeRaw) && !(wholeRaw === '' && /^\d+$/.test(fracRaw))) return null;
  if (sep !== null && !/^\d+$/.test(fracRaw)) return null;
  if (fracRaw.length > digits) return null;
  const scale = 10 ** digits;
  const whole = wholeRaw === '' ? 0 : Number.parseInt(wholeRaw, 10);
  const frac = fracRaw === '' ? 0 : Number.parseInt(fracRaw.padEnd(digits, '0'), 10);
  if (!Number.isSafeInteger(whole) || !Number.isSafeInteger(frac)) return null;
  const minor = whole * scale + frac;
  return Number.isSafeInteger(minor) && minor > 0 ? minor : null;
}

/** Formats integer minor units as an editable major-unit decimal string without floats. */
export function minorToPayInput(minor: number, currency: string, separator = '.'): string {
  if (!Number.isSafeInteger(minor) || minor <= 0) return '';
  const digits = minorDigits(currency);
  if (digits === 0) return String(minor);
  const scale = 10 ** digits;
  const whole = Math.floor(minor / scale);
  const frac = minor % scale;
  return frac === 0 ? String(whole) : `${whole}${separator}${String(frac).padStart(digits, '0')}`;
}

export type CustomAmountCheck =
  | { readonly ok: true; readonly minor: number }
  | { readonly ok: false; readonly errorKey: MessageKey };

/** Checks a typed custom amount against the bounds the bill gives (on blur and on submit). */
export function checkCustomAmount(raw: string, bill: GuestBillDto): CustomAmountCheck {
  const minor = parsePayMajorToMinor(raw, bill.currency);
  if (minor === null) return { ok: false, errorKey: 'bill.customInvalid' };
  if (bill.customMaxMinor <= 0 || minor < bill.customMinMinor || minor > bill.customMaxMinor) {
    return { ok: false, errorKey: 'pay.error.amountRange' };
  }
  return { ok: true, minor };
}

/** Whether a choice can be offered at all with this bill. */
export function choiceAvailable(choice: BillPayChoice, bill: GuestBillDto): boolean {
  if (choice === 'own') return bill.ownAvailableMinor > 0;
  if (choice === 'table') return bill.tableAvailableMinor > 0;
  return bill.customMaxMinor > 0;
}

export interface ChoiceTransition {
  readonly choice: BillPayChoice | null;
  readonly clearedFrom: BillPayChoice | null;
}

/**
 * Reconciles the guest's pay choice against a fresh bill without ever widening scope silently:
 * - On the initial bill, defaults to 'own' only when the guest has own payable items; otherwise
 *   leaves choice unset (null) so paying for others is always an explicit choice.
 * - On later refreshes, if the chosen scope is no longer available (e.g. 'own' was paid by another
 *   transaction), clears the choice to null and reports `clearedFrom` so the UI explains it.
 */
export function reconcileBillChoice(
  current: BillPayChoice | null,
  bill: GuestBillDto | null,
  hadInitialBill: boolean,
): ChoiceTransition {
  if (!bill) return { choice: current, clearedFrom: null };
  if (!hadInitialBill) {
    return { choice: bill.ownAvailableMinor > 0 ? 'own' : null, clearedFrom: null };
  }
  if (current !== null && !choiceAvailable(current, bill)) {
    return { choice: null, clearedFrom: current };
  }
  return { choice: current, clearedFrom: null };
}

/**
 * The request for a choice: the amount on the button and the amount sent are this one value.
 * Null when no choice is selected, the choice cannot be paid now, or a custom amount is invalid.
 */
export function payRequestFor(
  choice: BillPayChoice | null,
  bill: GuestBillDto,
  customMinor: number | null,
): PayRequestBody | null {
  if (choice === null || !choiceAvailable(choice, bill)) return null;
  if (choice === 'own') return { scope: 'OWN', amountMinor: bill.ownAvailableMinor, exact: true };
  if (choice === 'table') {
    return { scope: 'TABLE', amountMinor: bill.tableAvailableMinor, exact: true };
  }
  if (customMinor === null) return null;
  if (customMinor < bill.customMinMinor || customMinor > bill.customMaxMinor) return null;
  return { scope: 'TABLE', amountMinor: customMinor };
}

/** The request for paying a prepaid round: exactly the round's available amount. */
export function roundPayRequest(round: GuestBillRoundDto): PayRequestBody | null {
  if (round.availableMinor <= 0) return null;
  return { scope: 'ROUND', roundId: round.roundId, amountMinor: round.availableMinor, exact: true };
}
