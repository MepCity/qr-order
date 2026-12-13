import { describe, expect, it } from 'vitest';
import { apiRequestHeaders } from './proxy';

const SECRET = 's'.repeat(40);

describe('apiRequestHeaders', () => {
  const inbound = () =>
    new Headers({
      accept: 'application/json',
      'x-qr-proxy-secret': 'forged',
      'X-QR-Client-Address': '203.0.113.9',
      'x-forwarded-for': '198.51.100.1',
      'x-edge-client-ip': '192.0.2.7',
    });

  it('drops every x-qr-* header a browser sends and adds nothing without a configured secret', () => {
    const headers = apiRequestHeaders(inbound(), {});
    expect(headers.get('accept')).toBe('application/json');
    expect(headers.has('x-qr-proxy-secret')).toBe(false);
    expect(headers.has('x-qr-client-address')).toBe(false);
  });

  it('proves itself with the secret but names no client unless an edge header is configured', () => {
    const headers = apiRequestHeaders(inbound(), { QR_PROXY_SECRET: SECRET });
    expect(headers.get('x-qr-proxy-secret')).toBe(SECRET);
    expect(headers.has('x-qr-client-address')).toBe(false);
  });

  it('forwards the client address only from the configured edge header', () => {
    const headers = apiRequestHeaders(inbound(), {
      QR_PROXY_SECRET: SECRET,
      QR_CLIENT_ADDRESS_HEADER: 'X-Edge-Client-IP',
    });
    expect(headers.get('x-qr-client-address')).toBe('192.0.2.7');
    // A header the browser controls cannot be chosen as the source.
    const looped = apiRequestHeaders(inbound(), {
      QR_PROXY_SECRET: SECRET,
      QR_CLIENT_ADDRESS_HEADER: 'x-qr-client-address',
    });
    expect(looped.has('x-qr-client-address')).toBe(false);
  });
});
