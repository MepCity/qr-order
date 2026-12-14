import type { IncomingMessage } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import type { AdminLimitConfig, ProxyTrustConfig } from '../config.js';
import { ApiError } from '../errors.js';
import { sha256Hex } from '../hash.js';
import { addressKey, clientAddress } from '../rate-limit/client-address.js';
import { MemoryTokenBucket, type RateLimiter } from '../rate-limit/token-bucket.js';

export interface AdminLimiters {
  readonly loginPerClient: RateLimiter;
  readonly loginPerAccountClient: RateLimiter;
  readonly loginPerAccount: RateLimiter;
  readonly adminPerClient: RateLimiter;
}

/** Which family of limits an admin route belongs to (see ROUTES in http.ts). */
export type AdminLimit = 'login' | 'admin';

/** The longest an account-wide slowdown holds one login. */
export const LOGIN_SLOWDOWN_MAX_MS = 5_000;

export function memoryAdminLimiters(config: AdminLimitConfig, now?: () => number): AdminLimiters {
  return {
    loginPerClient: new MemoryTokenBucket(config.loginPerClient, config.maxKeys, now),
    loginPerAccountClient: new MemoryTokenBucket(config.loginPerAccountClient, config.maxKeys, now),
    loginPerAccount: new MemoryTokenBucket(config.loginPerAccount, config.maxKeys, now),
    adminPerClient: new MemoryTokenBucket(config.adminPerClient, config.maxKeys, now),
  };
}

function enforce(limiter: RateLimiter, key: string): void {
  const decision = limiter.take(key);
  if (!decision.allowed)
    throw new ApiError(429, 'RATE_LIMITED', undefined, decision.retryAfterSeconds);
}

// Requests whose client address is unknown share one bucket per family, never none.
const UNKNOWN_CLIENT = 'unknown-client';

/**
 * Admin rate limits, all before any key derivation:
 * - per client address, before the body is read (admit);
 * - per account and client address once the account is known (refused when empty), so one client
 *   cannot guess at an account quickly while another client's logins to it stay unaffected;
 * - per account from every client together, which only slows (login): a flood from many addresses
 *   delays the victim's own login by at most LOGIN_SLOWDOWN_MAX_MS, never refuses it.
 * The database throttles every account again (identity.login_throttle), whoever connects.
 */
export class AdminLimits {
  constructor(
    private readonly limiters: AdminLimiters,
    private readonly proxy: ProxyTrustConfig,
    private readonly sleep: (ms: number) => Promise<unknown> = delay,
  ) {}

  /** A stable key for the client address of `req` (hashed when known). */
  client(req: IncomingMessage): string {
    const address = clientAddress(req, this.proxy);
    return address === null ? UNKNOWN_CLIENT : addressKey(address);
  }

  admit(req: IncomingMessage, limit: AdminLimit): void {
    enforce(
      limit === 'login' ? this.limiters.loginPerClient : this.limiters.adminPerClient,
      limit + ':' + this.client(req),
    );
  }

  /** `email` as typed; only hashes are kept. */
  async login(email: string, client: string): Promise<void> {
    const account = sha256Hex('email:' + email.trim().toLowerCase());
    enforce(this.limiters.loginPerAccountClient, account + ':' + client);
    const wide = this.limiters.loginPerAccount.take(account);
    if (!wide.allowed)
      await this.sleep(Math.min(wide.retryAfterSeconds * 1000, LOGIN_SLOWDOWN_MAX_MS));
  }

  /**
   * Password reset requests: per typed address and client, refused when empty, whether the address
   * has an account or not. The database also issues at most three resets per account and hour.
   */
  recovery(email: string, client: string): void {
    const account = sha256Hex('reset:' + email.trim().toLowerCase());
    enforce(this.limiters.loginPerAccountClient, account + ':' + client);
  }

  /** Password changes: per user and client, refused when empty. */
  user(userId: string, client: string): void {
    enforce(this.limiters.loginPerAccountClient, sha256Hex('user:' + userId) + ':' + client);
  }
}
