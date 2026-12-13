import { describe, expect, it } from 'vitest';
import { RATE_LIMIT_DEFAULTS } from '../../src/config.js';
import { memoryLimiters, type RateLimiters } from '../../src/rate-limit/rate-limits.js';
import type { RateLimiter } from '../../src/rate-limit/token-bucket.js';
import { client, config, fixture, useApi } from './support.js';

const generous = { capacity: 10_000, perMinute: 10_000 };
const time = { now: 1_000_000 };
const clock = () => time.now;

/** Records the keys a limiter is asked about. */
function recording(limiter: RateLimiter, keys: string[]): RateLimiter {
  return {
    take(key) {
      keys.push(key);
      return limiter.take(key);
    },
  };
}

const pointKeys: string[] = [];
const perPoint = memoryLimiters(
  {
    ...RATE_LIMIT_DEFAULTS,
    sessionPerClient: generous,
    sessionPerPoint: { capacity: 2, perMinute: 2 },
    guestPerClient: generous,
  },
  clock,
);
const pointApi = useApi({
  limiters: { ...perPoint, sessionPerPoint: recording(perPoint.sessionPerPoint, pointKeys) },
});

const perClient: RateLimiters = memoryLimiters(
  {
    ...RATE_LIMIT_DEFAULTS,
    sessionPerClient: { capacity: 2, perMinute: 2 },
    sessionPerPoint: generous,
    guestPerClient: { capacity: 3, perMinute: 3 },
  },
  clock,
);
const clientApi = useApi({ limiters: perClient });

const secret = 'p'.repeat(40);
const proxied = useApi({
  config: { ...config, proxy: { secret, addresses: [] } },
  limiters: memoryLimiters(
    {
      ...RATE_LIMIT_DEFAULTS,
      sessionPerClient: { capacity: 1, perMinute: 1 },
      sessionPerPoint: generous,
      guestPerClient: generous,
    },
    clock,
  ),
});

const session = async (origin: string, token: string, headers: Record<string, string> = {}) => {
  const r = await fetch(origin + '/v1/q/' + token + '/sessions', { method: 'POST', headers });
  return { status: r.status, retryAfter: r.headers.get('retry-after'), data: await r.json() };
};

describe('rate limits', () => {
  it('limits session opening per point, independently for every point', async () => {
    const v = await fixture(pointApi, { morePoints: ['masa-2'] });
    const [a, b] = [v.tokens.masa ?? '', v.tokens['masa-2'] ?? ''];
    expect((await session(pointApi.origin, a)).status).toBe(201);
    expect((await session(pointApi.origin, a)).status).toBe(201);
    const limited = await session(pointApi.origin, a);
    expect(limited.status).toBe(429);
    expect(limited.data).toEqual({ statusCode: 429, message: 'RATE_LIMITED' });
    expect(Number(limited.retryAfter)).toBeGreaterThanOrEqual(1);
    // The neighbouring table is unaffected.
    expect((await session(pointApi.origin, b)).status).toBe(201);
    // The limited point recovers as its bucket refills.
    time.now += 30_000;
    expect((await session(pointApi.origin, a)).status).toBe(201);
    // Logs never carry the token, also for refused requests.
    expect(JSON.stringify(pointApi.logs)).not.toContain(a);
  });

  it('creates no point bucket for unknown tokens', async () => {
    const before = pointKeys.length;
    for (let i = 0; i < 5; i++)
      expect((await session(pointApi.origin, 'Z'.repeat(21) + i)).status).toBe(404);
    expect(pointKeys.length).toBe(before);
  });

  it('limits sessions per client and other guest requests with a looser per-client limit', async () => {
    const v = await fixture(clientApi, { morePoints: ['masa-2', 'masa-3'] });
    const tokens = [v.tokens.masa, v.tokens['masa-2'], v.tokens['masa-3']].map((t) => t ?? '');
    expect((await session(clientApi.origin, tokens[0] ?? '')).status).toBe(201);
    expect((await session(clientApi.origin, tokens[1] ?? '')).status).toBe(201);
    // A third session from the same address is refused, whichever point it is for.
    expect((await session(clientApi.origin, tokens[2] ?? '')).status).toBe(429);
    const { menu } = client(clientApi);
    const statuses: number[] = [];
    for (let i = 0; i < 4; i++)
      statuses.push((await fetch(clientApi.origin + '/v1/q/' + tokens[0] + '/menu')).status);
    expect(statuses).toEqual([200, 200, 200, 429]);
    time.now += 60_000;
    expect((await menu(tokens[0] ?? '')).ordering).toBeDefined();
  });

  it('trusts the client address only from a proxy that proves itself', async () => {
    const v = await fixture(proxied, { morePoints: ['masa-2', 'masa-3', 'masa-4'] });
    const [a = '', b = '', c = '', d = ''] = ['masa', 'masa-2', 'masa-3', 'masa-4'].map(
      (k) => v.tokens[k] ?? '',
    );
    const proxy = (address?: string) => ({
      'x-qr-proxy-secret': secret,
      ...(address ? { 'x-qr-client-address': address } : {}),
    });
    // Two clients behind the proxy get a bucket each.
    expect((await session(proxied.origin, a, proxy('198.51.100.1'))).status).toBe(201);
    expect((await session(proxied.origin, b, proxy('198.51.100.2'))).status).toBe(201);
    expect((await session(proxied.origin, c, proxy('198.51.100.1'))).status).toBe(429);
    // Without the secret the claimed address and X-Forwarded-For are ignored: the socket counts.
    const forged = {
      'x-qr-proxy-secret': 'wrong',
      'x-qr-client-address': '198.51.100.9',
      'x-forwarded-for': '198.51.100.10',
    };
    expect((await session(proxied.origin, c, forged)).status).toBe(201);
    expect(
      (await session(proxied.origin, d, { ...forged, 'x-qr-client-address': '198.51.100.11' }))
        .status,
    ).toBe(429);
    // A proven proxy that knows no client address is limited per point only.
    time.now += 60_000;
    for (const token of [a, b, c, d])
      expect((await session(proxied.origin, token, proxy())).status).toBe(201);
  });
});
