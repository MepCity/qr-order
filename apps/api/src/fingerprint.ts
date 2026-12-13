import { normalizeNote } from '@qr/domain';
import { sha256Hex } from './hash.js';
import type { Basket } from './requests.js';

/**
 * Identifies the content of an order request so a retry with the same Idempotency-Key can be
 * told apart from a different request reusing the key.
 *
 * Built from an explicit, positional list of fields rather than the parsed object, so key
 * order, schema defaults and fields added later cannot change it. A new field that changes
 * what is ordered requires a new version prefix; rows keep the version they were written with.
 * v2: policyVersion became the settings version string.
 */
export function fingerprint(input: Basket): string {
  const canonical = [
    input.payment,
    input.policyVersion,
    normalizeNote(input.note),
    input.items.map((i) => [i.productId, i.expectedUnitMinor, i.quantity, normalizeNote(i.note)]),
  ];
  return 'v2:' + sha256Hex(JSON.stringify(canonical));
}
