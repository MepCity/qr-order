import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { UNMATCHED_ROUTE, loggedRoute, resolveRequestId } from '../../src/http.js';
import { describeError, redactPaths } from '../../src/logging.js';

const sha = (s: string) => createHash('sha256').update(s).digest('hex');

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

describe('resolveRequestId', () => {
  it.each(['abc', 'req-123_A.b', 'a'.repeat(64), '0f6b2c1e-1d0c-4d5e-9a2b-3c4d5e6f7a8b'])(
    'accepts the safe inbound id %s',
    (id) => expect(resolveRequestId(id)).toBe(id),
  );

  it.each([
    undefined,
    '',
    'a'.repeat(65),
    'has space',
    'line\nbreak',
    '-leading-dash',
    '"quoted"',
    'ünicode',
    ['a', 'b'],
  ])('replaces an unsafe or missing id %#', (id) => {
    const resolved = resolveRequestId(id);
    expect(resolved).toMatch(uuid);
    expect(resolveRequestId(id)).not.toBe(resolved);
  });
});

describe('loggedRoute', () => {
  const token = 'AbCdEfGhIjKlMnOpQrStUv';

  it('logs the route template and a short stable point reference, never the token', () => {
    const menu = loggedRoute('GET', '/v1/q/' + token + '/menu?locale=en');
    expect(menu).toEqual({ route: '/v1/q/:token/menu', point: sha(token).slice(0, 12) });
    expect(loggedRoute('POST', '/v1/q/' + token + '/orders')).toEqual({
      route: '/v1/q/:token/orders',
      point: menu.point,
    });
    expect(loggedRoute('POST', '/v1/q/' + token + '/sessions').route).toBe('/v1/q/:token/sessions');
    expect(loggedRoute('GET', '/v1/q/' + token + '/orders/abc').route).toBe(
      '/v1/q/:token/orders/:id',
    );
    expect(loggedRoute('GET', '/v1/q/' + token + '/rounds').route).toBe('/v1/q/:token/rounds');
    expect(loggedRoute('POST', '/v1/q/' + token + '/rounds/abc/withdraw').route).toBe(
      '/v1/q/:token/rounds/:id/withdraw',
    );
    expect(loggedRoute('POST', '/v1/q/' + token + '/calls').route).toBe('/v1/q/:token/calls');
    expect(loggedRoute('DELETE', '/v1/q/' + token + '/calls/abc').route).toBe(
      '/v1/q/:token/calls/:id',
    );
    expect(loggedRoute('GET', '/readyz')).toEqual({ route: '/readyz' });
    expect(loggedRoute('GET', '/healthz')).toEqual({ route: '/healthz' });
    expect(loggedRoute('HEAD', '/healthz')).toEqual({ route: '/healthz' });
  });

  it('logs no point for a malformed token on a known route', () => {
    expect(loggedRoute('GET', '/v1/q/short/menu')).toEqual({ route: '/v1/q/:token/menu' });
  });

  it.each([
    ['GET', '/V1/Q/' + token + '/menu'],
    ['GET', '//v1/q/' + token + '/menu'],
    ['GET', '/v1//q/' + token + '/menu'],
    ['GET', '/v1/q/' + token + '/menu/'],
    ['GET', '/v1/q/' + token + '%2Fmenu'],
    ['GET', '/v1/q/' + token + '/MENU'],
    ['GET', '/v1/q/' + token],
    ['GET', '/v1/q/' + token + '/orders'],
    ['DELETE', '/v1/q/' + token + '/menu'],
    ['GET', '/anything/' + token],
    [undefined, undefined],
  ])('logs %s %s as UNMATCHED without any of its text', (method, url) => {
    const logged = loggedRoute(method, url);
    expect(logged).toEqual({ route: UNMATCHED_ROUTE });
    expect(JSON.stringify(logged)).not.toContain(token);
  });
});

describe('redactPaths', () => {
  it('removes QR tokens from error text whatever the spelling', () => {
    const token = 'AbCdEfGhIjKlMnOpQrStUv';
    for (const text of [
      'Cannot GET /v1/q/' + token + '/menu',
      'Cannot GET //V1/Q/' + token + '/menu',
      'at /v1//q/' + token,
    ]) {
      const redacted = redactPaths(text);
      expect(redacted).not.toContain(token);
      expect(redacted).toContain('/v1/q/:token');
    }
    const error = new Error('Cannot GET /V1/Q/' + token + '/menu');
    expect(JSON.stringify(describeError(error))).not.toContain(token);
  });
});
