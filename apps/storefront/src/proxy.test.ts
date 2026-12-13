import { describe, expect, it } from 'vitest';
import { proxyTrust } from './proxy-config.mjs';
import { apiRequestHeaders } from './proxy';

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
