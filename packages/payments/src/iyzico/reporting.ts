import type {
  ListResult,
  ProviderTransaction,
  RefundRef,
  RefundStatus,
  TimeWindow,
  Unknown,
} from '../provider.js';
import { reply, unknownOf, type IyzicoClient } from './client.js';
import {
  istanbulTime,
  readReportedPayments,
  reportedRefundState,
  type ReportedPayment,
} from './mapping.js';
import { IYZICO_CURRENCIES, IYZICO_PATHS, int, money, record, str, text } from './protocol.js';

/**
 * iyzico's reporting service (contract section 8), used only when the adapter's `reporting`
 * option is on: whether it works in sandbox is UNCONFIRMED.
 */

/** The longest list the adapter reads: more pages than this is `too_large`. */
export const MAX_REPORT_PAGES = 200;

export const refundReference = (paymentId: string, refundId: string) =>
  `refund:${paymentId}:${refundId}`;

/**
 * The payments iyzico reports for our order code (empty: it knows none). `safe`: false for the
 * single-attempt read inside a refund (IyzicoClient.get).
 */
export async function reportedPayments(
  client: IyzicoClient,
  orderCode: string,
  safe = true,
): Promise<ReportedPayment[] | Unknown> {
  const result = await client.get(
    IYZICO_PATHS.reportingDetails,
    { paymentConversationId: orderCode },
    safe,
  );
  const answer = reply(result);
  if (!answer.ok) return unknownOf(answer.result);
  return readReportedPayments(answer.json, orderCode) ?? { kind: 'unknown', reason: 'malformed' };
}

const isUnknown = (value: unknown): value is Unknown =>
  typeof value === 'object' && value !== null && (value as { kind?: unknown }).kind === 'unknown';

/**
 * A refund by our refund id: its conversation id in `itemTransactions[].refunds[]`
 * (refundConversationId) or `cancels[]` (cancelConversationId). Found: its status; the payment
 * found without it: not_found; anything else: unknown (also when an entry of the payment could
 * not be read and none readable matched: the refund may be that entry).
 */
export async function lookUpRefund(client: IyzicoClient, ref: RefundRef): Promise<RefundStatus> {
  const payments = await reportedPayments(client, ref.payment.orderCode);
  if (isUnknown(payments)) return payments;
  if (payments.length === 0) return { kind: 'unknown', reason: 'malformed' };
  for (const payment of payments) {
    const found = findRefund(payment.raw, ref.refundId);
    if (found === 'malformed') return { kind: 'unknown', reason: 'malformed' };
    if (found === null) continue;
    // Found with a missing or null status: still pending, never not_found.
    const state = reportedRefundState(found.status);
    if (state === 'succeeded')
      return {
        kind: 'succeeded',
        reference: refundReference(payment.paymentId, ref.refundId),
        refundId: ref.refundId,
      };
    return { kind: state };
  }
  return { kind: 'not_found' };
}

/** The refund or cancel with our id (its status, which may be missing); null when absent. */
function findRefund(
  payment: Record<string, unknown>,
  refundId: string,
): { readonly status: unknown } | 'malformed' | null {
  const lists: [unknown, string][] = [[payment.cancels, 'cancelConversationId']];
  const items = payment.itemTransactions;
  if (items !== undefined && items !== null) {
    if (!Array.isArray(items)) return 'malformed';
    for (const item of items) {
      const entry = record(item);
      if (!entry) return 'malformed';
      lists.push([entry.refunds, 'refundConversationId']);
    }
  }
  let unreadable = false;
  for (const [list, idField] of lists) {
    if (list === undefined || list === null) continue;
    if (!Array.isArray(list)) return 'malformed';
    for (const item of list) {
      const entry = record(item);
      const id = entry ? str(entry[idField]) : null;
      if (!entry || !id) {
        unreadable = true;
        continue;
      }
      if (id === refundId) return { status: entry.refundStatus };
    }
  }
  return unreadable ? 'malformed' : null;
}

/** The calendar days (Europe/Istanbul) a window touches, as YYYY-MM-DD. */
export function istanbulDays(window: TimeWindow): string[] {
  const day = (at: Date) =>
    new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Europe/Istanbul',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(at);
  const last = day(window.to);
  const days: string[] = [];
  for (let at = Date.parse(day(window.from) + 'T00:00:00Z'); days.length < 400; at += 86_400_000) {
    const current = new Date(at).toISOString().slice(0, 10);
    days.push(current);
    if (current >= last) break;
  }
  return days;
}

/**
 * Every transaction of the days the window touches, all pages, or unknown (one failed page
 * makes the whole answer unknown). A PAYMENT row carries no token, so its reference is iyzico's
 * paymentId, not the reference our payments store: reconciliation cannot use this list
 * (capabilities.list stays false; docs/tahsilat.md "G4a").
 */
export async function listTransactions(
  client: IyzicoClient,
  window: TimeWindow,
): Promise<ListResult> {
  const items: ProviderTransaction[] = [];
  let pages = 0;
  for (const day of istanbulDays(window)) {
    for (let page = 1; ; page++) {
      if (++pages > MAX_REPORT_PAGES) return { kind: 'unknown', reason: 'too_large' };
      const answer = reply(
        await client.get(IYZICO_PATHS.reportingTransactions, {
          transactionDate: day,
          page: String(page),
        }),
      );
      if (!answer.ok) return unknownOf(answer.result);
      const json = answer.json;
      const total = int(json.totalPageCount);
      if (answer.status !== 'success' || !Array.isArray(json.transactions) || total === null)
        return { kind: 'unknown', reason: 'malformed' };
      for (const row of json.transactions) {
        const item = transaction(row);
        if (!item) return { kind: 'unknown', reason: 'malformed' };
        if (item.at >= window.from && item.at <= window.to) items.push(item);
      }
      if (page >= total) break;
    }
  }
  return { kind: 'list', items };
}

/** One row of the daily list; transactionStatus 1 is assumed to mean success (UNCONFIRMED). */
function transaction(value: unknown): ProviderTransaction | null {
  const row = record(value);
  if (!row) return null;
  const type = str(row.transactionType);
  const paymentId = text(row.paymentId);
  const conversationId = str(row.conversationId);
  const amountMinor = money(row.price);
  const currency = str(row.transactionCurrency);
  const at = istanbulTime(row.transactionDate);
  const succeeded = int(row.transactionStatus) === 1;
  if (
    paymentId === null ||
    !/^[0-9A-Za-z_-]{1,64}$/.test(paymentId) ||
    conversationId === null ||
    amountMinor === null ||
    currency === null ||
    !IYZICO_CURRENCIES.includes(currency) ||
    at === null
  )
    return null;
  if (type === 'PAYMENT')
    return {
      kind: 'payment',
      state: succeeded ? 'CAPTURED' : 'PENDING',
      reference: paymentId,
      orderCode: conversationId,
      ...(succeeded ? { amountMinor, currency } : {}),
      at,
    };
  if (type === 'REFUND' || type === 'CANCEL')
    return {
      kind: 'refund',
      refundId: conversationId,
      reference: refundReference(paymentId, conversationId),
      paymentReference: paymentId,
      state: succeeded ? 'SUCCEEDED' : 'PENDING',
      amountMinor,
      currency,
      at,
    };
  return null;
}
