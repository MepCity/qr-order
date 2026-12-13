import { validAttempt, type Attempt, type Cart } from './cart';

/*
 * An order whose response was lost must be replayed with the same Idempotency-Key, or the
 * server may record it twice. Tab storage alone loses that key when the guest re-scans the QR
 * code in a new tab, so the unresolved attempt is also kept in localStorage, per service point.
 *
 * The guest token is stored with it, on purpose: request keys are unique per visit, and a fresh
 * session may belong to a later visit, where the replay would be a brand-new order. The entry exists
 * only while an attempt is unresolved, is removed as soon as the server answers definitively,
 * and expires with the token (never later than the 4 hour session lifetime).
 */
export const PENDING_TTL_MS = 4 * 60 * 60 * 1000;
const TOKEN = /^[a-f0-9]{64}$/;

export type StoredPending = Attempt & { token: string; expiresAt: number };

/**
 * `point` is the storage slot of the point (storageSlot.ts), never the QR token. v4: lines carry
 * selections; an entry in an older shape is discarded (validAttempt, forgetLegacyKeys).
 */
const slot = (point: string) => 'qr:pending:v4:' + point;

function storage(point: string | null): Storage | undefined {
  if (point === null) return undefined;
  try {
    return localStorage;
  } catch {
    return undefined;
  }
}

export function pendingExpiry(now: number, tokenExpiresAt?: number) {
  const limit = now + PENDING_TTL_MS;
  return tokenExpiresAt === undefined ? limit : Math.min(limit, tokenExpiresAt);
}

export function savePending(point: string | null, entry: StoredPending): boolean {
  const store = storage(point);
  if (!store || point === null) return false;
  try {
    store.setItem(slot(point), JSON.stringify(entry));
    return true;
  } catch {
    return false;
  }
}

export function readPending(point: string | null, now = Date.now()): StoredPending | undefined {
  const store = storage(point);
  if (!store || point === null) return undefined;
  try {
    const raw = store.getItem(slot(point));
    if (!raw) return undefined;
    const value: unknown = JSON.parse(raw);
    if (
      validAttempt(value) &&
      typeof (value as StoredPending).token === 'string' &&
      TOKEN.test((value as StoredPending).token) &&
      Number.isSafeInteger((value as StoredPending).expiresAt) &&
      (value as StoredPending).expiresAt > now &&
      (value as StoredPending).expiresAt <= now + PENDING_TTL_MS
    ) {
      const { key, body, deltas, token, expiresAt } = value as StoredPending;
      return { key, body, ...(deltas ? { deltas } : {}), token, expiresAt };
    }
  } catch {}
  try {
    store.removeItem(slot(point));
  } catch {}
  return undefined;
}

/** Removes the stored attempt only if it is still the one this tab resolved. */
export function clearPending(point: string | null, key: string | undefined) {
  const store = storage(point);
  if (!store || point === null) return;
  try {
    const raw = store.getItem(slot(point));
    if (!raw) return;
    const stored = JSON.parse(raw) as { key?: unknown } | null;
    if (!key || stored?.key === key || !validAttempt(stored)) store.removeItem(slot(point));
  } catch {
    try {
      store.removeItem(slot(point));
    } catch {}
  }
}

/**
 * Combines this tab's cart with an unresolved attempt from another tab. The tab's own pending
 * attempt wins. Otherwise the stored attempt replaces the draft, because it is what the server
 * may already have recorded and the only thing that can safely be retried.
 */
export function adoptPending(cart: Cart, stored: StoredPending | undefined): Cart {
  if (cart.pending || !stored) return cart;
  return {
    ...cart,
    items: [...stored.body.items],
    note: stored.body.note,
    method: stored.body.payment,
    token: stored.token,
    tokenExpiresAt: stored.expiresAt,
    pending: {
      key: stored.key,
      body: stored.body,
      ...(stored.deltas ? { deltas: stored.deltas } : {}),
    },
  };
}
