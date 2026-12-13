import { validAttempt, type Attempt, type Cart } from './cart';
import { STORAGE_PREFIX } from './storageSlot';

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
 * `point` is the storage slot of the point (storageSlot.ts), never the QR token. The version is in
 * STORAGE_PREFIX, with the rule for changing what is stored.
 */
const slot = (point: string) => STORAGE_PREFIX.pending + point;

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
 * How this tab's cart stands to an unresolved attempt stored by a tab of the point:
 * - own: the tab has its own pending attempt, which wins.
 * - adopt: the stored attempt is this draft's (same key: a copy of it was sent from another tab)
 *   or the tab has no draft (a fresh tab, e.g. the QR code scanned again). The tab takes the
 *   attempt over, because it may already be recorded and only a replay under its key is safe.
 * - elsewhere: the tab holds another draft. It keeps it; the guest is told that another order
 *   from this device is still being confirmed and sends this one once that one is settled.
 * - none: nothing stored.
 */
export type PendingMatch = 'own' | 'adopt' | 'elsewhere' | 'none';

export function matchPending(cart: Cart, stored: StoredPending | undefined): PendingMatch {
  if (cart.pending) return 'own';
  if (!stored) return 'none';
  const sameDraft = !!cart.draftKey && cart.draftKey.toLowerCase() === stored.key.toLowerCase();
  return sameDraft || cart.items.length === 0 ? 'adopt' : 'elsewhere';
}

/** This tab's cart with the stored attempt taken over, when matchPending says to adopt it. */
export function adoptPending(cart: Cart, stored: StoredPending | undefined): Cart {
  if (!stored || matchPending(cart, stored) !== 'adopt') return cart;
  return {
    ...cart,
    items: [...stored.body.items],
    note: stored.body.note,
    method: stored.body.payment,
    token: stored.token,
    tokenExpiresAt: stored.expiresAt,
    draftKey: stored.key,
    pending: {
      key: stored.key,
      body: stored.body,
      ...(stored.deltas ? { deltas: stored.deltas } : {}),
    },
  };
}
