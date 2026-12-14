import { describe, expect, it } from 'vitest';
import { createHash, randomUUID } from 'node:crypto';
import {
  ADMIN_PREFIX,
  SERVED_ROUTES,
  UNMATCHED_ROUTE,
  loggedRoute,
  matchRoute,
  resolveRequestId,
} from '../../src/http.js';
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
    expect(loggedRoute('GET', '/v1/q/' + token + '/bill').route).toBe('/v1/q/:token/bill');
    expect(loggedRoute('POST', '/v1/q/' + token + '/payments').route).toBe('/v1/q/:token/payments');
    expect(loggedRoute('GET', '/v1/q/' + token + '/payments/abc').route).toBe(
      '/v1/q/:token/payments/:id',
    );
    expect(loggedRoute('POST', '/v1/q/' + token + '/payments/abc/cancel').route).toBe(
      '/v1/q/:token/payments/:id/cancel',
    );
    const returnCode = 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789abcdefg';
    const payGet = loggedRoute('GET', '/v1/pay/' + returnCode);
    expect(payGet).toEqual({ route: '/v1/pay/:returnCode' });
    expect(JSON.stringify(payGet)).not.toContain(returnCode);
    const payPost = loggedRoute('POST', '/v1/pay/' + returnCode);
    expect(payPost).toEqual({ route: '/v1/pay/:returnCode' });
    expect(JSON.stringify(payPost)).not.toContain(returnCode);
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

  it('removes payment return codes from error text whatever the spelling', () => {
    const code = 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789abcdefg';
    for (const text of ['Cannot GET /v1/pay/' + code, 'Cannot POST //V1/PAY/' + code + '?x=1']) {
      const redacted = redactPaths(text);
      expect(redacted).not.toContain(code);
      expect(redacted).toContain('/v1/pay/:returnCode');
    }
  });
});

describe('route inventory classification', () => {
  it('classifies every route in SERVED_ROUTES as guest, admin, hook, pay-return or ops', () => {
    const counts = { guest: 0, admin: 0, hook: 0, payReturn: 0, ops: 0 };
    const sampleToken = 'AbCdEfGhIjKlMnOpQrStUv';
    const sampleCode = 'a'.repeat(43);
    for (const { verb, route } of SERVED_ROUTES) {
      const url = route
        .replace(':token', sampleToken)
        .replace(':returnCode', sampleCode)
        .replace(':accountId', randomUUID())
        .replace(':scope', 'branch')
        .replace(':menuId', randomUUID())
        .replace(':sectionId', 'coffee')
        .replace(':productId', 'latte')
        .replace(':groupId', 'milk')
        .replace(':choiceId', 'oat')
        .replace(':itemNo', '1')
        .replace(':id', randomUUID());
      const matched = matchRoute(verb, url);
      expect(matched.route).toBe(route);
      if (route.startsWith('/v1/q/')) {
        expect(matched.token).toBe(sampleToken);
        expect(matched.limit).toBeDefined();
        expect(matched.admin).toBeUndefined();
        expect(matched.payReturn).toBeUndefined();
        counts.guest++;
      } else if (route.startsWith(ADMIN_PREFIX)) {
        expect(matched.admin).toBeDefined();
        expect(matched.token).toBeUndefined();
        expect(matched.payReturn).toBeUndefined();
        counts.admin++;
      } else if (route.startsWith('/v1/hooks/')) {
        expect(matched).toEqual({ route: '/v1/hooks/payments/:accountId' });
        counts.hook++;
      } else if (route.startsWith('/v1/pay/')) {
        expect(matched).toEqual({ route: '/v1/pay/:returnCode', payReturn: true });
        counts.payReturn++;
      } else if (route === '/healthz' || route === '/readyz') {
        expect(matched).toEqual({ route });
        counts.ops++;
      } else {
        throw new Error(`unclassified route: ${verb} ${route}`);
      }
    }
    expect(counts).toEqual({ guest: 12, admin: 139, hook: 1, payReturn: 2, ops: 2 });
    expect(Object.values(counts).reduce((a, b) => a + b, 0)).toBe(SERVED_ROUTES.length);
  });
});
