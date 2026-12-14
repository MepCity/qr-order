import type { IncomingMessage } from 'node:http';
import { describe, expect, it } from 'vitest';
import { ApiError } from '../../src/errors.js';
import {
  CLIENT_ADDRESS_HEADER,
  PROXY_SECRET_HEADER,
  addressKey,
  canonicalAddress,
  clientAddress,
  resolveClient,
} from '../../src/rate-limit/client-address.js';
import type { ProxyTrustConfig } from '../../src/config.js';
import {
  RateLimits,
  UNRESOLVED_KEY,
  memoryLimiters,
  type RateLimiters,
} from '../../src/rate-limit/rate-limits.js';
import { MemoryTokenBucket } from '../../src/rate-limit/token-bucket.js';

const clock = (start = 0) => {
  const time = { now: start };
  return { time, now: () => time.now };
};

function request(
  remote: string | undefined,
  headers: Record<string, string | string[]> = {},
): IncomingMessage {
  return { socket: { remoteAddress: remote }, headers } as unknown as IncomingMessage;
}

describe('MemoryTokenBucket', () => {
  it('allows a burst up to capacity, then refuses with a Retry-After', () => {
    const { time, now } = clock();
    const bucket = new MemoryTokenBucket({ capacity: 3, perMinute: 6 }, 100, now);
    expect([1, 2, 3].map(() => bucket.take('a').allowed)).toEqual([true, true, true]);
    expect(bucket.take('a')).toEqual({ allowed: false, retryAfterSeconds: 10 });
    time.now += 9_000;
    expect(bucket.take('a')).toEqual({ allowed: false, retryAfterSeconds: 1 });
    time.now += 1_000;
    expect(bucket.take('a').allowed).toBe(true);
  });

  it('keeps keys independent', () => {
    const bucket = new MemoryTokenBucket({ capacity: 1, perMinute: 1 }, 100, clock().now);
    expect(bucket.take('point-a').allowed).toBe(true);
    expect(bucket.take('point-a').allowed).toBe(false);
    expect(bucket.take('point-b').allowed).toBe(true);
  });

  it('bounds memory by evicting the least recently used key', () => {
    const bucket = new MemoryTokenBucket({ capacity: 1, perMinute: 1 }, 3, clock().now);
    for (const key of ['a', 'b', 'c']) bucket.take(key);
    bucket.take('a'); // refused, but now the most recently used
    bucket.take('d');
    expect(bucket.size).toBe(3);
    // 'b' was evicted and starts over with a full bucket; 'a' kept its empty one.
    expect(bucket.take('b').allowed).toBe(true);
    expect(bucket.take('a').allowed).toBe(false);
    for (let i = 0; i < 10_000; i++) bucket.take('k' + i);
    expect(bucket.size).toBe(3);
  });

  it('rejects nonsensical limits', () => {
    expect(() => new MemoryTokenBucket({ capacity: 0, perMinute: 1 }, 1)).toThrow(RangeError);
    expect(() => new MemoryTokenBucket({ capacity: 1, perMinute: 1 }, 0)).toThrow(RangeError);
  });
});

