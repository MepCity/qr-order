import { REQUEST_KEY, validReceipt, type Basket, type Receipt } from './cart';
import { selectionKey } from './options';
import { sha256 } from './sha256';
import { STORAGE_PREFIX } from './storageSlot';

/*
 * Drafts this browser has seen recorded, per service point. A tab opened from another one holds
 * a copy of its draft and its key (cart.ts draftKey). Before sending, a tab looks its key up
 * here: the same order is shown as already placed instead of being sent again, and a copy that
 * was changed afterwards is told so and gets a new key.
 *
 * Kept in localStorage, so every tab of the point sees it, and so kept small and short-lived:
 * the order itself only as a digest (notes may say more about a guest than a receipt needs to be
 * kept for), the last few entries, each no longer than a pending attempt may live and never past
 * the guest session it was recorded in. Expired entries are deleted, in every slot, when the
 * storefront starts and whenever one is recorded. What is read back is validated strictly:
 * storage is not trusted.
 */
export const SENT_TTL_MS = 4 * 60 * 60 * 1000;
const MAX_ENTRIES = 5;
const DIGEST = /^[a-f0-9]{64}$/;

export type SentEntry = { key: string; digest: string; receipt: Receipt; expiresAt: number };

const slot = (point: string) => STORAGE_PREFIX.sent + point;

function storage(): Storage | undefined {
  try {
    return localStorage;
  } catch {
    return undefined;
  }
}

function valid(value: unknown, now: number): value is SentEntry {
  if (!value || typeof value !== 'object') return false;
  const { key, digest, receipt, expiresAt } = value as Partial<SentEntry>;
  return (
    typeof key === 'string' &&
    REQUEST_KEY.test(key) &&
    typeof digest === 'string' &&
    DIGEST.test(digest) &&
    validReceipt(receipt) &&
    typeof expiresAt === 'number' &&
    Number.isSafeInteger(expiresAt) &&
    expiresAt > now &&
    expiresAt <= now + SENT_TTL_MS
  );
}

/** The live entries stored under `name`, keeping only their known fields. */
function readEntries(store: Storage, name: string, now: number): SentEntry[] {
  try {
    const value: unknown = JSON.parse(store.getItem(name) ?? '[]');
    if (!Array.isArray(value)) return [];
    return value
      .filter((entry) => valid(entry, now))
      .map(({ key, digest, receipt, expiresAt }: SentEntry) => ({
        key,
        digest,
        receipt,
        expiresAt,
      }));
  } catch {
    return [];
  }
}

function writeEntries(store: Storage, name: string, entries: SentEntry[]): void {
  try {
    if (entries.length) store.setItem(name, JSON.stringify(entries));
    else store.removeItem(name);
  } catch {}
}

/**
 * Deletes what has expired or cannot be read in every point's slot (and slots of an older
 * format), so nothing outlives its use even at points this browser never opens again.
 */
export function purgeSent(now = Date.now(), store = storage()): void {
  if (!store) return;
  try {
    const names: string[] = [];
    for (let i = 0; i < store.length; i++) {
      const name = store.key(i);
      if (name?.startsWith('qr:sent:')) names.push(name);
    }
    for (const name of names) {
      if (!name.startsWith(STORAGE_PREFIX.sent)) {
        store.removeItem(name);
        continue;
      }
      const raw = store.getItem(name);
      const kept = readEntries(store, name, now);
      if (JSON.stringify(kept) !== raw) writeEntries(store, name, kept);
    }
  } catch {}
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
  return readEntries(store, slot(point), now).find((entry) => entry.key.toLowerCase() === lower);
}

/**
 * Remembers that the draft `key` was recorded as `body`, until `sessionExpiresAt` (the guest
 * session it was sent with, when known) or SENT_TTL_MS, whichever comes first.
 */
export function recordSent(
  point: string | null,
  entry: { key: string; body: Basket; receipt: Receipt; sessionExpiresAt?: number | undefined },
  now = Date.now(),
): void {
  const store = storage();
  if (!store || point === null) return;
  purgeSent(now, store);
  const expiresAt = Math.min(now + SENT_TTL_MS, entry.sessionExpiresAt ?? Infinity);
  if (!(expiresAt > now)) return;
  const kept = readEntries(store, slot(point), now).filter((e) => e.key !== entry.key);
  const next = {
    key: entry.key,
    digest: basketDigest(entry.key, entry.body),
    receipt: entry.receipt,
    expiresAt,
  };
  writeEntries(store, slot(point), [...kept, next].slice(-MAX_ENTRIES));
}

/**
 * The order as the guest confirmed it (lines, note, payment and currency; not the menu version it
 * was confirmed against), hashed with its key: equal drafts under one key have equal digests.
 */
export function basketDigest(key: string, basket: Basket): string {
  const shape = JSON.stringify([
    key.toLowerCase(),
    basket.items.map((line) => [
      line.productId,
      line.expectedUnitMinor,
      line.quantity,
      line.note,
      selectionKey(line.selections),
    ]),
    basket.note,
    basket.payment,
    basket.currency,
  ]);
  const hash = sha256(new TextEncoder().encode('qr-sent:' + shape));
  return Array.from(hash, (n) => n.toString(16).padStart(2, '0')).join('');
}

/** Whether `basket` is the order recorded in `entry`. */
export const sameBasket = (entry: Pick<SentEntry, 'key' | 'digest'>, basket: Basket): boolean =>
  entry.digest === basketDigest(entry.key, basket);
