import { SealingKeyError, parsePublicKey, type PublicSealingKey } from '@qr/payments';
import type { BucketConfig, DatabaseConfig } from '../config.js';

/**
 * The payment notification endpoint's settings (docs/tahsilat.md "G2a"). The endpoint connects as
 * qr_hooks through a pool of its own and seals what it stores with the public key; it never holds
 * a private key (a configured one refuses startup) and never verifies a signature.
 */
export interface HooksConfig {
  readonly database: DatabaseConfig;
  readonly publicKey: PublicSealingKey;
  /**
   * Per client address (as the API's proxy trust resolves it): requests that name no account
   * with a notification profile, or carry a malformed envelope. Only misses are charged, so a
   * provider's genuine notifications (whose address many tenants share) are never throttled;
   * storage is bounded per account by the database instead (PAYMENT_LIMITS.receivedEventsPerAccount).
   */
  readonly misses: BucketConfig;
  readonly maxKeys: number;
}

export const HOOK_LIMIT_DEFAULTS = Object.freeze({
  misses: Object.freeze({ capacity: 30, perMinute: 30 }),
  maxKeys: 50_000,
});

/**
 * The prefix of variables only the payments service may hold (QR_PAYMENTS_PRIVATE_KEYS and any
 * variant of it); the API refuses to start with any of them, whatever its value.
 */
export const SERVICE_ONLY_PREFIX = 'QR_PAYMENTS_PRIVATE';

export type HooksProblem = { readonly variables: readonly string[]; readonly reason: string };

const isPostgresUrl = (value: string) =>
  URL.canParse(value) && /^postgres(ql)?:$/.test(new URL(value).protocol);

/**
 * Both QR_HOOKS_DATABASE and QR_PAYMENTS_PUBLIC_KEY, or neither (then the endpoint answers 503
 * and stores nothing). Returns the settings, null, or the problem (the caller raises it).
 */
export function readHooksConfig(
  env: Readonly<Record<string, string | undefined>>,
  limits: (bucket: BucketConfig) => BucketConfig,
  database: (url: string) => DatabaseConfig,
): HooksConfig | null | HooksProblem {
  const held = Object.keys(env)
    .filter((name) => name.toUpperCase().startsWith(SERVICE_ONLY_PREFIX) && env[name] !== undefined)
    .sort();
  if (held.length)
    return { variables: held, reason: 'the payments service holds the private keys' };
  const url = env.QR_HOOKS_DATABASE;
  const key = env.QR_PAYMENTS_PUBLIC_KEY;
  if (url === undefined && key === undefined) return null;
  if (url === undefined || key === undefined)
    return {
      variables: [url === undefined ? 'QR_HOOKS_DATABASE' : 'QR_PAYMENTS_PUBLIC_KEY'],
      reason:
        'set together with ' + (url === undefined ? 'QR_PAYMENTS_PUBLIC_KEY' : 'QR_HOOKS_DATABASE'),
    };
  if (!isPostgresUrl(url) || decodeURIComponent(new URL(url).username) !== 'qr_hooks')
    return { variables: ['QR_HOOKS_DATABASE'], reason: 'a qr_hooks connection' };
  let publicKey: PublicSealingKey;
  try {
    publicKey = parsePublicKey(key);
  } catch (error) {
    if (!(error instanceof SealingKeyError)) throw error;
    return { variables: ['QR_PAYMENTS_PUBLIC_KEY'], reason: 'v<version>:<key>' };
  }
  return Object.freeze({
    database: Object.freeze({ ...database(url), poolMax: 4 }),
    publicKey,
    misses: limits(HOOK_LIMIT_DEFAULTS.misses),
    maxKeys: HOOK_LIMIT_DEFAULTS.maxKeys,
  });
}
