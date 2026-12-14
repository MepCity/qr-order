import type { IncomingMessage } from 'node:http';
import type { AppConfig } from '../config.js';
import { ApiError } from '../errors.js';
import { addressKey, clientAddress } from './client-address.js';
import { MemoryTokenBucket, type RateLimiter } from './token-bucket.js';

export interface RateLimiters {
  readonly sessionPerClient: RateLimiter;
  readonly sessionPerPoint: RateLimiter;
  readonly callsPerClient: RateLimiter;
  readonly guestPerClient: RateLimiter;
  readonly guestPerPoint: RateLimiter;
  readonly unresolved: RateLimiter;
}

/** Which family of limits a guest route belongs to. */
export type GuestLimit = 'session' | 'guest' | 'calls';

/** Finds the service point behind a well-formed QR token, or null for an unknown one. */
export type PointLookup = (token: string) => Promise<string | null>;

/** The single key of the shared bucket for requests that are neither attributable nor resolvable. */
export const UNRESOLVED_KEY = 'unresolved';

export function memoryLimiters(config: AppConfig['rateLimits'], now?: () => number): RateLimiters {
  const make = (bucket: AppConfig['rateLimits']['guestPerClient']) =>
    new MemoryTokenBucket(bucket, config.maxKeys, now);
  return {
    sessionPerClient: make(config.sessionPerClient),
    sessionPerPoint: make(config.sessionPerPoint),
    callsPerClient: make(config.callsPerClient),
    guestPerClient: make(config.guestPerClient),
    guestPerPoint: make(config.guestPerPoint),
    unresolved: make(config.unresolved),
  };
}

function enforce(limiter: RateLimiter, key: string): void {
  const decision = limiter.take(key);
  if (!decision.allowed)
    throw new ApiError(429, 'RATE_LIMITED', undefined, decision.retryAfterSeconds);
}

/**
 * Applies the guest rate limits. `admit` runs before the request body is parsed:
 *
 * - With a known client address: sessions and other guest requests each have a per-address
 *   bucket. Unknown tokens cost the sender's own budget, so they need no special case.
 * - With an unknown address (a proven proxy that sent none, or a list): the token is looked up
 *   and the request counts against a per-point bucket, so one busy table never blocks another;
 *   a token that names no point counts against one small bucket shared by all such requests.
 *   Never unlimited.
 *
 * Opening a session is in addition limited per point (`sessionPoint`) once the point is known.
 */
export class RateLimits {
  constructor(
    private readonly limiters: RateLimiters,
    private readonly proxy: AppConfig['proxy'],
    private readonly lookup: PointLookup,
  ) {}

  async admit(req: IncomingMessage, limit: GuestLimit, token: string): Promise<void> {
    const address = clientAddress(req, this.proxy);
    if (address !== null) {
      const family =
        limit === 'session'
          ? this.limiters.sessionPerClient
          : limit === 'calls'
            ? this.limiters.callsPerClient
            : this.limiters.guestPerClient;
      enforce(family, addressKey(address));
      return;
    }
    const pointId = await this.lookup(token);
    if (pointId === null) enforce(this.limiters.unresolved, UNRESOLVED_KEY);
    else enforce(this.limiters.guestPerPoint, pointId);
  }

  sessionPoint(pointId: string): void {
    enforce(this.limiters.sessionPerPoint, pointId);
  }

  /**
   * Rate-limits a `/v1/pay/:returnCode` request (which carries no QR token in the URL) by client
   * address, falling back to the shared unresolved bucket when the address is unknown.
   */
  admitPayReturn(req: IncomingMessage): void {
    const address = clientAddress(req, this.proxy);
    if (address !== null) {
      enforce(this.limiters.guestPerClient, addressKey(address));
      return;
    }
    enforce(this.limiters.unresolved, UNRESOLVED_KEY);
  }
}
