import { ORDER_BODY_LIMIT_BYTES } from '@qr/domain';
import { NextRequest } from 'next/server';
import { describe, expect, it } from 'vitest';
import nextConfig from '../next.config.mjs';
import { proxyTrust } from './proxy-config.mjs';
import { PROXY_BODY_BUFFER_BYTES, apiRequestHeaders, bodyOverLimit, proxy } from './proxy';

const SECRET = 's'.repeat(40);
const trusted = { QR_PROXY_SECRET: SECRET, QR_CLIENT_ADDRESS_HEADER: 'X-Edge-Client-IP' };

describe('apiRequestHeaders', () => {
  const inbound = (edge = '192.0.2.7') =>
    new Headers({
      accept: 'application/json',
      'x-qr-proxy-secret': 'forged',
      'X-QR-Client-Address': '203.0.113.9',
      'x-forwarded-for': '198.51.100.1',
      'x-edge-client-ip': edge,
    });

  it('drops every x-qr-* header a browser sends and adds nothing without configuration', () => {
    const headers = apiRequestHeaders(inbound(), {});
    expect(headers.get('accept')).toBe('application/json');
    expect(headers.has('x-qr-proxy-secret')).toBe(false);
    expect(headers.has('x-qr-client-address')).toBe(false);
  });

  it('proves itself with the secret and forwards the address from the edge header only', () => {
    const headers = apiRequestHeaders(inbound(), trusted);
    expect(headers.get('x-qr-proxy-secret')).toBe(SECRET);
    expect(headers.get('x-qr-client-address')).toBe('192.0.2.7');
    expect(apiRequestHeaders(inbound('2001:db8::1'), trusted).get('x-qr-client-address')).toBe(
      '2001:db8::1',
    );
  });

  it('forwards no address when the edge header is missing or not exactly one address', () => {
    for (const edge of ['192.0.2.7, 198.51.100.1', 'unknown', '', '192.0.2.7 198.51.100.1']) {
      const headers = apiRequestHeaders(inbound(edge), trusted);
      expect(headers.get('x-qr-proxy-secret')).toBe(SECRET);
      expect(headers.has('x-qr-client-address')).toBe(false);
    }
  });
});

describe('proxyTrust', () => {
  it('is off without either setting and complete with both', () => {
    expect(proxyTrust({})).toBeNull();
    expect(proxyTrust({ QR_PROXY_SECRET: '', QR_CLIENT_ADDRESS_HEADER: '' })).toBeNull();
    expect(proxyTrust(trusted)).toEqual({ secret: SECRET, addressHeader: 'x-edge-client-ip' });
  });

  it.each([
    [{ QR_PROXY_SECRET: SECRET }, /set together/],
    [{ QR_CLIENT_ADDRESS_HEADER: 'x-edge-client-ip' }, /set together/],
    [{ ...trusted, QR_PROXY_SECRET: 'short' }, /QR_PROXY_SECRET must be/],
    [{ ...trusted, QR_CLIENT_ADDRESS_HEADER: 'x-qr-client-address' }, /outside x-qr-/],
    [{ ...trusted, QR_CLIENT_ADDRESS_HEADER: 'bad header' }, /header name/],
  ])('refuses an inconsistent or invalid configuration %#', (env, message) => {
    expect(() => proxyTrust(env)).toThrow(message);
    expect(() => apiRequestHeaders(new Headers(), env)).toThrow(message);
  });

  it('never echoes the secret in its errors', () => {
    try {
      proxyTrust({ QR_PROXY_SECRET: SECRET });
    } catch (error) {
      expect(String(error)).not.toContain(SECRET);
    }
  });
});

