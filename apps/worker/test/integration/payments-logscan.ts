import type { Stack } from './payments-stack.js';

/**
 * Strings that must never appear in a log line of the API, the payments service or the
 * simulator: credentials (merchant secrets, the private key, database passwords), signatures
 * and notification bodies, and whatever buyer data the test put in. Returns the offending
 * markers (by name, never their values).
 */
export function leaks(s: Stack, extra: Record<string, string> = {}): string[] {
  const markers: Record<string, string> = { ...extra };
  markers.privateKey = s.keys.privateKey.slice(3);
  markers.secretA = s.a.merchant.secret;
  markers.secretB = s.b.merchant.secret;
  for (const role of ['runtime', 'staff', 'payments', 'hooks', 'owner', 'superuser'] as const)
    markers['password:' + role] = decodeURIComponent(new URL(s.db.url(role)).password);
  for (const [i, n] of s.sim.notifier.sent.entries()) {
    markers['signature' + i] = n.signature;
    markers['body' + i] = n.body;
  }
  const text = s.logs.join('\n');
  return Object.entries(markers)
    .filter(([, value]) => value.length >= 8 && text.includes(value))
    .map(([name]) => name);
}
