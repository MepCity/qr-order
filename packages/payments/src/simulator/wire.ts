import type { ProviderPayment, ProviderTransaction } from '../provider.js';
import { WIRE_STATES, type WireRefund, type WireState } from './protocol.js';

/** Strict readers of the simulator's answers: anything unexpected is `null` (unknown). */

const REFERENCE = /^[\x21-\x7e]{1,128}$/;
const CURRENCY = /^[A-Z]{3}$/;

const record = (value: unknown): Record<string, unknown> | null =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

export function parseJson(bytes: Buffer): Record<string, unknown> | null {
  try {
    return record(JSON.parse(bytes.toString('utf8')));
  } catch {
    return null;
  }
}

const amount = (value: unknown) =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : null;

function date(value: unknown): Date | null {
  if (typeof value !== 'string') return null;
  const at = new Date(value);
  return Number.isNaN(at.getTime()) ? null : at;
}

export function readPayment(value: unknown): ProviderPayment | null {
  const v = record(value);
  if (!v) return null;
  const { reference, orderCode, state } = v;
  if (typeof reference !== 'string' || !REFERENCE.test(reference)) return null;
  if (typeof orderCode !== 'string' || !REFERENCE.test(orderCode)) return null;
  if (typeof state !== 'string' || !(WIRE_STATES as readonly string[]).includes(state)) return null;
  const base = { kind: 'payment' as const, reference, orderCode, state: state as WireState };
  if (state !== 'CAPTURED') return base;
  const amountMinor = amount(v.amountMinor);
  const capturedAt = date(v.capturedAt);
  if (amountMinor === null || typeof v.currency !== 'string' || !CURRENCY.test(v.currency))
    return null;
  return { ...base, amountMinor, currency: v.currency, ...(capturedAt ? { capturedAt } : {}) };
}

export function readRefund(value: unknown): WireRefund | null {
  const v = record(value);
  if (!v) return null;
  const { refundId, reference, paymentReference, state, currency } = v;
  const at = date(v.at);
  const amountMinor = amount(v.amountMinor);
  if (
    typeof refundId !== 'string' ||
    typeof reference !== 'string' ||
    !REFERENCE.test(reference) ||
    typeof paymentReference !== 'string' ||
    (state !== 'SUCCEEDED' && state !== 'FAILED' && state !== 'PENDING') ||
    typeof currency !== 'string' ||
    !CURRENCY.test(currency) ||
    amountMinor === null ||
    !at
  )
    return null;
  return {
    refundId,
    reference,
    paymentReference,
    state,
    amountMinor,
    currency,
    at: at.toISOString(),
  };
}

export function readTransactions(value: unknown): ProviderTransaction[] | null {
  const v = record(value);
  if (!v || !Array.isArray(v.items)) return null;
  const items: ProviderTransaction[] = [];
  for (const item of v.items) {
    const entry = record(item);
    if (!entry) return null;
    if (entry.type === 'refund') {
      const refund = readRefund(entry);
      if (!refund) return null;
      items.push({ kind: 'refund', ...refund, at: new Date(refund.at) });
    } else {
      const payment = readPayment(entry);
      const at = date(entry.at);
      if (!payment || !at) return null;
      items.push({ ...payment, at });
    }
  }
  return items;
}
