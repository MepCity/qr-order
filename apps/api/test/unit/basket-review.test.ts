import type { MenuOptionGroup } from '@qr/domain';
import { describe, expect, it } from 'vitest';
import { reviewBasket, type CatalogEntry } from '../../src/basket-review.js';

const milk: MenuOptionGroup = {
  id: 'sut',
  name: { tr: 'Süt' },
  min: 1,
  max: 1,
  choices: [
    {
      id: 'tam',
      name: { tr: 'Tam' },
      priceDeltaMinor: 0,
      available: true,
      productId: null,
      station: null,
    },
    {
      id: 'yulaf',
      name: { tr: 'Yulaf' },
      priceDeltaMinor: 2500,
      available: true,
      productId: null,
      station: null,
    },
  ],
};
const soldOutMilk: MenuOptionGroup = {
  ...milk,
  choices: milk.choices.map((c) => ({ ...c, available: false })),
};

const entry = (price_minor: number, available = true, groups: MenuOptionGroup[] = []) =>
  ({ price_minor, available, groups }) satisfies CatalogEntry;
const catalog = new Map<string, CatalogEntry>([
  ['latte', entry(18000)],
  ['mocha', entry(20000)],
  ['sold-out', entry(5000, false)],
  ['flat', entry(19000, true, [milk])],
  ['no-milk', entry(19000, true, [soldOutMilk])],
]);
const line = (productId: string, expectedUnitMinor: number, selections = [] as never[]) => ({
  productId,
  expectedUnitMinor,
  selections: selections as { groupId: string; choiceIds: string[] }[],
});
const oat = [{ groupId: 'sut', choiceIds: ['yulaf'] }] as never[];
const whole = [{ groupId: 'sut', choiceIds: ['tam'] }] as never[];

describe('reviewBasket', () => {
  it('accepts a basket that matches the catalogue, including a repeated product', () => {
    const result = reviewBasket([line('latte', 18000), line('latte', 18000)], catalog);
    expect(result).toEqual({
      ok: true,
      lines: [
        { selected: [], unitMinor: 18000 },
        { selected: [], unitMinor: 18000 },
      ],
    });
  });

  it('prices selections into the unit price', () => {
    const result = reviewBasket([line('flat', 21500, oat), line('flat', 19000, whole)], catalog);
    expect(result.ok && result.lines.map((l) => l.unitMinor)).toEqual([21500, 19000]);
  });

  it('reports every offending product once, in basket order, with the first line index', () => {
    const result = reviewBasket(
      [
        line('latte', 18000),
        line('mocha', 1),
        line('missing', 1),
        line('mocha', 2),
        line('sold-out', 5000),
      ],
      catalog,
    );
    expect(result).toEqual({
      ok: false,
      code: 'ITEM_UNAVAILABLE',
      issues: [
        { index: 1, productId: 'mocha', reason: 'PRICE_CHANGED', currentUnitMinor: 20000 },
        { index: 2, productId: 'missing', reason: 'ITEM_UNAVAILABLE' },
        { index: 4, productId: 'sold-out', reason: 'ITEM_UNAVAILABLE' },
      ],
    });
  });

  it('flags a repeated product when only a later line is stale', () => {
    expect(reviewBasket([line('latte', 18000), line('latte', 17000)], catalog)).toEqual({
      ok: false,
      code: 'PRICE_CHANGED',
      issues: [{ index: 1, productId: 'latte', reason: 'PRICE_CHANGED', currentUnitMinor: 18000 }],
    });
  });

  it('reports a stale price once per product and selection combination', () => {
    const result = reviewBasket(
      [line('flat', 1, oat), line('flat', 1, whole), line('flat', 2, oat)],
      catalog,
    );
    expect(result).toEqual({
      ok: false,
      code: 'PRICE_CHANGED',
      issues: [
        { index: 0, productId: 'flat', reason: 'PRICE_CHANGED', currentUnitMinor: 21500 },
        { index: 1, productId: 'flat', reason: 'PRICE_CHANGED', currentUnitMinor: 19000 },
      ],
    });
  });

  it('prefers unavailability over a stale price for the same product', () => {
    expect(reviewBasket([line('sold-out', 1)], catalog)).toEqual({
      ok: false,
      code: 'ITEM_UNAVAILABLE',
      issues: [{ index: 0, productId: 'sold-out', reason: 'ITEM_UNAVAILABLE' }],
    });
  });

  it('treats a product whose required group has no choice on sale as unavailable', () => {
    expect(reviewBasket([line('no-milk', 19000, whole)], catalog)).toMatchObject({
      code: 'ITEM_UNAVAILABLE',
      issues: [{ index: 0, productId: 'no-milk', reason: 'ITEM_UNAVAILABLE' }],
    });
  });

  it('lists selection problems of every line before stale prices', () => {
    const result = reviewBasket(
      [line('mocha', 1), line('flat', 19000), line('latte', 18000, oat)],
      catalog,
    );
    expect(result).toEqual({
      ok: false,
      code: 'INVALID_SELECTION',
      issues: [
        { index: 1, productId: 'flat', groupId: 'sut', reason: 'MIN_NOT_MET' },
        { index: 2, productId: 'latte', groupId: 'sut', reason: 'UNKNOWN_GROUP' },
      ],
    });
  });

  it('puts an unavailable product before selection problems', () => {
    expect(reviewBasket([line('flat', 19000), line('sold-out', 5000)], catalog)).toMatchObject({
      code: 'ITEM_UNAVAILABLE',
      issues: [{ index: 1, productId: 'sold-out', reason: 'ITEM_UNAVAILABLE' }],
    });
  });

  it('passes choiceIds through when present and omits it for MIN_NOT_MET', () => {
    const partialMilk: MenuOptionGroup = {
      ...milk,
      choices: [
        ...milk.choices,
        {
          id: 'badem',
          name: { tr: 'Badem' },
          priceDeltaMinor: 2500,
          available: false,
          productId: null,
          station: null,
        },
      ],
    };
    const menu = new Map<string, CatalogEntry>([['flat', entry(19000, true, [partialMilk])]]);
    const almond = [{ groupId: 'sut', choiceIds: ['badem'] }] as never[];
    const unknown = [{ groupId: 'sut', choiceIds: ['keci'] }] as never[];
    const result = reviewBasket(
      [line('flat', 21500, almond), line('flat', 19000, unknown), line('flat', 19000)],
      menu,
    );
    expect(result).toEqual({
      ok: false,
      code: 'INVALID_SELECTION',
      issues: [
        {
          index: 0,
          productId: 'flat',
          groupId: 'sut',
          reason: 'CHOICE_UNAVAILABLE',
          choiceIds: ['badem'],
        },
        {
          index: 1,
          productId: 'flat',
          groupId: 'sut',
          reason: 'UNKNOWN_CHOICE',
          choiceIds: ['keci'],
        },
        { index: 2, productId: 'flat', groupId: 'sut', reason: 'MIN_NOT_MET' },
      ],
    });
    if (!result.ok) expect(result.issues[2]).not.toHaveProperty('choiceIds');
  });
});
