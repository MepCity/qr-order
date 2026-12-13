import { describe, expect, it } from 'vitest';
import { issueCode, reviewBasket, type CatalogEntry } from '../../src/basket-review.js';

const catalog = new Map<string, CatalogEntry>([
  ['latte', { price_minor: 18000, available: true }],
  ['mocha', { price_minor: 20000, available: true }],
  ['sold-out', { price_minor: 5000, available: false }],
]);

describe('reviewBasket', () => {
  it('accepts a basket that matches the catalogue, including a repeated product', () => {
    const lines = [
      { productId: 'latte', expectedUnitMinor: 18000 },
      { productId: 'latte', expectedUnitMinor: 18000 },
    ];
    expect(reviewBasket(lines, catalog)).toEqual([]);
  });

  it('reports every offending product once, in basket order', () => {
    const issues = reviewBasket(
      [
        { productId: 'latte', expectedUnitMinor: 18000 },
        { productId: 'mocha', expectedUnitMinor: 1 },
        { productId: 'missing', expectedUnitMinor: 1 },
        { productId: 'mocha', expectedUnitMinor: 2 },
        { productId: 'sold-out', expectedUnitMinor: 5000 },
      ],
      catalog,
    );
    expect(issues).toEqual([
      { productId: 'mocha', reason: 'PRICE_CHANGED', currentUnitMinor: 20000 },
      { productId: 'missing', reason: 'ITEM_UNAVAILABLE' },
      { productId: 'sold-out', reason: 'ITEM_UNAVAILABLE' },
    ]);
    expect(issueCode(issues)).toBe('ITEM_UNAVAILABLE');
  });

  it('flags a repeated product when only a later line is stale', () => {
    const issues = reviewBasket(
      [
        { productId: 'latte', expectedUnitMinor: 18000 },
        { productId: 'latte', expectedUnitMinor: 17000 },
      ],
      catalog,
    );
    expect(issues).toEqual([
      { productId: 'latte', reason: 'PRICE_CHANGED', currentUnitMinor: 18000 },
    ]);
    expect(issueCode(issues)).toBe('PRICE_CHANGED');
  });

  it('prefers unavailability over a stale price for the same product', () => {
    expect(reviewBasket([{ productId: 'sold-out', expectedUnitMinor: 1 }], catalog)).toEqual([
      { productId: 'sold-out', reason: 'ITEM_UNAVAILABLE' },
    ]);
  });
});
