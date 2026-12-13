import { validAttempt, validReceipt, type Basket, type Receipt } from './cart';
import { selectionKey } from './options';

/*
 * Drafts this browser has seen recorded, per service point. A tab opened from another one holds
 * a copy of its draft and its key (cart.ts draftKey). Before sending, a tab looks its key up
 * here: the same order is shown as already placed instead of being sent again, and a copy that
 * was changed afterwards is told so and gets a new key. Kept in localStorage, so every tab of
 * the point sees it, for as long as a pending attempt may live; only the last few are kept.
 */
export const SENT_TTL_MS = 4 * 60 * 60 * 1000;
const MAX_ENTRIES = 5;

export type SentEntry = { key: string; body: Basket; receipt: Receipt; expiresAt: number };

const slot = (point: string) => 'qr:sent:v1:' + point;

function storage(): Storage | undefined {
  try {
    return localStorage;
  } catch {
    return undefined;
  }
}

function valid(value: unknown, now: number): value is SentEntry {
  if (!value || typeof value !== 'object') return false;
  const { key, body, receipt, expiresAt } = value as Partial<SentEntry>;
  return (
    validAttempt({ key, body }) &&
    validReceipt(receipt) &&
    typeof expiresAt === 'number' &&
    Number.isSafeInteger(expiresAt) &&
    expiresAt > now &&
    expiresAt <= now + SENT_TTL_MS
  );
}

function readAll(store: Storage, point: string, now: number): SentEntry[] {
  try {
    const value: unknown = JSON.parse(store.getItem(slot(point)) ?? '[]');
    return Array.isArray(value) ? value.filter((entry) => valid(entry, now)) : [];
  } catch {
    return [];
  }
}

/** The recorded draft with this key, if this browser saw it recorded. */
export function findSent(
  point: string | null,
  key: string | undefined,
  now = Date.now(),
): SentEntry | undefined {
  const store = storage();
  if (!store || point === null || !key) return undefined;
  const lower = key.toLowerCase();
  return readAll(store, point, now).find((entry) => entry.key.toLowerCase() === lower);
}

export function recordSent(
  point: string | null,
  entry: Omit<SentEntry, 'expiresAt'>,
  now = Date.now(),
): void {
  const store = storage();
  if (!store || point === null) return;
  const kept = readAll(store, point, now).filter((e) => e.key !== entry.key);
  const next = [...kept, { ...entry, expiresAt: now + SENT_TTL_MS }].slice(-MAX_ENTRIES);
  try {
    store.setItem(slot(point), JSON.stringify(next));
  } catch {}
}

/** Whether two baskets are the same order as the guest sees it: lines, note and payment. */
export function sameBasket(a: Basket, b: Basket): boolean {
  const shape = (basket: Basket) =>
    JSON.stringify([
      basket.items.map((line) => [
        line.productId,
        line.expectedUnitMinor,
        line.quantity,
        line.note,
        selectionKey(line.selections),
      ]),
      basket.note,
      basket.payment,
    ]);
  return shape(a) === shape(b);
}
