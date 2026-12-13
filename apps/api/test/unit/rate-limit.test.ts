import type { IncomingMessage } from 'node:http';
import { describe, expect, it } from 'vitest';
import { ApiError } from '../../src/errors.js';
import {
  CLIENT_ADDRESS_HEADER,
  PROXY_SECRET_HEADER,
  addressKey,
  clientAddress,
} from '../../src/rate-limit/client-address.js';
import { RateLimits, memoryLimiters } from '../../src/rate-limit/rate-limits.js';
import { MemoryTokenBucket } from '../../src/rate-limit/token-bucket.js';

const clock = (start = 0) => {
  const time = { now: start };
  return { time, now: () => time.now };
};

function request(remote: string, headers: Record<string, string> = {}): IncomingMessage {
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

  it('keys IPv6 clients by /64 and IPv4 clients by address', () => {
    expect(addressKey('2001:db8:1:2:3:4:5:6')).toBe('2001:db8:1:2::/64');
    expect(addressKey('2001:db8:1:2::9')).toBe('2001:db8:1:2::/64');
    expect(addressKey('2001:db8::1')).toBe('2001:db8:0:0::/64');
    expect(addressKey('2001:0DB8:0001:0002::1')).toBe('2001:db8:1:2::/64');
    expect(addressKey('203.0.113.9')).toBe('203.0.113.9');
    expect(addressKey('::ffff:203.0.113.9')).toBe('203.0.113.9');
  });
});

describe('RateLimits', () => {
  const config = {
    sessionPerClient: { capacity: 2, perMinute: 2 },
    sessionPerPoint: { capacity: 3, perMinute: 3 },
    guestPerClient: { capacity: 5, perMinute: 5 },
    maxKeys: 100,
  };

  it('throws RATE_LIMITED with Retry-After, separately per point', () => {
    const limits = new RateLimits(memoryLimiters(config, clock().now), {
      secret: null,
      addresses: [],
    });
    for (let i = 0; i < 3; i++) limits.sessionPoint('a');
    const refused = (() => {
      try {
        limits.sessionPoint('a');
        return undefined;
      } catch (error) {
        return error;
      }
    })();
    expect(refused).toBeInstanceOf(ApiError);
    expect(refused).toMatchObject({ status: 429, code: 'RATE_LIMITED' });
    expect((refused as ApiError).retryAfterSeconds).toBeGreaterThan(0);
    expect(() => limits.sessionPoint('b')).not.toThrow();
  });

  it('limits sessions per client and other guest requests separately', () => {
    const limits = new RateLimits(memoryLimiters(config, clock().now), {
      secret: null,
      addresses: [],
    });
    const phone = request('203.0.113.9');
    limits.sessionClient(phone);
    limits.sessionClient(phone);
    expect(() => limits.sessionClient(phone)).toThrow(ApiError);
    expect(() => limits.sessionClient(request('203.0.113.10'))).not.toThrow();
    for (let i = 0; i < 5; i++) limits.guest(phone);
    expect(() => limits.guest(phone)).toThrow(ApiError);
  });
});
