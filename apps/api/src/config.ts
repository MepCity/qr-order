import { isIP } from 'node:net';
import { ORDER_BODY_LIMIT_BYTES } from '@qr/domain';
import { z } from 'zod';
import { readHooksConfig, type HooksConfig } from './hooks/hooks-config.js';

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
  /** Guest service call writes, per client address. */
  readonly callsPerClient: BucketConfig;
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

/** The staff session cookie; see docs/kimlik-ve-yonetim.md. */
export interface StaffCookieConfig {
  /** `__Host-qr-staff`, or `qr-staff` in the local insecure mode (browsers refuse the prefix without Secure). */
  readonly name: string;
  readonly secure: boolean;
}

export interface AdminLimitConfig {
  /** Login and password change attempts, per client address. Checked before the body is read. */
  readonly loginPerClient: BucketConfig;
  /**
   * Login attempts per account and client address (hash of the typed address plus the client),
   * and password changes per user and client. Refused when empty.
   */
  readonly loginPerAccountClient: BucketConfig;
  /**
   * Login attempts per account from every address together. Never refuses: when empty, a login
   * waits for the next token (at most LOGIN_SLOWDOWN_MAX_MS), so nobody can lock a victim out.
   */
  readonly loginPerAccount: BucketConfig;
  /** Every other admin request, per client address. */
  readonly adminPerClient: BucketConfig;
  readonly maxKeys: number;
}

export interface StaffConfig {
  /** The qr_staff role: a pool of its own, never the guest API's. */
  readonly database: DatabaseConfig;
  /** The only origin allowed to send state-changing admin requests (exact match). */
  readonly panelOrigin: string;
  readonly cookie: StaffCookieConfig;
  /** Password derivations running at once; more wait in a bounded queue. */
  readonly derivations: { readonly concurrency: number; readonly queue: number };
  readonly limits: AdminLimitConfig;
  /**
   * Whether staff mail (invitations, password resets) is delivered. The database queues each mail
   * with its token; the worker's mail command delivers it as qr_mailer, never this process.
   * The same variable as the worker's (apps/worker/src/mail.ts). `disabled`, the default: the API
   * refuses to create invitations and resets (503 MAIL_DISABLED) instead of queueing mail nobody
   * delivers. `log`: delivery is the worker's logging adapter, which itself refuses to run outside
   * local mode or for a panel that is not on a loopback address.
   */
  readonly mail: 'log' | 'disabled';
}

/** Live stream settings (docs/api.md, canlı akış). */
export interface FeedConfig {
  /** Heartbeat comment interval; 20 s, shortened only by the lab (QR_FEED_HEARTBEAT_MS). */
  readonly heartbeatMs: number;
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
  readonly staff: StaffConfig;
  readonly feed: FeedConfig;
  /** The payment notification endpoint; null when not configured (it answers 503). */
  readonly hooks: HooksConfig | null;
  /**
   * The storefront origin used to build the 303 redirect of POST /v1/pay/:returnCode
   * (`{paymentsReturnBase}/odeme/{returnCode}`), never read from Host. Null when unset (503).
   */
  readonly paymentsReturnBase: string | null;
  /**
   * The public origin providers notify (`{paymentsHookBase}/v1/hooks/payments/{account id}`), the
   * same QR_PAYMENTS_HOOK_BASE the payments service reads. Shown to the owner as the account's
   * notification URL; null when unset (no URL is shown).
   */
  readonly paymentsHookBase: string | null;
}

export const RATE_LIMIT_DEFAULTS: RateLimitConfig = Object.freeze({
  sessionPerClient: Object.freeze({ capacity: 10, perMinute: 10 }),
  sessionPerPoint: Object.freeze({ capacity: 30, perMinute: 30 }),
  callsPerClient: Object.freeze({ capacity: 20, perMinute: 20 }),
  guestPerClient: Object.freeze({ capacity: 120, perMinute: 120 }),
  guestPerPoint: Object.freeze({ capacity: 240, perMinute: 240 }),
  unresolved: Object.freeze({ capacity: 30, perMinute: 30 }),
  maxKeys: 50_000,
});