describe('API request bodies', () => {
  const orders = 'http://localhost/api/v1/points/abc/orders';
  const post = (body: BodyInit) => {
    // A streamed body needs half duplex in Node's fetch; RequestInit does not name it.
    const init: RequestInit & { duplex: 'half' } = { method: 'POST', body, duplex: 'half' };
    return new NextRequest(new Request(orders, init));
  };
  /** A body sent in pieces, with no declared length. */
  const chunked = (size: number) =>
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (let sent = 0; sent < size; sent += 65536)
          controller.enqueue(new Uint8Array(Math.min(65536, size - sent)));
        controller.close();
      },
    });

  it('answers 413 itself for a body over the API limit, declared or counted', async () => {
    const over = 'x'.repeat(ORDER_BODY_LIMIT_BYTES + 1);
    for (const request of [post(over), post(chunked(ORDER_BODY_LIMIT_BYTES + 1))]) {
      const response = await proxy(request);
      expect(response.status).toBe(413);
      expect(await response.json()).toEqual({ statusCode: 413, message: 'PAYLOAD_TOO_LARGE' });
    }
  });

  it('forwards a body at the limit untouched', async () => {
    const at = 'x'.repeat(ORDER_BODY_LIMIT_BYTES);
    expect(await bodyOverLimit(post(at))).toBe(false);
    expect(await bodyOverLimit(post(chunked(ORDER_BODY_LIMIT_BYTES)))).toBe(false);
    const forwarded = await proxy(post(at));
    expect(forwarded.status).toBe(200);
    expect(forwarded.headers.get('x-middleware-rewrite')).toMatch(/\/v1\/points\/abc\/orders$/);
    expect(await bodyOverLimit(new NextRequest(orders))).toBe(false);
  });

  it('is buffered by Next far enough for a cut-short body to stay over the limit', () => {
    expect(nextConfig.experimental.proxyClientMaxBodySize).toBe(PROXY_BODY_BUFFER_BYTES);
    // Next drops the whole read that crosses its buffer: what is left is still over the limit.
    expect(PROXY_BODY_BUFFER_BYTES - 65536).toBeGreaterThan(ORDER_BODY_LIMIT_BYTES);
  });

  it('forwards x-qr-token only on /api/v1/pay/ while still stripping proxy trust headers', async () => {
    const payReq = new NextRequest('http://localhost/api/v1/pay/' + 'a'.repeat(43), {
      headers: {
        'x-qr-token': 't'.repeat(22),
        'x-qr-proxy-secret': 'forged',
        'x-qr-client-address': '203.0.113.1',
      },
    });
    const payRes = await proxy(payReq);
    expect(payRes.headers.get('x-middleware-request-x-qr-token')).toBe('t'.repeat(22));
    expect(payRes.headers.get('x-middleware-request-x-qr-proxy-secret')).toBeNull();
    expect(payRes.headers.get('x-middleware-request-x-qr-client-address')).toBeNull();

    const otherReq = new NextRequest('http://localhost/api/v1/q/abc/menu', {
      headers: { 'x-qr-token': 't'.repeat(22) },
    });
    const otherRes = await proxy(otherReq);
    expect(otherRes.headers.get('x-middleware-request-x-qr-token')).toBeNull();
  });
});

describe('the provider return page', () => {
  const code = 'A'.repeat(20) + '_-' + 'z'.repeat(21);
  const form = (path: string, origin = 'https://sandbox-cpp.iyzipay.com') =>
    new NextRequest(
      new Request('http://localhost' + path, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', origin },
        body: 'token=MARKER-TOKEN-1',
      }),
    );

  it('answers a cross-site form POST to /odeme/<code> with 303 to the same address', async () => {
    for (const origin of ['https://sandbox-cpp.iyzipay.com', 'null', 'https://evil.example']) {
      const response = await proxy(form('/odeme/' + code, origin));
      expect(response.status).toBe(303);
      expect(response.headers.get('location')).toBe('/odeme/' + code);
      expect(response.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(response.headers.get('set-cookie')).toBeNull();
      expect(await response.text()).toBe('');
    }
    const query = await proxy(form('/odeme/' + code + '?lang=tr'));
    expect(query.headers.get('location')).toBe('/odeme/' + code + '?lang=tr');
  });

  it('leaves a POST to any other path and a GET of the page as they were', async () => {
    for (const path of [
      '/odeme/' + code.slice(1),
      '/odeme/' + code + 'x',
      '/odeme/' + code + '/x',
      '/odeme/' + code.slice(1) + '.',
      '/odeme',
      '/q/abc',
      '/',
    ]) {
      const response = await proxy(form(path));
      expect(response.status, path).toBe(200);
      expect(response.headers.get('location')).toBeNull();
      expect(response.headers.get('x-middleware-next')).toBe('1');
    }
    const page = await proxy(new NextRequest('http://localhost/odeme/' + code));
    expect(page.status).toBe(200);
    expect(page.headers.get('x-middleware-next')).toBe('1');
  });
});
