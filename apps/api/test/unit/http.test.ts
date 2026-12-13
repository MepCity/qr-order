import { describe, expect, it } from 'vitest';
import { resolveRequestId } from '../../src/http.js';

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
