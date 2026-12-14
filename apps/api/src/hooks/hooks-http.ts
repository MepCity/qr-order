import type { IncomingMessage, ServerResponse } from 'node:http';
import { encodeEnvelope, envelopeDigest, hookProfile, seal } from '@qr/payments';
import { ApiError } from '../errors.js';
import type { LogSink } from '../logging.js';
import type { ProxyTrustConfig } from '../config.js';
import { clientAddress } from '../rate-limit/client-address.js';
import { MemoryTokenBucket, type RateDecision } from '../rate-limit/token-bucket.js';
import type { HooksConfig } from './hooks-config.js';
import type { HooksDatabase } from './hooks-database.js';

/** The notification route's prefix; providers call it (no Origin, no cookie, no session). */
export const HOOKS_PREFIX = '/v1/hooks/payments/';
export const HOOK_ROUTE = '/v1/hooks/payments/:accountId';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

type Next = (error?: unknown) => void;

/**
 * Misses per client address: `check` before the account lookup (refused while the client's
 * budget is spent), `charge` after a miss (an unknown account, a malformed envelope).
 */
export interface MissLimiter {
  check(key: string): RateDecision;
  charge(key: string): void;
}

export interface HookLimiters {
  readonly misses: MissLimiter;
}

/** A token bucket charged on misses only; a client whose bucket ran dry waits it out. */
export class MemoryMissLimiter implements MissLimiter {
  private readonly bucket: MemoryTokenBucket;
  private readonly refusedUntil = new Map<string, number>();

  constructor(
    config: HooksConfig['misses'],
    private readonly maxKeys: number,
    private readonly now: () => number = Date.now,
  ) {
    this.bucket = new MemoryTokenBucket(config, maxKeys, now);
  }

  check(key: string): RateDecision {
    const until = this.refusedUntil.get(key);
    if (until === undefined) return { allowed: true };
    const left = until - this.now();
    if (left <= 0) {
      this.refusedUntil.delete(key);
      return { allowed: true };
    }
    return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil(left / 1000)) };
  }

  charge(key: string): void {
    const decision = this.bucket.take(key);
    if (decision.allowed) return;
    this.refusedUntil.delete(key);
    this.refusedUntil.set(key, this.now() + decision.retryAfterSeconds * 1000);
    while (this.refusedUntil.size > this.maxKeys) {
      const oldest = this.refusedUntil.keys().next();
      if (oldest.done) break;
      this.refusedUntil.delete(oldest.value);
    }
  }
}

export function memoryHookLimiters(config: HooksConfig, now?: () => number): HookLimiters {
  return { misses: new MemoryMissLimiter(config.misses, config.maxKeys, now) };
}

/** Reads the raw body, any content type, refusing more than the limit (413) as it arrives. */
function readRaw(req: IncomingMessage, limit: number): Promise<Buffer> {
  const declared = Number(req.headers['content-length']);
  if (Number.isFinite(declared) && declared > limit)
    return Promise.reject(new ApiError(413, 'PAYLOAD_TOO_LARGE'));
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let done = false;
    req.on('data', (chunk: Buffer) => {
      if (done) return;
      size += chunk.length;
      if (size > limit) {
        done = true;
        // Stop reading; the error answer closes the connection.
        req.pause();
        reject(new ApiError(413, 'PAYLOAD_TOO_LARGE'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!done) resolve(Buffer.concat(chunks));
    });
    req.on('error', (error) => {
      if (!done) reject(error);
    });
  });
}

/**
 * POST /v1/hooks/payments/{accountId} (docs/api.md, "Ödeme bildirimleri"). Before the JSON body
 * parser and outside the guest and admin boundaries: a provider sends no Origin, no cookie and
 * no session. An account without a notification profile (unknown, or a provider without an
 * adapter: decision 59): 404. Misses are limited per client address (as proxy trust resolves
 * it); the body by the profile's limit (413); storage per account by the database (429 when the
 * account has too many unprocessed notifications). The raw body (and the provider's signature
 * headers) is sealed with the public key and stored once per digest; the answer is the
 * provider's expected acknowledgement. Nothing here can verify a signature or open what it
 * sealed: a compromised endpoint cannot make a payment "paid".
 */
export function paymentHooks(
  hooks: { config: HooksConfig; database: HooksDatabase; limiters: HookLimiters } | null,
  proxy: ProxyTrustConfig,
  log: LogSink,
) {
  return (req: IncomingMessage, res: ServerResponse, next: Next): void => {
    const path = (req.url ?? '').split('?')[0] ?? '';
    if (!path.startsWith(HOOKS_PREFIX)) return next();
    // exactRoutes let only POST /v1/hooks/payments/<one segment> through.
    const accountId = path.slice(HOOKS_PREFIX.length);
    if (!hooks) return next(new ApiError(503, 'PAYMENTS_UNAVAILABLE'));
    const client = clientAddress(req, proxy) ?? 'unknown';
    const decision = hooks.limiters.misses.check(client);
    if (!decision.allowed)
      return next(new ApiError(429, 'RATE_LIMITED', undefined, decision.retryAfterSeconds));
    if (!UUID.test(accountId)) {
      hooks.limiters.misses.charge(client);
      return next(new ApiError(404, 'NOT_FOUND'));
    }
    void receive(hooks, req, res, accountId, client, log).catch(next);
  };
}

async function receive(
  hooks: { config: HooksConfig; database: HooksDatabase; limiters: HookLimiters },
  req: IncomingMessage,
  res: ServerResponse,
  accountId: string,
  client: string,
  log: LogSink,
): Promise<void> {
  const provider = await hooks.database.provider(accountId);
  const profile = provider === null ? undefined : hookProfile(provider);
  if (!profile) {
    hooks.limiters.misses.charge(client);
    throw new ApiError(404, 'NOT_FOUND');
  }
  const body = await readRaw(req, profile.bodyLimit);
  let envelope: Buffer;
  try {
    envelope = encodeEnvelope(profile, req.headers, body);
  } catch (error) {
    if (error instanceof RangeError) {
      hooks.limiters.misses.charge(client);
      throw new ApiError(400, 'INVALID_REQUEST');
    }
    throw error;
  }
  const { publicKey } = hooks.config;
  const sealed = seal(publicKey, envelope, { purpose: 'event', accountId });
  const stored = await hooks.database.record(
    accountId,
    envelopeDigest(envelope),
    sealed,
    publicKey.version,
  );
  if (stored === null) throw new ApiError(404, 'NOT_FOUND');
  if (stored === 'FULL') {
    log({ level: 'info', event: 'payment_hook_full', accountId });
    throw new ApiError(429, 'RATE_LIMITED', undefined, 60);
  }
  // Account id and whether it was new; never a header, body or signature.
  log({ level: 'info', event: 'payment_hook', accountId, stored: stored === 'STORED' });
  const { reply } = profile;
  res.statusCode = reply.status;
  res.setHeader('Content-Type', reply.contentType);
  res.setHeader('Cache-Control', 'no-store');
  res.end(reply.body);
}