describe('clientAddress', () => {
  const secret = 's'.repeat(40);
  const trusting = { secret, addresses: [] };
  const none = { secret: null, addresses: [] };

  it('uses the socket address and ignores forwarding headers by default', () => {
    const req = request('203.0.113.9', {
      'x-forwarded-for': '198.51.100.1',
      [CLIENT_ADDRESS_HEADER]: '198.51.100.2',
      [PROXY_SECRET_HEADER]: secret,
    });
    expect(clientAddress(req, none)).toBe('203.0.113.9');
    expect(clientAddress(request('::ffff:203.0.113.9'), none)).toBe('203.0.113.9');
  });

  it('honours the client address only with the right secret and from an allowed proxy', () => {
    const forwarded = { [CLIENT_ADDRESS_HEADER]: '198.51.100.2' };
    expect(
      clientAddress(
        request('127.0.0.1', { ...forwarded, [PROXY_SECRET_HEADER]: secret }),
        trusting,
      ),
    ).toBe('198.51.100.2');
    expect(
      clientAddress(
        request('127.0.0.1', { ...forwarded, [PROXY_SECRET_HEADER]: 'wrong' }),
        trusting,
      ),
    ).toBe('127.0.0.1');
    expect(clientAddress(request('127.0.0.1', forwarded), trusting)).toBe('127.0.0.1');
    const pinned = { secret, addresses: ['10.0.0.5'] };
    const withSecret = { ...forwarded, [PROXY_SECRET_HEADER]: secret };
    expect(clientAddress(request('10.0.0.6', withSecret), pinned)).toBe('10.0.0.6');
    expect(clientAddress(request('10.0.0.5', withSecret), pinned)).toBe('198.51.100.2');
  });

  it('reports an unknown client when a trusted proxy sends no valid address', () => {
    expect(clientAddress(request('127.0.0.1', { [PROXY_SECRET_HEADER]: secret }), trusting)).toBe(
      null,
    );
    expect(
      clientAddress(
        request('127.0.0.1', { [PROXY_SECRET_HEADER]: secret, [CLIENT_ADDRESS_HEADER]: 'nope' }),
        trusting,
      ),
    ).toBe(null);
  });

  it('treats a list or a repeated header from a trusted proxy as unknown, never its first entry', () => {
    // Decision 09: the proxy writes exactly one address, so a list was altered on the way.
    for (const value of ['198.51.100.2, 203.0.113.9', '198.51.100.2,', ['198.51.100.2', '1.2.3.4']])
      expect(
        resolveClient(
          request('127.0.0.1', { [PROXY_SECRET_HEADER]: secret, [CLIENT_ADDRESS_HEADER]: value }),
          trusting,
        ),
      ).toEqual({ address: null, source: 'unknown' });
    expect(
      resolveClient(
        request('127.0.0.1', { [PROXY_SECRET_HEADER]: secret, [CLIENT_ADDRESS_HEADER]: '1.2.3.4' }),
        trusting,
      ),
    ).toEqual({ address: '1.2.3.4', source: 'proxy' });
    expect(resolveClient(request('127.0.0.1'), trusting)).toEqual({
      address: '127.0.0.1',
      source: 'socket',
    });
    expect(resolveClient(request(undefined), none)).toEqual({ address: null, source: 'unknown' });
  });

  it('compares the proxy allow-list in canonical form', () => {
    const pinned = { secret, addresses: ['::1', '10.0.0.5'] };
    const headers = { [PROXY_SECRET_HEADER]: secret, [CLIENT_ADDRESS_HEADER]: '198.51.100.2' };
    expect(clientAddress(request('0:0:0:0:0:0:0:1', headers), pinned)).toBe('198.51.100.2');
    expect(clientAddress(request('::ffff:10.0.0.5', headers), pinned)).toBe('198.51.100.2');
  });

  it('keys IPv6 clients by /64 and IPv4 clients by address', () => {
    const key = (raw: string) => addressKey(canonicalAddress(raw) ?? 'invalid');
    expect(key('2001:db8:1:2:3:4:5:6')).toBe('2001:db8:1:2::/64');
    expect(key('2001:db8:1:2::9')).toBe('2001:db8:1:2::/64');
    expect(key('2001:db8::1')).toBe('2001:db8:0:0::/64');
    expect(key('2001:0DB8:0001:0002::1')).toBe('2001:db8:1:2::/64');
    expect(key('fe80::1%en0')).toBe('fe80:0:0:0::/64');
    expect(key('203.0.113.9')).toBe('203.0.113.9');
  });

  it('keys an IPv4-mapped address as the IPv4 address, in every notation', () => {
    for (const raw of ['::ffff:1.2.3.4', '::FFFF:0102:0304', '0:0:0:0:0:ffff:102:304', '1.2.3.4'])
      expect(canonicalAddress(raw)).toBe('1.2.3.4');
    expect(clientAddress(request('::ffff:0102:0304'), { secret: null, addresses: [] })).toBe(
      '1.2.3.4',
    );
  });

  it('never gives ::1, :: or other addresses without a /64 prefix a shared key', () => {
    const keys = ['::1', '::', '::2', '::ffff:0:1.2.3.4', '0:0:0:1::1'].map((raw) =>
      addressKey(canonicalAddress(raw) ?? 'invalid'),
    );
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys).not.toContain('0:0:0:0::/64');
  });

  it('rejects malformed addresses instead of keying them', () => {
    for (const raw of ['', 'garbage', '1.2.3', '01.2.3.4', '256.1.1.1', '1::2::3'])
      expect(canonicalAddress(raw)).toBeNull();
  });
});

