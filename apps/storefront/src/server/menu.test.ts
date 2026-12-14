import { describe, expect, it, vi } from 'vitest';
import type { ApiMenu } from '../components/menuData';
import { MENU_RETRIES } from '../components/menuRetry';
import { storageSlot } from '../components/storageSlot';
import { loadServerMenu, menuRequestHeaders, pointTag, storageSlotOf } from './menu';

const CODE = 'Abcdefghijklmnopqrstuv';
const SECRET = 's'.repeat(40);
const trusted = {
  QR_API_ORIGIN: 'http://api.internal:4000',
  QR_PROXY_SECRET: SECRET,
  QR_CLIENT_ADDRESS_HEADER: 'x-edge-client-ip',
};

const menu = (locale: string, locales = ['tr', 'en']): ApiMenu => ({
  brand: { name: 'Luwi', theme: 'luwi' },
  branch: { name: 'Ataşehir' },
  point: { label: locale === 'en' ? 'Table 1' : 'Masa 1', kind: 'TABLE' },
  currency: 'TRY',
  locale,
  locales,
  defaultLocale: 'tr',
  ordering: { open: true },
  settings: {
    version: 'a'.repeat(32),
    payment: { methods: ['PAY_LATER'] },
    ordering: { notes: true },
  },
  sections: [
    {
      id: 'caylar',
      name: 'Çaylar',
      items: [{ id: 'cay', name: 'Çay', priceMinor: 4000, available: true }],
    },
  ],
});

/** The page request as src/proxy.ts hands it on: the browser's headers plus the edge's. */
const inbound = (extra: Record<string, string> = {}) =>
  new Headers({
    'accept-language': 'en-GB,en;q=0.9',
    cookie: 'qr-locale=tr; other=1',
    referer: 'https://guest.example/q/' + CODE,
    'x-qr-proxy-secret': 'forged',
    'x-qr-client-address': '203.0.113.9',
    'x-edge-client-ip': '192.0.2.7',
    ...extra,
  });

type Call = { url: URL; init: RequestInit };

function api(...answers: (Response | Error)[]) {
  const calls: Call[] = [];
  const fetch = vi.fn((url: URL, init: RequestInit) => {
    calls.push({ url, init });
    const answer = answers.shift() ?? new Error('no more answers');
    return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
  });
  return { calls, fetch };
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });

describe('menuRequestHeaders', () => {
  it('carries the language list and the trust headers built by api-upstream, nothing else', () => {
    const headers = menuRequestHeaders(inbound(), trusted);
    expect([...headers.keys()].sort()).toEqual([
      'accept',
      'accept-language',
      'x-qr-client-address',
      'x-qr-proxy-secret',
    ]);
    expect(headers.get('accept-language')).toBe('en-GB,en;q=0.9');
    expect(headers.get('x-qr-proxy-secret')).toBe(SECRET);
    expect(headers.get('x-qr-client-address')).toBe('192.0.2.7');
  });

  it('sends no secret and no address without configuration, and no list as an address', () => {
    const plain = menuRequestHeaders(inbound(), {});
    expect(plain.has('x-qr-proxy-secret') || plain.has('x-qr-client-address')).toBe(false);
    const listed = menuRequestHeaders(
      inbound({ 'x-edge-client-ip': '192.0.2.7, 10.0.0.1' }),
      trusted,
    );
    expect(listed.get('x-qr-proxy-secret')).toBe(SECRET);
    expect(listed.has('x-qr-client-address')).toBe(false);
  });
});