export const ADMIN_LIMIT_DEFAULTS: AdminLimitConfig = Object.freeze({
  loginPerClient: Object.freeze({ capacity: 10, perMinute: 5 }),
  loginPerAccountClient: Object.freeze({ capacity: 5, perMinute: 1 }),
  loginPerAccount: Object.freeze({ capacity: 50, perMinute: 10 }),
  adminPerClient: Object.freeze({ capacity: 120, perMinute: 120 }),
  maxKeys: 50_000,
});

/**
 * Settings that weaken security for local development and tests. Any mode but `local` refuses
 * to start with one of them set, whatever its value; checked before anything else.
 */
export const LOCAL_ONLY_VARIABLES = ['QR_STAFF_COOKIE_INSECURE', 'QR_FEED_HEARTBEAT_MS'] as const;

/** The production heartbeat of the live stream (docs/operasyon.md, kabul ölçütleri). */
export const FEED_HEARTBEAT_MS = 20_000;

const postgresUrl = z
  .string()
  .refine((value) => URL.canParse(value) && /^postgres(ql)?:$/.test(new URL(value).protocol));

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

/** An origin exactly as a browser sends it: scheme, host and port, nothing else. */
const origin = z
  .string()
  .refine(
    (value) =>
      URL.canParse(value) &&
      new URL(value).origin === value &&
      ['http:', 'https:'].includes(new URL(value).protocol),
  );

/**
 * The payments service's rule for QR_PAYMENTS_HOOK_BASE (apps/worker/src/payments/config.ts): an
 * origin without path, query or credentials; https, or http on loopback in local mode.
 */
function readHookBase(raw: string | undefined, local: boolean): string | null {
  if (raw === undefined) return null;
  if (!URL.canParse(raw)) throw new ConfigError(['QR_PAYMENTS_HOOK_BASE']);
  const url = new URL(raw);
  const plainOrigin = url.origin === raw.replace(/\/$/, '') && !url.username && !url.password;
  const allowed =
    url.protocol === 'https:' ||
    (url.protocol === 'http:' && local && LOOPBACK_HOSTS.has(url.hostname));
  if (!plainOrigin || !allowed) throw new ConfigError(['QR_PAYMENTS_HOOK_BASE']);
  return url.origin;
}