describe('RateLimits', () => {
  const config = {
    sessionPerClient: { capacity: 2, perMinute: 2 },
    sessionPerPoint: { capacity: 3, perMinute: 3 },
    callsPerClient: { capacity: 2, perMinute: 2 },
    guestPerClient: { capacity: 5, perMinute: 5 },
    guestPerPoint: { capacity: 4, perMinute: 4 },
    unresolved: { capacity: 2, perMinute: 2 },
    maxKeys: 100,
  };
  const secret = 's'.repeat(40);
  const direct: ProxyTrustConfig = { secret: null, addresses: [] };
  const proxied: ProxyTrustConfig = { secret, addresses: [] };
  const points: Record<string, string> = { tokenA: 'point-a', tokenB: 'point-b' };
  const lookups: string[] = [];
  const lookup = (token: string) => {
    lookups.push(token);
    return Promise.resolve(points[token] ?? null);
  };
  const limits = (proxy = direct, limiters: RateLimiters = memoryLimiters(config, clock().now)) =>
    new RateLimits(limiters, proxy, lookup);
  const anonymous = () => request('127.0.0.1', { [PROXY_SECRET_HEADER]: secret });
  const refusedAfter = async (attempt: () => Promise<void>, allowed: number) => {
    for (let i = 0; i < allowed; i++) await attempt();
    await expect(attempt()).rejects.toMatchObject({ status: 429, code: 'RATE_LIMITED' });
  };

  it('throws RATE_LIMITED with Retry-After, separately per point', () => {
    const l = limits();
    for (let i = 0; i < 3; i++) l.sessionPoint('a');
    const refused = (() => {
      try {
        l.sessionPoint('a');
        return undefined;
      } catch (error) {
        return error;
      }
    })();
    expect(refused).toBeInstanceOf(ApiError);
    expect(refused).toMatchObject({ status: 429, code: 'RATE_LIMITED' });
    expect((refused as ApiError).retryAfterSeconds).toBeGreaterThan(0);
    expect(() => l.sessionPoint('b')).not.toThrow();
  });

  it('limits sessions per client and other guest requests separately, without a lookup', async () => {
    const l = limits();
    lookups.length = 0;
    const phone = request('203.0.113.9');
    await refusedAfter(() => l.admit(phone, 'session', 'tokenA'), 2);
    await expect(l.admit(request('203.0.113.10'), 'session', 'tokenA')).resolves.toBeUndefined();
    await refusedAfter(() => l.admit(phone, 'guest', 'tokenA'), 5);
    await refusedAfter(() => l.admit(phone, 'calls', 'tokenA'), 2);
    expect(lookups).toEqual([]);
  });

  it('limits clients without a known address per point, never not at all', async () => {
    const l = limits(proxied);
    await refusedAfter(() => l.admit(anonymous(), 'guest', 'tokenA'), 4);
    // Sessions of the same point share that budget.
    await expect(l.admit(anonymous(), 'session', 'tokenA')).rejects.toMatchObject({ status: 429 });
    // Another point is not blocked by the busy one.
    await expect(l.admit(anonymous(), 'session', 'tokenB')).resolves.toBeUndefined();
    // A list-valued address is unknown too, and counts against the point.
    const listed = request('127.0.0.1', {
      [PROXY_SECRET_HEADER]: secret,
      [CLIENT_ADDRESS_HEADER]: '198.51.100.1, 198.51.100.2',
    });
    await expect(l.admit(listed, 'guest', 'tokenA')).rejects.toMatchObject({ status: 429 });
  });

  it('puts unknown clients with unresolvable tokens into one small shared bucket', async () => {
    const limiters = memoryLimiters(config, clock().now);
    const l = limits(proxied, limiters);
    await refusedAfter(() => l.admit(anonymous(), 'guest', 'nope-' + Math.random()), 2);
    await expect(l.admit(anonymous(), 'session', 'other')).rejects.toMatchObject({ status: 429 });
    expect(limiters.unresolved.take(UNRESOLVED_KEY).allowed).toBe(false);
    // Resolvable tokens and clients with an address are unaffected.
    await expect(l.admit(anonymous(), 'guest', 'tokenA')).resolves.toBeUndefined();
    await expect(l.admit(request('203.0.113.9'), 'guest', 'nope')).resolves.toBeUndefined();
  });
});