describe('loadServerMenu', () => {
  const load = (fetch: ReturnType<typeof api>['fetch'], extra: object = {}) =>
    loadServerMenu({
      code: CODE,
      preferences: { browser: ['en-GB', 'en'] },
      inbound: inbound(),
      env: trusted,
      fetch,
      ...extra,
    });

  it('fetches the menu once from the configured API origin, uncached, in the guest language', async () => {
    const { calls, fetch } = api(json(menu('en')));
    const result = await load(fetch);
    expect(calls).toHaveLength(1);
    const [{ url, init }] = calls as [Call];
    expect(url.href).toBe('http://api.internal:4000/v1/q/' + CODE + '/menu');
    expect(init.cache).toBe('no-store');
    expect(init.redirect).toBe('error');
    const headers = new Headers(init.headers);
    expect(headers.get('x-qr-proxy-secret')).toBe(SECRET);
    expect(headers.get('x-qr-client-address')).toBe('192.0.2.7');
    expect(headers.has('cookie') || headers.has('referer')).toBe(false);
    expect(result).toMatchObject({
      kind: 'menu',
      data: { locale: 'en', point: 'Table 1', callWaiter: false },
    });
  });

  it('exposes service.callWaiter when enabled by the point settings', async () => {
    const enabled = menu('en');
    enabled.settings.service = { callWaiter: true };
    const { fetch } = api(json(enabled));
    const result = await load(fetch);
    expect(result).toMatchObject({ kind: 'menu', data: { callWaiter: true } });
  });

  it('asks for the stored choice explicitly', async () => {
    const { calls, fetch } = api(json(menu('tr')));
    await load(fetch, { preferences: { stored: 'tr', browser: ['en-GB'] } });
    expect(calls[0]?.url.search).toBe('?locale=tr');
  });

  it('fetches a second locale only when the full preference list disagrees with the API', async () => {
    const { calls, fetch } = api(
      json(menu('tr', ['tr', 'en', 'de'])),
      json(menu('de', ['tr', 'en', 'de'])),
    );
    const result = await load(fetch, { preferences: { browser: ['de-AT'] } });
    expect(calls.map((call) => call.url.search)).toEqual(['', '?locale=de']);
    expect(result).toMatchObject({ kind: 'menu', data: { locale: 'de' } });
  });

  it('passes the storage slot the browser computes for the point', async () => {
    const { fetch } = api(json(menu('en')));
    const result = await load(fetch);
    expect(result.kind === 'menu' && result.slot).toBe(await storageSlot(CODE));
    expect(storageSlotOf(CODE)).toMatch(/^[0-9a-f]{32}$/);
  });

  it('maps an unknown point to invalid, and never asks for a malformed token', async () => {
    const unknown = api(json({ statusCode: 404, message: 'UNKNOWN_POINT' }, 404));
    expect(await load(unknown.fetch)).toEqual({ kind: 'invalid' });
    const malformed = api();
    for (const code of ['short', CODE + 'x', 'Abcdefghijklmnopqrst/v', '../../healthz'])
      expect(await load(malformed.fetch, { code })).toEqual({ kind: 'invalid' });
    expect(malformed.calls).toHaveLength(0);
  });

  it('hands a 429 to the browser after one attempt, with the Retry-After it was given', async () => {
    expect(MENU_RETRIES).toBeGreaterThan(0);
    const { calls, fetch } = api(
      json({ statusCode: 429 }, 429, { 'Retry-After': '3' }),
      json(menu('en')),
    );
    expect(await load(fetch)).toEqual({ kind: 'busy', retryAfter: '3' });
    expect(calls).toHaveLength(1);
  });

  it('maps a failing or unreachable API and a malformed body to unavailable, logging no token', async () => {
    for (const answer of [
      json({ statusCode: 500 }, 500),
      json({ statusCode: 503 }, 503),
      new TypeError('fetch failed'),
      json({ not: 'a menu' }),
    ]) {
      const lines: Record<string, unknown>[] = [];
      const { fetch } = api(answer);
      expect(
        await load(fetch, { log: (line: Record<string, unknown>) => lines.push(line) }),
      ).toEqual({
        kind: 'unavailable',
      });
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatchObject({ event: 'menu_unavailable', point: pointTag(CODE) });
      expect(JSON.stringify(lines)).not.toContain(CODE);
    }
  });

  it('gives up when the time is over, as unavailable', async () => {
    const fetch = vi.fn(
      (_url: URL, init: RequestInit) =>
        new Promise<Response>((_resolve, reject) =>
          init.signal?.addEventListener('abort', () => reject(new Error('aborted'))),
        ),
    );
    const controller = new AbortController();
    const result = load(fetch, { signal: controller.signal });
    controller.abort(new DOMException('Timed out', 'TimeoutError'));
    expect(await result).toEqual({ kind: 'unavailable' });
  });
});
