/*
 * Browser storage keys for a point. They must not contain the QR token: it is a bearer
 * credential for the point, and storage outlives the visit (localStorage indefinitely). The key
 * is a SHA-256 prefix of the token instead: stable per point, so every tab of the same point
 * finds the same cart and pending order, and not reversible to the token.
 */

const LEGACY = /^qr:(cart|pending):v2:/;

/** 128 bits of SHA-256(token) as hex, or null where Web Crypto is unavailable (insecure origin). */
export async function storageSlot(code: string): Promise<string | null> {
  try {
    if (typeof crypto === 'undefined' || !crypto.subtle) return null;
    const digest = await crypto.subtle.digest(
      'SHA-256',
      new TextEncoder().encode('qr-storage:' + code),
    );
    return Array.from(new Uint8Array(digest).slice(0, 16), (n) =>
      n.toString(16).padStart(2, '0'),
    ).join('');
  } catch {
    return null;
  }
}

/** Removes entries written under the old, token-bearing keys, for every point. */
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
