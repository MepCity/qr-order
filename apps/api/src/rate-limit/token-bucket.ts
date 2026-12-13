import type { BucketConfig } from '../config.js';

export type RateDecision =
  { readonly allowed: true } | { readonly allowed: false; readonly retryAfterSeconds: number };

/**
 * The contract every limiter store fulfils. The in-memory store below serves one API process;
 * with several processes a shared store (e.g. PostgreSQL or Redis) implements the same interface.
 */
export interface RateLimiter {
  take(key: string): RateDecision;
}

interface Bucket {
  tokens: number;
  updatedMs: number;
}

/**
 * Token bucket per key, in memory. Memory is bounded: beyond `maxKeys` the least recently used
 * key is dropped (Map keeps insertion order; every use re-inserts the key). A dropped key starts
 * again with a full bucket, so eviction can only make a limit more lenient for a client that was
 * idle longest, never stricter for anyone.
 */
export class MemoryTokenBucket implements RateLimiter {
  private readonly buckets = new Map<string, Bucket>();
  private readonly perMs: number;

  constructor(
    private readonly config: BucketConfig,
    private readonly maxKeys: number,
    private readonly now: () => number = Date.now,
  ) {
    if (!(config.capacity >= 1 && config.perMinute > 0 && maxKeys >= 1))
      throw new RangeError('Invalid rate limit');
    this.perMs = config.perMinute / 60_000;
  }

  get size(): number {
    return this.buckets.size;
  }

  take(key: string): RateDecision {
    const now = this.now();
    const previous = this.buckets.get(key);
    const tokens = previous
      ? Math.min(
          this.config.capacity,
          previous.tokens + Math.max(0, now - previous.updatedMs) * this.perMs,
        )
      : this.config.capacity;
    this.buckets.delete(key);
    if (tokens >= 1) {
      this.buckets.set(key, { tokens: tokens - 1, updatedMs: now });
      this.evict();
      return { allowed: true };
    }
    this.buckets.set(key, { tokens, updatedMs: now });
    this.evict();
    return {
      allowed: false,
      retryAfterSeconds: Math.max(1, Math.ceil((1 - tokens) / this.perMs / 1000)),
    };
  }

  private evict(): void {
    while (this.buckets.size > this.maxKeys) {
      const oldest = this.buckets.keys().next();
      if (oldest.done) return;
      this.buckets.delete(oldest.value);
    }
  }
}
