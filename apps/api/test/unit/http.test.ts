import { describe, expect, it } from 'vitest';
import { loggedPath, resolveRequestId } from '../../src/http.js';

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

describe('loggedPath', () => {
  it('replaces the QR token with a short stable hash and drops the query', () => {
    const token = 'AbCdEfGhIjKlMnOpQrStUv';
    const menu = loggedPath('/v1/q/' + token + '/menu?locale=en');
    expect(menu).toMatch(/^\/v1\/q\/~[a-f0-9]{12}\/menu$/);
    expect(menu).not.toContain(token);
    expect(loggedPath('/v1/q/' + token + '/orders')).toBe(menu.replace('/menu', '/orders'));
    expect(loggedPath('/v1/q/' + token.toLowerCase() + '/menu')).not.toBe(menu);
  });

  it('leaves other paths alone', () => {
    expect(loggedPath('/readyz')).toBe('/readyz');
    expect(loggedPath(undefined)).toBe('');
  });
});
