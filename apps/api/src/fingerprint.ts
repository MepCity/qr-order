import { canonicalSelections, normalizeNote } from '@qr/domain';
import { sha256Hex } from './hash.js';
import type { Basket } from './requests.js';

/*
 * Identifies the content of an order request so a retry with the same Idempotency-Key can be
 * told apart from a different request reusing the key.
 *
 * Each version is built from an explicit, positional list of fields rather than the parsed
 * object, so key order, schema defaults and fields added later cannot change it. A stored round
 * keeps the fingerprint it was written with ("v4:<sha256>"), and a replay is compared under that
 * round's version, never the current one: comparing across versions would call the same order
 * different (REQUEST_KEY_REUSED, which the client treats as definite and answers with a new key,
 * i.e. a second order after a deploy).
 *
 * Adding a version: add it to FINGERPRINTS and make it CURRENT; never remove or change an older
 * one while rounds written with it may still be replayed (a replay is possible as long as its
 * guest session lives). test/unit/fingerprint.test.ts pins every version's output.
 *
 * History (none of these reached a deployed database, so only v4 is kept):
 * v2: policyVersion became the settings version string.
 * v3: each line adds its selections in canonical form (canonicalSelections), so their order
 * does not matter; an omitted list equals an empty one.
 * v4: the currency the guest confirmed follows the policy version.
 */
const FINGERPRINTS = {
  v4: (input: Basket) => [
    input.payment,
    input.policyVersion,
    input.currency,
    normalizeNote(input.note),
    input.items.map((i) => [
      i.productId,
      i.expectedUnitMinor,
      i.quantity,
      normalizeNote(i.note),
      canonicalSelections(i.selections),
    ]),
  ],
} as const satisfies Record<string, (input: Basket) => unknown>;

export type FingerprintVersion = keyof typeof FINGERPRINTS;

/** The version new rounds are written with. */
export const CURRENT_FINGERPRINT: FingerprintVersion = 'v4';

/** The versions this server can compare a replay under. */
export const FINGERPRINT_VERSIONS = Object.keys(FINGERPRINTS) as FingerprintVersion[];

const isVersion = (value: string): value is FingerprintVersion =>
  Object.prototype.hasOwnProperty.call(FINGERPRINTS, value);

export function fingerprint(
  input: Basket,
  version: FingerprintVersion = CURRENT_FINGERPRINT,
): string {
  return version + ':' + sha256Hex(JSON.stringify(FINGERPRINTS[version](input)));
}

/**
 * Whether `input` is the request a stored round was recorded for, compared under the version
 * that round's fingerprint was written with.
 *
 * A stored version this server does not know (a newer server wrote it and this one was rolled
 * back, or an old version was removed too early) cannot be compared: claiming the same order
 * would hand out another order's receipt, claiming a different one would make the client send
 * the draft again under a new key. So it is an error (500), which the client keeps as an
 * unresolved attempt and retries with the same key once a server that knows the version answers.
 */
export function sameRequest(stored: string, input: Basket): boolean {
  const colon = stored.indexOf(':');
  const version = colon > 0 ? stored.slice(0, colon) : '';
  if (!isVersion(version)) throw new UnknownFingerprintVersion(version);
  return fingerprint(input, version) === stored;
}

export class UnknownFingerprintVersion extends Error {
  constructor(readonly version: string) {
    super('Stored round has an unknown fingerprint version: ' + version);
    this.name = 'UnknownFingerprintVersion';
  }
}
