import { isIP } from 'node:net';
import { ORDER_BODY_LIMIT_BYTES } from '@qr/domain';
import { z } from 'zod';

export interface DatabaseConfig {
  readonly url: string;
  readonly poolMax: number;
  readonly connectionTimeoutMs: number;
  /** Upper bound for any single statement. */
  readonly statementTimeoutMs: number;
  /** A statement waiting for a row lock (the visit row of an order) gives up instead of queueing. */
  readonly lockTimeoutMs: number;
  /** The server ends a session whose transaction stalls, returning the connection slot. */
  readonly idleInTransactionTimeoutMs: number;
}

/** A token bucket: `capacity` requests at once, refilled at `perMinute`. */
export interface BucketConfig {
  readonly capacity: number;
  readonly perMinute: number;
}

export interface RateLimitConfig {
  /** Opening a guest session, per client address. */
  readonly sessionPerClient: BucketConfig;
  /** Opening a guest session, per service point (whoever asks). */
  readonly sessionPerPoint: BucketConfig;
  /** Every other guest request, per client address. */
  readonly guestPerClient: BucketConfig;
  /** Every guest request whose client address is unknown, per service point. */
  readonly guestPerPoint: BucketConfig;
  /** Requests with an unknown client address and a token that names no point: one shared bucket. */
  readonly unresolved: BucketConfig;
  /** Keys kept per bucket family; the least recently used key is dropped beyond this. */
  readonly maxKeys: number;
}

/**
 * Who may tell the API the client's address. By default nobody: the API uses the socket address
 * and ignores X-Forwarded-For and every other forwarding header. When `secret` is set, a request
 * carrying it in `X-QR-Proxy-Secret` (and, if `addresses` is not empty, arriving from one of
 * them) is trusted to name the client in `X-QR-Client-Address`, as exactly one address.
 */
export interface ProxyTrustConfig {
  readonly secret: string | null;
  readonly addresses: readonly string[];
}

export interface AppConfig {
  readonly mode: 'local';
  readonly host: '127.0.0.1';
  readonly port: number;
  /** Bytes; derived from the order schema limits (ORDER_BODY_LIMIT_BYTES in @qr/domain). */
  readonly bodyLimit: number;
  readonly database: DatabaseConfig;
  readonly rateLimits: RateLimitConfig;
  readonly proxy: ProxyTrustConfig;
}

export const RATE_LIMIT_DEFAULTS: RateLimitConfig = Object.freeze({
  sessionPerClient: Object.freeze({ capacity: 10, perMinute: 10 }),
  sessionPerPoint: Object.freeze({ capacity: 30, perMinute: 30 }),
  guestPerClient: Object.freeze({ capacity: 120, perMinute: 120 }),
  guestPerPoint: Object.freeze({ capacity: 240, perMinute: 240 }),
  unresolved: Object.freeze({ capacity: 30, perMinute: 30 }),
  maxKeys: 50_000,
});

const environment = z.object({
  // Only local demo and test runs exist so far. Anything else must fail at startup.
  QR_MODE: z.literal('local'),
  QR_DEMO_DATABASE: z
    .string()
    .refine((value) => URL.canParse(value) && /^postgres(ql)?:$/.test(new URL(value).protocol)),
  PORT: z.coerce.number().int().min(1).max(65535).default(3180),
  // Multiplies every rate limit. The local lab raises it because all browsers share 127.0.0.1.
  QR_RATE_LIMIT_FACTOR: z.coerce.number().min(0.01).max(1000).default(1),
  QR_TRUST_PROXY_SECRET: z
    .string()
    .regex(/^[A-Za-z0-9_-]{32,256}$/)
    .optional(),
  QR_TRUST_PROXY_ADDRESSES: z
    .string()
    .refine((value) => value === '' || value.split(',').every((entry) => isIP(entry.trim()) !== 0))
    .optional(),
});

export class ConfigError extends Error {
  constructor(
    readonly variables: readonly string[],
    reason?: string,
  ) {
    // Never echo values: the database URL carries a password.
    super(
      `Invalid configuration: ${variables.join(', ')}${reason ? ' (' + reason + ')' : ''}. ` +
        'Use pnpm demo for local use.',
    );
    this.name = 'ConfigError';
  }
}

const scaled = (bucket: BucketConfig, factor: number): BucketConfig =>
  Object.freeze({
    capacity: Math.max(1, Math.round(bucket.capacity * factor)),
    perMinute: Math.max(1, Math.round(bucket.perMinute * factor)),
  });

export function loadConfig(env: Readonly<Record<string, string | undefined>>): AppConfig {
  const result = environment.safeParse(env);
  if (!result.success) {
    throw new ConfigError([...new Set(result.error.issues.map((i) => String(i.path[0])))]);
  }
  const { QR_DEMO_DATABASE: url, PORT: port, QR_RATE_LIMIT_FACTOR: factor } = result.data;
  // Pinning proxy addresses without a secret would silently trust nobody.
  if (result.data.QR_TRUST_PROXY_ADDRESSES && !result.data.QR_TRUST_PROXY_SECRET)
    throw new ConfigError(['QR_TRUST_PROXY_ADDRESSES'], 'requires QR_TRUST_PROXY_SECRET');
  const d = RATE_LIMIT_DEFAULTS;
  return Object.freeze({
    mode: 'local',
    host: '127.0.0.1',
    port,
    bodyLimit: ORDER_BODY_LIMIT_BYTES,
    database: Object.freeze({
      url,
      poolMax: 10,
      connectionTimeoutMs: 4000,
      statementTimeoutMs: 5000,
      lockTimeoutMs: 2000,
      idleInTransactionTimeoutMs: 15000,
    }),
    rateLimits: Object.freeze({
      sessionPerClient: scaled(d.sessionPerClient, factor),
      sessionPerPoint: scaled(d.sessionPerPoint, factor),
      guestPerClient: scaled(d.guestPerClient, factor),
      guestPerPoint: scaled(d.guestPerPoint, factor),
      unresolved: scaled(d.unresolved, factor),
      maxKeys: d.maxKeys,
    }),
    proxy: Object.freeze({
      secret: result.data.QR_TRUST_PROXY_SECRET ?? null,
      addresses: Object.freeze(
        (result.data.QR_TRUST_PROXY_ADDRESSES ?? '')
          .split(',')
          .map((entry) => entry.trim())
          .filter(Boolean),
      ),
    }),
  });
}
