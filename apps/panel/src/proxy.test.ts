import { NextRequest } from 'next/server';
import { describe, expect, it } from 'vitest';
import { addProxyTrust, buildAdminProxyHeaders, readCappedBytes } from './api-upstream';
import { proxy } from './proxy';
import { proxyTrust } from './proxy-config.mjs';

const SECRET = 'p'.repeat(40);
const PANEL = 'http://127.0.0.1:3182';
// Local mode, as the lab runs the panel: loopback http origins are accepted only there.
const trusted = {
  QR_MODE: 'local',
  QR_PANEL_ORIGIN: PANEL,
  QR_PROXY_SECRET: SECRET,
  QR_CLIENT_ADDRESS_HEADER: 'X-Edge-Client-IP',
};

describe('proxyTrust', () => {
  it('accepts neither (local mode only) or both valid values', () => {
    expect(proxyTrust({ QR_MODE: 'local' })).toBeNull();
    expect(proxyTrust(trusted)).toEqual({ secret: SECRET, addressHeader: 'x-edge-client-ip' });
  });

  it.each([
    [{}, /required outside local mode/],
    [{ QR_MODE: 'production' }, /required outside local mode/],
    [{ QR_PROXY_SECRET: SECRET }, /set together/],
    [{ QR_CLIENT_ADDRESS_HEADER: 'x-edge-client-ip' }, /set together/],
    [{ ...trusted, QR_PROXY_SECRET: 'short' }, /QR_PROXY_SECRET must be/],
    [{ ...trusted, QR_CLIENT_ADDRESS_HEADER: 'x-qr-ip' }, /outside x-qr-/],
  ])('refuses invalid configuration %#', (env, pattern) => {
    expect(() => proxyTrust(env)).toThrow(pattern);
  });
});

describe('buildAdminProxyHeaders', () => {
  const inbound = (extra: Record<string, string> = {}) =>
    new Headers({
      accept: 'application/json',
      cookie: 'qr-staff=secret-token',
      'x-qr-proxy-secret': 'forged',
      'x-qr-client-address': '203.0.113.9',
      'x-edge-client-ip': '192.0.2.10',
      'x-forwarded-for': '198.51.100.1',
      ...extra,
    });

  it('forwards cookie, trust headers, Origin and X-QR-Panel on GET while stripping forged x-qr-*', () => {
    const result = buildAdminProxyHeaders(inbound(), 'GET', trusted);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.headers.get('cookie')).toBe('qr-staff=secret-token');
    expect(result.headers.get('origin')).toBe(PANEL);
    expect(result.headers.get('x-qr-panel')).toBe('1');
    expect(result.headers.get('x-qr-proxy-secret')).toBe(SECRET);
    expect(result.headers.get('x-qr-client-address')).toBe('192.0.2.10');
    expect(result.headers.has('x-forwarded-for')).toBe(false);
  });

  it('sends its own request id instead of the browser one', () => {
    const forged = inbound({ 'x-request-id': 'browser-chosen-id' });
    const first = buildAdminProxyHeaders(forged, 'GET', trusted);
    const second = buildAdminProxyHeaders(forged, 'GET', trusted);
    if (!first.ok || !second.ok) throw new Error('expected forwarded headers');
    const id = first.headers.get('x-request-id') ?? '';
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(second.headers.get('x-request-id')).not.toBe(id);
  });

  it('refuses state-changing requests missing matching Origin or X-QR-Panel: 1', () => {
    expect(buildAdminProxyHeaders(inbound(), 'POST', trusted)).toEqual({
      ok: false,
      reason: 'ORIGIN_REFUSED',
    });
    expect(
      buildAdminProxyHeaders(
        inbound({ origin: 'https://evil.example', 'x-qr-panel': '1' }),
        'POST',
        trusted,
      ),
    ).toEqual({ ok: false, reason: 'ORIGIN_REFUSED' });
    expect(buildAdminProxyHeaders(inbound({ origin: PANEL }), 'PATCH', trusted)).toEqual({
      ok: false,
      reason: 'ORIGIN_REFUSED',
    });
  });

  it('allows state-changing requests with matching Origin and X-QR-Panel: 1 and forwards If-Match and Idempotency-Key', () => {
    const result = buildAdminProxyHeaders(
      inbound({
        origin: PANEL,
        'x-qr-panel': '1',
        'if-match': '"4"',
        'idempotency-key': '11111111-1111-4111-8111-111111111111',
        'content-type': 'application/json',
      }),
      'POST',
      trusted,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.headers.get('if-match')).toBe('"4"');
    expect(result.headers.get('idempotency-key')).toBe('11111111-1111-4111-8111-111111111111');
    expect(result.headers.get('x-qr-proxy-secret')).toBe(SECRET);
    expect(result.headers.get('x-qr-client-address')).toBe('192.0.2.10');
  });

  it('drops invalid or multi-entry edge client addresses', () => {
    const headers = addProxyTrust(
      new Headers(),
      inbound({ 'x-edge-client-ip': '192.0.2.10, 198.51.100.1' }),
      trusted,
    );
    expect(headers.get('x-qr-proxy-secret')).toBe(SECRET);
    expect(headers.has('x-qr-client-address')).toBe(false);
  });
});

describe('readCappedBytes', () => {
  const streamOf = (size: number) =>
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(size).fill(65));
        controller.close();
      },
    });

  it('reads streams up to the cap and returns null when exceeded', async () => {
    const ok = await readCappedBytes(streamOf(100), 100);
    expect(ok?.byteLength).toBe(100);
    expect(await readCappedBytes(streamOf(101), 100)).toBeNull();
  });
});

describe('panel proxy middleware', () => {
  it('attaches nonce CSP with frame-ancestors none and Cache-Control: no-store to pages', () => {
    const response = proxy(new NextRequest('http://127.0.0.1:3182/yapi'));
    const csp = response.headers.get('content-security-policy') ?? '';
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("default-src 'self'");
    expect(csp).toMatch(/script-src 'self' 'nonce-[^']+' 'strict-dynamic'/);
    expect(response.headers.get('cache-control')).toBe('no-store');
  });
});
