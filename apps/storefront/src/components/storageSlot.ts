import { sha256 } from './sha256';

/*
 * Browser storage keys for a point. They must not contain the QR token: it is a bearer
 * credential for the point, and storage outlives the visit (localStorage indefinitely). The key
 * is a SHA-256 prefix of the token instead: stable per point, so every tab of the same point
 * finds the same cart and pending order, and not reversible to the token.
 */

/** v2 keys held the QR token; v3 entries hold lines without selections (cart.ts, pending.ts). */
const LEGACY = /^qr:(cart|pending):v[23]:/;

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
