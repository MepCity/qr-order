import { randomUUID } from 'node:crypto';
import { OPTION_ID_PATTERN, PRODUCT_ID_PATTERN } from '@qr/domain';
import { describe, expect, it } from 'vitest';
import {
  checkPermutation,
  computePositionUpdates,
  diffOrderedLinks,
} from '../../src/admin/menu-child.js';
import {
  createMenuBody,
  createMenuItemBody,
  createSectionBody,
  parseBindingScope,
  putChoiceOverrideBody,
  putMenuBindingBody,
} from '../../src/admin/menu-structure-validation.js';
import {
  createOptionChoiceBody,
  createOptionGroupBody,
  createProductBody,
  decodeSlugCursor,
  parseSlug,
  putProductOptionGroupsBody,
  updateProductBody,
} from '../../src/admin/menu-validation.js';
import { encodeCursor } from '../../src/admin/pagination.js';
import { parseAdmin } from '../../src/admin/validation.js';
import { ApiError } from '../../src/errors.js';

function catchApiError(fn: () => unknown): ApiError {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(ApiError);
    return error as ApiError;
  }
  throw new Error('Expected ApiError');
}

describe('K3 slug cursor and parameter parsers', () => {
  it('encodes and decodes slug cursors losslessly and rejects bad slugs or shapes', () => {
    const ts = '2026-12-14T04:12:00.654321Z';
    const cursor = encodeCursor(ts, 'iced-latte');
    expect(decodeSlugCursor(cursor, PRODUCT_ID_PATTERN)).toEqual({
      createdAt: ts,
      id: 'iced-latte',
    });

    for (const bad of [
      '',
      'not-base64!!!',
      Buffer.from('{}').toString('base64url'),
      Buffer.from(JSON.stringify({ v: 1, t: ts, i: 'UPPER_BAD' })).toString('base64url'),
      Buffer.from(JSON.stringify({ v: 2, t: ts, i: 'iced-latte' })).toString('base64url'),
    ]) {
      const error = catchApiError(() => decodeSlugCursor(bad, PRODUCT_ID_PATTERN));
      expect(error).toMatchObject({
        status: 400,
        code: 'INVALID_REQUEST',
        details: { fields: [{ field: 'cursor', reason: 'invalid cursor' }] },
      });
    }
  });

  it('validates slug params and menu binding scopes', () => {
    expect(parseSlug('iced-latte', PRODUCT_ID_PATTERN, 'productId')).toBe('iced-latte');
    expect(parseSlug('sut-secimi', OPTION_ID_PATTERN, 'groupId')).toBe('sut-secimi');
    expect(
      catchApiError(() => parseSlug('Bad_Slug', PRODUCT_ID_PATTERN, 'productId')),
    ).toMatchObject({
      status: 400,
      code: 'INVALID_REQUEST',
      details: { fields: [{ field: 'productId', reason: 'invalid identifier' }] },
    });

    expect(parseBindingScope('branch')).toEqual({ scope: 'branch', level: 'BRANCH' });
    expect(parseBindingScope('area')).toEqual({ scope: 'area', level: 'AREA' });
    expect(parseBindingScope('point')).toEqual({ scope: 'point', level: 'POINT' });
    expect(catchApiError(() => parseBindingScope('tenant'))).toMatchObject({
      status: 400,
      code: 'INVALID_REQUEST',
      details: { fields: [{ field: 'scope', reason: 'must be one of branch, area, point' }] },
    });
  });
});

describe('K3 permutation and ordered-link diff helpers', () => {
  it('checks exact permutations and rejects missing, extra or duplicate ids with 409 ORDER_MISMATCH', () => {
    expect(() => checkPermutation(['a', 'b', 'c'], ['c', 'a', 'b'])).not.toThrow();
    expect(() => checkPermutation([], [])).not.toThrow();
    for (const [current, requested] of [
      [['a', 'b'], ['a']],
      [
        ['a', 'b'],
        ['a', 'b', 'c'],
      ],
      [
        ['a', 'b'],
        ['a', 'c'],
      ],
      [
        ['a', 'b'],
        ['a', 'a'],
      ],
    ] as const) {
      expect(catchApiError(() => checkPermutation(current, requested))).toMatchObject({
        status: 409,
        code: 'ORDER_MISMATCH',
      });
    }
  });

  it('computes minimal deterministic position updates sorted by ascending id', () => {
    const current = [
      { id: 'c', position: 0 },
      { id: 'b', position: 1 },
      { id: 'a', position: 2 },
    ];
    expect(computePositionUpdates(current, ['c', 'b', 'a'])).toEqual([]);
    expect(computePositionUpdates(current, ['b', 'a', 'c'])).toEqual([
      { id: 'a', position: 1 },
      { id: 'b', position: 0 },
      { id: 'c', position: 2 },
    ]);
  });

  it('diffs ordered links into minimal ascending-id delete, update and insert lists', () => {
    const existing = [
      { id: 'z', position: 0 },
      { id: 'm', position: 1 },
      { id: 'a', position: 2 },
    ];
    expect(diffOrderedLinks(existing, ['m', 'k', 'a', 'b'])).toEqual({
      toDelete: ['z'],
      toUpdate: [{ id: 'm', position: 0 }],
      toInsert: [
        { id: 'b', position: 3 },
        { id: 'k', position: 1 },
      ],
    });
  });
});

