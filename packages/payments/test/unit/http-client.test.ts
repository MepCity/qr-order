import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CircuitBreaker, ProviderHttp, type HttpClientOptions } from '../../src/service.js';
import { notSent } from '../../src/http-client.js';

let server: Server;
let origin = '';
const hits: string[] = [];
const held: ServerResponse[] = [];

beforeAll(async () => {
  server = createServer((req, res) => {
    const path = req.url ?? '';
    hits.push((req.method ?? '') + ' ' + path);
    if (path === '/ok') return void res.end('fine');
    if (path.startsWith('/slow')) return void held.push(res);
    if (path === '/down') return void res.writeHead(503).end();
    if (path === '/redirect')
      return void res.writeHead(302, { location: 'http://example.com/' }).end();
    if (path === '/declared') {
      res.writeHead(200, { 'content-length': '5000' });
      return void res.end('x'.repeat(5000));
    }
    if (path === '/streamed') {
      res.writeHead(200);
      res.write('x'.repeat(3000));
      return void res.end('x'.repeat(3000));
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  for (const res of held) res.destroy();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

const client = (overrides: Partial<HttpClientOptions> = {}) =>
  new ProviderHttp({
    origins: [origin],
    timeoutMs: 150,
    maxResponseBytes: 4096,
    safeRetries: 2,
    retryDelayMs: 1,
    breaker: { failureThreshold: 3, openMs: 60_000 },
    ...overrides,
  });

const count = (path: string) => hits.filter((hit) => hit.endsWith(' ' + path)).length;

describe('ProviderHttp', () => {
  it('answers with status and bytes', async () => {
    const result = await client().request({ method: 'GET', url: origin + '/ok', safe: true });
    expect(result.ok && result.status === 200 && result.body.toString()).toBe('fine');
  });

  it('calls only its own origins and never follows a redirect', async () => {
    const before = hits.length;
    for (const url of [
      'http://127.0.0.2:1/ok',
      origin.replace('127.0.0.1', 'localhost') + '/ok',
      origin.replace('http:', 'https:') + '/ok',
      'http://user:pw@' + origin.slice(7) + '/ok',
      'not a url',
    ])
      expect(await client().request({ method: 'GET', url, safe: true })).toEqual({
        ok: false,
        reason: 'refused_host',
        sent: false,
      });
    expect(hits.length).toBe(before);
    // A redirect answer: the request reached the provider (MEDIUM 3: unknown, not unsent).
    expect(
      await client().request({ method: 'GET', url: origin + '/redirect', safe: false }),
    ).toEqual({
      ok: false,
      reason: 'redirect',
      sent: true,
    });
  });

  it('says whether a failed request may have reached the provider (MEDIUM 3)', async () => {
    // A port nothing listens on: the connection is refused, nothing was sent.
    const closed = createServer();
    await new Promise<void>((resolve) => closed.listen(0, '127.0.0.1', resolve));
    const port = (closed.address() as AddressInfo).port;
    await new Promise((resolve) => closed.close(resolve));
    const gone = 'http://127.0.0.1:' + port;
    const refused = await client({ origins: [gone], safeRetries: 0 }).request({
      method: 'POST',
      url: gone + '/refund',
      safe: false,
      body: '{}',
    });
    expect(refused).toEqual({ ok: false, reason: 'network', sent: false });
    expect(notSent(refused)).toBe(true);
    const timedOut = await client().request({
      method: 'POST',
      url: origin + '/slow-sent',
      safe: false,
      body: '{}',
    });
    expect(notSent(timedOut)).toBe(false);
    // The worst case of one call: every attempt's deadline and the pauses between them.
    expect(client().worstCaseMs(false)).toBe(150);
    expect(client().worstCaseMs(true)).toBe(3 * 150 + 1 + 2);
  });

  it('gives up at its deadline, retrying only safe requests', async () => {
    const started = Date.now();
    const unsafe = await client().request({
      method: 'POST',
      url: origin + '/slow',
      safe: false,
      body: '{}',
    });
    expect(unsafe).toEqual({ ok: false, reason: 'timeout', sent: true });
    expect(count('/slow')).toBe(1);
    const safe = await client().request({ method: 'GET', url: origin + '/slow', safe: true });
    expect(safe).toEqual({ ok: false, reason: 'timeout', sent: true });
    expect(count('/slow')).toBe(4);
    // Four attempts of 150 ms, bounded: no request waits for the server.
    expect(Date.now() - started).toBeLessThan(3_000);
  });

  it('refuses answers beyond the size limit, declared or streamed', async () => {
    for (const path of ['/declared', '/streamed'])
      expect(await client().request({ method: 'GET', url: origin + path, safe: true })).toEqual({
        ok: false,
        reason: 'too_large',
        sent: true,
      });
    expect(count('/streamed')).toBe(1);
  });

  it('opens its breaker after repeated failures, then lets one trial through', async () => {
    let now = 0;
    const http = client({
      safeRetries: 0,
      breaker: { failureThreshold: 3, openMs: 1000, now: () => now },
    });
    const down = () => http.request({ method: 'GET', url: origin + '/down', safe: true });
    for (let i = 0; i < 3; i++) {
      const result = await down();
      expect(result.ok && result.status).toBe(503);
    }
    const before = count('/down');
    expect(await down()).toEqual({ ok: false, reason: 'breaker_open', sent: false });
    expect(count('/down')).toBe(before);
    expect(http.breakerState).toBe('open');
    now = 1000;
    expect(http.breakerState).toBe('half_open');
    await down();
    expect(count('/down')).toBe(before + 1);
    expect(http.breakerState).toBe('open');
    now = 2000;
    const ok = await http.request({ method: 'GET', url: origin + '/ok', safe: true });
    expect(ok.ok).toBe(true);
    expect(http.breakerState).toBe('closed');
  });
});

describe('CircuitBreaker', () => {
  it('admits a single trial while half open', () => {
    let now = 0;
    const breaker = new CircuitBreaker({ failureThreshold: 1, openMs: 10, now: () => now });
    breaker.record(false);
    expect(breaker.admit()).toBe(false);
    now = 10;
    expect(breaker.admit()).toBe(true);
    expect(breaker.admit()).toBe(false);
    breaker.record(true);
    expect(breaker.admit()).toBe(true);
    expect(() => new CircuitBreaker({ failureThreshold: 0, openMs: 1 })).toThrow(RangeError);
  });
});
