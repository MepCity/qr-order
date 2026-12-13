import { sha256 } from './sha256';

/*
 * Browser storage keys for a point. They must not contain the QR token: it is a bearer
 * credential for the point, and storage outlives the visit (localStorage indefinitely). The key
 * is a SHA-256 prefix of the token instead: stable per point, so every tab of the same point
 * finds the same cart and pending order, and not reversible to the token.
 */

/**
 * Prefixes of what this app keeps in browser storage, each with the version of its stored shape.
 *
 * Rule: a change to a stored shape that an older record does not satisfy (a field becomes
 * required, changes meaning or goes away) bumps that record's version here, and the old prefix
 * joins LEGACY, so forgetLegacyKeys removes it at the next start instead of a reader dropping it
 * silently later (readers validate strictly: an invalid cart is replaced by an empty one, pending
 * attempt included). Readers never read another version than the current one.
 *
 * cart/pending v2: keys held the QR token. v3: lines without selections. v4: attempts without the
 * confirmed currency, carts without a draft key. sent v1: the whole basket instead of a digest.
 */
export const STORAGE_PREFIX = {
  cart: 'qr:cart:v5:',
  pending: 'qr:pending:v5:',
  sent: 'qr:sent:v2:',
} as const;
const LEGACY = /^qr:(?:(?:cart|pending):v[234]|sent:v1):/;

async function digest(data: Uint8Array<ArrayBuffer>): Promise<Uint8Array> {
  // Web Crypto exists only in secure contexts; plain http to a LAN address (a phone trying the
  // local demo) has none. The fallback computes the same digest, so the slot never differs.
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    try {
      return new Uint8Array(await crypto.subtle.digest('SHA-256', data));
    } catch {}
  }
  return sha256(data);
}

/** 128 bits of SHA-256("qr-storage:" + token) as hex: the same in every browser context. */
export async function storageSlot(code: string): Promise<string> {
  const hash = await digest(new TextEncoder().encode('qr-storage:' + code));
  return Array.from(hash.slice(0, 16), (n) => n.toString(16).padStart(2, '0')).join('');
}

/** Removes entries written under old keys (token-bearing or an old shape), for every point. */
export function forgetLegacyKeys(
  stores: readonly (() => Storage)[] = [() => localStorage, () => sessionStorage],
): void {
  for (const open of stores) {
    try {
      const store = open();
      const doomed: string[] = [];
      for (let i = 0; i < store.length; i++) {
        const key = store.key(i);
        if (key !== null && LEGACY.test(key)) doomed.push(key);
      }
      for (const key of doomed) store.removeItem(key);
    } catch {}
  }
}