describe('K3 validation schemas', () => {
  it('accepts valid bodies and rejects domain-violating inputs with field details', () => {
    expect(
      parseAdmin(createProductBody, {
        id: 'iced-latte',
        name: { tr: '  Iced Latte ', en: 'Iced Latte' },
        description: { tr: 'Soğuk sütlü espresso' },
        taxRateBp: 1000,
        station: 'BAR',
      }),
    ).toEqual({
      id: 'iced-latte',
      name: { tr: 'Iced Latte', en: 'Iced Latte' },
      description: { tr: 'Soğuk sütlü espresso' },
      taxRateBp: 1000,
      station: 'BAR',
    });

    expect(catchApiError(() => parseAdmin(updateProductBody, {})).status).toBe(400);

    // Product option groups: max 10, distinct.
    expect(
      catchApiError(() =>
        parseAdmin(putProductOptionGroupsBody, {
          groupIds: Array.from({ length: 11 }, (_, i) => `g${i}`),
        }),
      ).status,
    ).toBe(400);
    expect(
      catchApiError(() => parseAdmin(putProductOptionGroupsBody, { groupIds: ['a', 'a'] })).status,
    ).toBe(400);

    // Option group bounds (OPTION_LIMITS.maxSelectionsPerLine = 20, max >= max(min, 1)).
    expect(
      catchApiError(() => parseAdmin(createOptionGroupBody, { name: { tr: 'G' }, min: 2, max: 1 })),
    ).toMatchObject({
      status: 400,
      details: { fields: [expect.objectContaining({ field: 'max' })] },
    });
    expect(
      catchApiError(() => parseAdmin(createOptionGroupBody, { name: { tr: 'G' }, min: 0, max: 21 }))
        .status,
    ).toBe(400);
    expect(
      catchApiError(() => parseAdmin(createOptionGroupBody, { name: { tr: 'G' }, min: 0, max: 0 }))
        .status,
    ).toBe(400);

    // Option choice defaults & negative price delta rejected.
    expect(parseAdmin(createOptionChoiceBody, { name: { tr: 'Yulaf' } })).toEqual({
      name: { tr: 'Yulaf' },
      priceDeltaMinor: 0,
      productId: null,
      available: true,
    });
    expect(
      catchApiError(() =>
        parseAdmin(createOptionChoiceBody, { name: { tr: 'X' }, priceDeltaMinor: -1 }),
      ).status,
    ).toBe(400);

    // Menu, section, item, override, binding.
    expect(parseAdmin(createMenuBody, { name: '  Ataşehir  ' })).toEqual({ name: 'Ataşehir' });
    expect(parseAdmin(createSectionBody, { name: { tr: 'Kahveler' } })).toEqual({
      name: { tr: 'Kahveler' },
    });
    expect(
      catchApiError(() => parseAdmin(createMenuItemBody, { productId: 'latte', priceMinor: 0 }))
        .status,
    ).toBe(400);
    expect(catchApiError(() => parseAdmin(putChoiceOverrideBody, {})).status).toBe(400);
    expect(
      catchApiError(() =>
        parseAdmin(putChoiceOverrideBody, { priceDeltaMinor: null, available: null }),
      ).status,
    ).toBe(400);
    expect(parseAdmin(putChoiceOverrideBody, { available: false })).toEqual({
      priceDeltaMinor: null,
      available: false,
    });
    const menuId = randomUUID();
    expect(parseAdmin(putMenuBindingBody, { menuId: menuId.toUpperCase() })).toEqual({
      menuId: menuId.toLowerCase(),
    });
  });
});
