import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_RESPONSE_BYTES } from '../../../../../../api-upstream';
import { GET, HEAD } from './route';
import { STREAM_IDLE_TIMEOUT_MS, proxyAdminStream } from './stream-proxy';

const PANEL = 'http://127.0.0.1:3182';
const API = 'http://127.0.0.1:3180';
const BRANCH_ID = '11111111-1111-4111-8111-111111111111';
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
let reply: (init: RequestInit) => Response | Promise<Response>;

beforeEach(() => {
  for (const [name, value] of Object.entries(lab)) vi.stubEnv(name, value);
  calls = [];
  reply = () =>
    new Response(
      new ReadableStream({
        start(c) {
          c.enqueue(new TextEncoder().encode(': connected\n\n'));
          c.close();
        },
      }),
      { status: 200, headers: { 'content-type': 'text/event-stream; charset=utf-8' } },
    );
  vi.stubGlobal('fetch', (input: URL | string, init: RequestInit) => {
    calls.push({ url: String(input), init });
    try {
      return Promise.resolve(reply(init));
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

describe('admin stream proxy route', () => {
  it('refuses HEAD without opening an upstream stream', () => {
    const response = HEAD();
    expect(response.status).toBe(405);
    expect(response.headers.get('allow')).toBe('GET');
    expect(calls).toEqual([]);
  });

  it('forwards allow-listed headers, Last-Event-ID, Origin, trust headers and query string', async () => {
    const response = await GET(
      request(`/api/admin/branches/${BRANCH_ID}/stream?after=42`, {
        headers: {
          accept: 'text/event-stream',
          cookie: 'qr-staff=secret',
          'last-event-id': '55',
          'x-edge-client-ip': '192.0.2.8',
          'x-qr-proxy-secret': 'forged',
          'x-forwarded-for': '198.51.100.1',
          'x-request-id': 'browser-id',
          authorization: 'Bearer nope',
        },
      }),
    );
    expect(response.status).toBe(200);
    expect(calls[0]?.url).toBe(`${API}/v1/admin/branches/${BRANCH_ID}/stream?after=42`);
    const sent = new Headers(calls[0]?.init.headers);
    expect([...sent.keys()].sort()).toEqual([
      'accept',
      'cookie',
      'last-event-id',
      'origin',
      'x-qr-client-address',
      'x-qr-panel',
      'x-qr-proxy-secret',
      'x-request-id',
    ]);
    expect(sent.get('origin')).toBe(PANEL);
    expect(sent.get('x-qr-panel')).toBe('1');
    expect(sent.get('last-event-id')).toBe('55');
    expect(sent.get('x-qr-proxy-secret')).toBe(lab.QR_PROXY_SECRET);
    expect(sent.get('x-qr-client-address')).toBe('192.0.2.8');
    expect(sent.get('x-request-id')).not.toBe('browser-id');
    expect(calls[0]?.init.redirect).toBe('manual');
    expect(response.headers.get('content-type')).toBe('text/event-stream; charset=utf-8');
    expect(response.headers.get('cache-control')).toBe('no-store, no-transform');
    expect(response.headers.get('x-accel-buffering')).toBe('no');
    expect(await response.text()).toBe(': connected\n\n');
  });

  it('refuses invalid or dot-traversal branch segments without calling upstream', async () => {
    for (const bad of [
      '/api/admin/branches/../stream',
      '/api/admin/branches/%2e%2e/stream',
      '/api/admin/branches/a%2fb/stream',
      '/api/admin/branches/.../stream',
    ]) {
      const req = new NextRequest(PANEL + `/api/admin/branches/${BRANCH_ID}/stream`);
      Object.defineProperty(req.nextUrl, 'pathname', { value: bad });
      expect((await GET(req)).status).toBe(404);
      expect(calls).toEqual([]);
    }
  });

  it('streams chunks immediately without buffering and exceeds MAX_RESPONSE_BYTES without capping', async () => {
    const chunkSize = 1024 * 1024;
    const totalChunks = Math.ceil(MAX_RESPONSE_BYTES / chunkSize) + 2;
    let pushed = 0;
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    reply = () =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(c) {
            controller = c;
            c.enqueue(new TextEncoder().encode('id: 1\nevent: changed\ndata: {}\n\n'));
          },
        }),
        { status: 200, headers: { 'content-type': 'text/event-stream; charset=utf-8' } },
      );

    const response = await GET(request(`/api/admin/branches/${BRANCH_ID}/stream`));
    const reader = response.body!.getReader();
    const first = await reader.read();
    expect(new TextDecoder().decode(first.value)).toBe('id: 1\nevent: changed\ndata: {}\n\n');

    let bytes = first.value!.byteLength;
    for (let i = 0; i < totalChunks; i++) {
      controller.enqueue(new Uint8Array(chunkSize).fill(65));
      pushed++;
      const next = await reader.read();
      bytes += next.value!.byteLength;
    }
    controller.close();
    expect((await reader.read()).done).toBe(true);
    expect(pushed).toBe(totalChunks);
    expect(bytes).toBeGreaterThan(MAX_RESPONSE_BYTES);
  });

  it('aborts upstream when the browser disconnects or cancels the stream', async () => {
    const clientAbort = new AbortController();
    let upstreamSignal: AbortSignal | undefined;
    let upstreamCancelled = false;
    reply = (init) => {
      upstreamSignal = init.signal ?? undefined;
      return new Response(
        new ReadableStream<Uint8Array>({
          start(c) {
            c.enqueue(new TextEncoder().encode(': connected\n\n'));
          },
          cancel() {
            upstreamCancelled = true;
          },
        }),
        { status: 200, headers: { 'content-type': 'text/event-stream; charset=utf-8' } },
      );
    };

    const response = await GET(
      request(`/api/admin/branches/${BRANCH_ID}/stream`, { signal: clientAbort.signal }),
    );
    const reader = response.body!.getReader();
    await reader.read();
    expect(upstreamSignal?.aborted).toBe(false);
    await reader.cancel();
    expect(upstreamSignal?.aborted).toBe(true);
    expect(upstreamCancelled).toBe(true);
  });

  it('closes the stream and aborts upstream when the idle timeout expires', async () => {
    expect(STREAM_IDLE_TIMEOUT_MS).toBeGreaterThan(20_000);
    let upstreamSignal: AbortSignal | undefined;
    reply = (init) => {
      upstreamSignal = init.signal ?? undefined;
      return new Response(new ReadableStream<Uint8Array>({ start() {} }), {
        status: 200,
        headers: { 'content-type': 'text/event-stream; charset=utf-8' },
      });
    };

    const response = await proxyAdminStream(request(`/api/admin/branches/${BRANCH_ID}/stream`), {
      idleTimeoutMs: 40,
    });
    const reader = response.body!.getReader();
    const result = await reader.read();
    expect(result.done).toBe(true);
    expect(upstreamSignal?.aborted).toBe(true);
  });

  it('passes through non-200 JSON errors and turns redirects or network failures into 502', async () => {
    reply = () =>
      new Response(JSON.stringify({ statusCode: 429, message: 'STREAM_LIMIT' }), {
        status: 429,
        headers: { 'content-type': 'application/json', 'retry-after': '5', server: 'hidden' },
      });
    const limited = await GET(request(`/api/admin/branches/${BRANCH_ID}/stream`));
    expect(limited.status).toBe(429);
    expect(limited.headers.get('retry-after')).toBe('5');
    expect(limited.headers.has('server')).toBe(false);
    expect(await limited.json()).toEqual({ statusCode: 429, message: 'STREAM_LIMIT' });

    reply = () => new Response(null, { status: 302, headers: { location: 'https://evil.test/' } });
    const redirect = await GET(request(`/api/admin/branches/${BRANCH_ID}/stream`));
    expect(redirect.status).toBe(502);
    expect(redirect.headers.has('location')).toBe(false);

    reply = () => {
      throw new TypeError('fetch failed');
    };
    expect((await GET(request(`/api/admin/branches/${BRANCH_ID}/stream`))).status).toBe(502);
  });
});
