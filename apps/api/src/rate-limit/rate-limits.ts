import type { IncomingMessage } from 'node:http';
import type { AppConfig } from '../config.js';
import { ApiError } from '../errors.js';
import { addressKey, clientAddress } from './client-address.js';
import { MemoryTokenBucket, type RateLimiter } from './token-bucket.js';

export interface RateLimiters {
  readonly sessionPerClient: RateLimiter;
  readonly sessionPerPoint: RateLimiter;
  readonly guestPerClient: RateLimiter;
}

export function memoryLimiters(config: AppConfig['rateLimits'], now?: () => number): RateLimiters {
  const make = (bucket: AppConfig['rateLimits']['guestPerClient']) =>
    new MemoryTokenBucket(bucket, config.maxKeys, now);
  return {
    sessionPerClient: make(config.sessionPerClient),
    sessionPerPoint: make(config.sessionPerPoint),
    guestPerClient: make(config.guestPerClient),
  };
}

function enforce(limiter: RateLimiter, key: string): void {
  const decision = limiter.take(key);
  if (!decision.allowed)
    throw new ApiError(429, 'RATE_LIMITED', undefined, decision.retryAfterSeconds);
}

/**
 * Applies the guest rate limits. Session opening is limited per client address before any
 * database work and per service point once the point is known, so a flood at one table never
 * affects another. Other guest requests share a looser per-address limit.
 */
export class RateLimits {
  constructor(
    private readonly limiters: RateLimiters,
    private readonly proxy: AppConfig['proxy'],
  ) {}

  private client(req: IncomingMessage): string | null {
    const address = clientAddress(req, this.proxy);
    return address === null ? null : addressKey(address);
  }

  guest(req: IncomingMessage): void {
    const key = this.client(req);
    if (key !== null) enforce(this.limiters.guestPerClient, key);
  }

  sessionClient(req: IncomingMessage): void {
    const key = this.client(req);
    if (key !== null) enforce(this.limiters.sessionPerClient, key);
  }

  sessionPoint(pointId: string): void {
    enforce(this.limiters.sessionPerPoint, pointId);
  }
}