const environment = z.object({
  // Only local demo and test runs exist so far. Anything else must fail at startup.
  QR_MODE: z.literal('local'),
  QR_DEMO_DATABASE: postgresUrl,
  QR_STAFF_DATABASE: postgresUrl,
  QR_PANEL_ORIGIN: origin,
  QR_STAFF_COOKIE_INSECURE: z.literal('1').optional(),
  QR_MAIL_MODE: z.enum(['log', 'disabled']).default('disabled'),
  // Lab only: a shorter stream heartbeat, so the browser tests can measure several heartbeats
  // through the panel proxy in seconds. Never longer than the production interval.
  QR_FEED_HEARTBEAT_MS: z.coerce.number().int().min(250).max(FEED_HEARTBEAT_MS).optional(),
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
  QR_PAYMENTS_RETURN_BASE: origin.optional(),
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

/** Refuses the local-only settings outside local mode (production in particular). */
export function refuseLocalOnly(env: Readonly<Record<string, string | undefined>>): void {
  if (env.QR_MODE === 'local') return;
  const present = LOCAL_ONLY_VARIABLES.filter((name) => env[name] !== undefined);
  if (present.length) throw new ConfigError(present, 'local mode only');
}

const databaseLimits = (url: string): DatabaseConfig =>
  Object.freeze({
    url,
    poolMax: 10,
    connectionTimeoutMs: 4000,
    statementTimeoutMs: 5000,
    lockTimeoutMs: 2000,
    idleInTransactionTimeoutMs: 15000,
  });

export function loadConfig(env: Readonly<Record<string, string | undefined>>): AppConfig {
  refuseLocalOnly(env);
  const result = environment.safeParse(env);
  if (!result.success) {
    throw new ConfigError([...new Set(result.error.issues.map((i) => String(i.path[0])))]);
  }
  const { QR_DEMO_DATABASE: url, PORT: port, QR_RATE_LIMIT_FACTOR: factor } = result.data;
  // Pinning proxy addresses without a secret would silently trust nobody.
  if (result.data.QR_TRUST_PROXY_ADDRESSES && !result.data.QR_TRUST_PROXY_SECRET)
    throw new ConfigError(['QR_TRUST_PROXY_ADDRESSES'], 'requires QR_TRUST_PROXY_SECRET');
  const panelOrigin = result.data.QR_PANEL_ORIGIN;
  const insecure = result.data.QR_STAFF_COOKIE_INSECURE === '1';
  const panel = new URL(panelOrigin);
  // A Secure cookie needs an https panel; plain http is for a panel on this machine only.
  if (insecure && !(panel.protocol === 'http:' && LOOPBACK_HOSTS.has(panel.hostname)))
    throw new ConfigError(
      ['QR_STAFF_COOKIE_INSECURE'],
      'requires an http loopback QR_PANEL_ORIGIN',
    );
  if (!insecure && panel.protocol !== 'https:')
    throw new ConfigError(['QR_PANEL_ORIGIN'], 'must be https unless QR_STAFF_COOKIE_INSECURE=1');
  const hooks = readHooksConfig(env, (bucket) => scaled(bucket, factor), databaseLimits);
  if (hooks !== null && 'reason' in hooks) throw new ConfigError(hooks.variables, hooks.reason);
  // The storefront origin the provider's return lands on (`/v1/pay/{code}` → 303 there). The
  // payments service builds the provider's return URL from the same variable: both processes must
  // be given the same value (README, "Tahsilat"). Required as soon as payments are configured.
  const paymentsReturnBase = result.data.QR_PAYMENTS_RETURN_BASE ?? null;
  if (hooks !== null && paymentsReturnBase === null)
    throw new ConfigError(['QR_PAYMENTS_RETURN_BASE'], 'required with QR_PAYMENTS_PUBLIC_KEY');
  if (paymentsReturnBase !== null) {
    const returnUrl = new URL(paymentsReturnBase);
    const localLoopback = result.data.QR_MODE === 'local' && LOOPBACK_HOSTS.has(returnUrl.hostname);
    if (returnUrl.protocol === 'http:' && !localLoopback) {
      throw new ConfigError(
        ['QR_PAYMENTS_RETURN_BASE'],
        'must be https unless loopback in local mode',
      );
    }
  }
  const paymentsHookBase = readHookBase(env.QR_PAYMENTS_HOOK_BASE, result.data.QR_MODE === 'local');
  const d = RATE_LIMIT_DEFAULTS;
  const a = ADMIN_LIMIT_DEFAULTS;
  return Object.freeze({
    mode: 'local',
    host: '127.0.0.1',
    port,
    bodyLimit: ORDER_BODY_LIMIT_BYTES,
    database: databaseLimits(url),
    rateLimits: Object.freeze({
      sessionPerClient: scaled(d.sessionPerClient, factor),
      sessionPerPoint: scaled(d.sessionPerPoint, factor),
      callsPerClient: scaled(d.callsPerClient, factor),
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
    staff: Object.freeze({
      database: databaseLimits(result.data.QR_STAFF_DATABASE),
      panelOrigin,
      cookie: Object.freeze(
        insecure ? { name: 'qr-staff', secure: false } : { name: '__Host-qr-staff', secure: true },
      ),
      derivations: Object.freeze({ concurrency: 2, queue: 16 }),
      limits: Object.freeze({
        // The lab factor only widens the per-address buckets: every lab browser is 127.0.0.1.
        loginPerClient: scaled(a.loginPerClient, factor),
        loginPerAccountClient: a.loginPerAccountClient,
        loginPerAccount: a.loginPerAccount,
        adminPerClient: scaled(a.adminPerClient, factor),
        maxKeys: a.maxKeys,
      }),
      mail: result.data.QR_MAIL_MODE,
    }),
    feed: Object.freeze({ heartbeatMs: result.data.QR_FEED_HEARTBEAT_MS ?? FEED_HEARTBEAT_MS }),
    hooks,
    paymentsReturnBase,
    paymentsHookBase,
  });
}
