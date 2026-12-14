import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_REQUEST_BYTES } from './api-upstream';
import { GET, POST } from './app/api/admin/[...path]/route';

const PANEL = 'http://127.0.0.1:3182';
const API = 'http://127.0.0.1:3180';
const lab = {
  QR_MODE: 'local',
  QR_API_ORIGIN: API,
  QR_PANEL_ORIGIN: PANEL,
  QR_STOREFRONT_ORIGIN: 'http://127.0.0.1:3181',
  QR_PROXY_SECRET: 'p'.repeat(40),
  QR_CLIENT_ADDRESS_HEADER: 'x-edge-client-ip',
};

type Call = { url: string; init: RequestInit };
let calls: Call[];
let reply: () => Response;

beforeEach(() => {
  for (const [name, value] of Object.entries(lab)) vi.stubEnv(name, value);
  calls = [];
  reply = () => Response.json({ ok: true });
  vi.stubGlobal('fetch', (input: URL | string, init: RequestInit) => {
    calls.push({ url: String(input), init });
    try {
      return Promise.resolve(reply());
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const request = (path: string, init: ConstructorParameters<typeof NextRequest>[1] = {}) =>
  new NextRequest(PANEL + path, init);

const write = (path: string, body: BodyInit, extra: Record<string, string> = {}) =>
  request(path, {
    method: 'POST',
    body,
    headers: { origin: PANEL, 'x-qr-panel': '1', 'content-type': 'application/json', ...extra },
  });

describe('admin proxy route: paths', () => {
  it('forwards a plain path and query to /v1/admin', async () => {
    const response = await GET(request('/api/admin/points/abc-1/qr-links?limit=5'));
    expect(response.status).toBe(200);
    expect(calls.map((c) => c.url)).toEqual([API + '/v1/admin/points/abc-1/qr-links?limit=5']);
  });

  it.each([
    '/api/admin/',
    '/api/admin/brands//x',
    '/api/admin/brands/%2F..%2Fstaff',
    '/api/admin/brands%2fx',
    '/api/admin/brands/%2e%2e',
    '/api/admin/brands/%252e',
    '/api/admin/brands/a%5Cb',
    '/api/admin/brands/...',
    '/api/admin/brands/a b',
  ])('refuses %s with 404 and never calls the API', async (path) => {
    const response = await GET(request(path));
    expect(response.status).toBe(404);
    expect(calls).toEqual([]);
  });

  it('refuses dot segments the URL parser would otherwise resolve', async () => {
    // new URL() folds "..", so the handler must see the raw request path, not a normalised one.
    const raw = new NextRequest(PANEL + '/api/admin/brands/x');
    Object.defineProperty(raw.nextUrl, 'pathname', { value: '/api/admin/brands/../staff' });
    expect((await GET(raw)).status).toBe(404);
    expect(calls).toEqual([]);
  });
});

describe('admin proxy route: requests', () => {
  it('refuses writes without the panel origin and marker', async () => {
    const response = await POST(request('/api/admin/brands', { method: 'POST', body: '{}' }));
    expect(response.status).toBe(403);
    expect(calls).toEqual([]);
  });

  it('answers 413 for a declared or streamed body over the limit', async () => {
    const big = 'x'.repeat(MAX_REQUEST_BYTES + 1);
    expect((await POST(write('/api/admin/brands', big))).status).toBe(413);
    const declared = write('/api/admin/brands', '{}', { 'content-length': '999999' });
    expect((await POST(declared)).status).toBe(413);
    expect(calls).toEqual([]);
  });

  it('sends only allow-listed headers plus its own trust headers and request id', async () => {
    await POST(
      write('/api/admin/brands', '{"name":"x"}', {
        cookie: 'qr-staff=abc',
        'idempotency-key': '11111111-1111-4111-8111-111111111111',
        'x-request-id': 'browser-id',
        'x-qr-proxy-secret': 'forged',
        'x-forwarded-for': '198.51.100.1',
        'x-edge-client-ip': '192.0.2.7',
        authorization: 'Bearer nope',
        'x-custom': '1',
      }),
    );
    const sent = new Headers(calls[0]?.init.headers);
    expect([...sent.keys()].sort()).toEqual([
      'content-type',
      'cookie',
      'idempotency-key',
      'origin',
      'x-qr-client-address',
      'x-qr-panel',
      'x-qr-proxy-secret',
      'x-request-id',
    ]);
    expect(sent.get('x-qr-proxy-secret')).toBe(lab.QR_PROXY_SECRET);
    expect(sent.get('x-qr-client-address')).toBe('192.0.2.7');
    expect(sent.get('x-request-id')).not.toBe('browser-id');
    expect(calls[0]?.init.redirect).toBe('manual');
  });
});

describe('admin proxy route: responses', () => {
  it('turns an upstream redirect into 502 without leaking its target', async () => {
    reply = () => new Response(null, { status: 302, headers: { location: 'https://evil.test/' } });
    const response = await GET(request('/api/admin/auth/me'));
    expect(response.status).toBe(502);
    expect(response.headers.has('location')).toBe(false);
  });

  it('passes every Set-Cookie through with its attributes and only allow-listed headers', async () => {
    reply = () => {
      const headers = new Headers({
        'content-type': 'application/json',
        etag: '"3"',
        'x-request-id': 'api-id',
        server: 'api',
        'x-powered-by': 'api',
      });
      headers.append('set-cookie', 'qr-staff=t1; Path=/; HttpOnly; Secure; SameSite=Strict');
      headers.append('set-cookie', 'qr-tenant=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax');
      return new Response('{"ok":true}', { status: 201, headers });
    };
    const response = await POST(write('/api/admin/auth/login', '{}'));
    expect(response.status).toBe(201);
    expect(response.headers.getSetCookie()).toEqual([
      'qr-staff=t1; Path=/; HttpOnly; Secure; SameSite=Strict',
      'qr-tenant=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax',
    ]);
    expect(response.headers.get('etag')).toBe('"3"');
    expect(response.headers.get('x-request-id')).toBe('api-id');
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.has('server')).toBe(false);
    expect(response.headers.has('x-powered-by')).toBe(false);
    expect(await response.json()).toEqual({ ok: true });
  });

  it('forwards Content-Disposition for CSV downloads', async () => {
    reply = () =>
      new Response('\uFEFFsection;key\r\n', {
        status: 200,
        headers: {
          'content-type': 'text/csv; charset=utf-8',
          'content-disposition': 'attachment; filename="day-report-atasehir-2026-12-14.csv"',
        },
      });
    const response = await GET(
      request('/api/admin/branches/b1/day-report.csv?day=2026-12-14&locale=tr'),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('content-disposition')).toBe(
      'attachment; filename="day-report-atasehir-2026-12-14.csv"',
    );
  });

  it('answers 502 when the API is unreachable', async () => {
    reply = () => {
      throw new TypeError('fetch failed');
    };
    expect((await GET(request('/api/admin/auth/me'))).status).toBe(502);
  });
});
