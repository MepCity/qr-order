import { describe, expect, it } from 'vitest';
import { catalog } from '../src/index.js';

describe('Luwi House Ataşehir catalog', () => {
  it('keeps every item in a populated category', () => {
    expect(catalog.categories).toHaveLength(20);
    expect(catalog.items).toHaveLength(147);
    expect(new Set(catalog.items.map((item) => item.categoryId))).toEqual(
      new Set(catalog.categories.map((category) => category.id)),
    );
  });

  it('uses unique stable slugs and bilingual names', () => {
    for (const records of [catalog.categories, catalog.items]) {
      expect(new Set(records.map((record) => record.id)).size).toBe(records.length);
      for (const record of records) {
        expect(record.id).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
        expect(record.name.trim()).not.toBe('');
        expect(record.nameEn.trim()).not.toBe('');
        expect(record.nameEn).not.toContain('&amp;');
      }
    }
  });

  it('retains the reference prices in integer kuruş', () => {
    const prices = catalog.items.map((item) => item.priceMinor);
    expect(prices.every((price) => Number.isSafeInteger(price) && price > 0)).toBe(true);
    expect(prices.reduce((total, price) => total + price, 0)).toBe(4_775_200);
    expect(catalog.items.find((item) => item.id === 'iced-latte')).toMatchObject({
      categoryId: 'soguk-kahveler',
      name: 'Iced Latte',
      priceMinor: 18_000,
    });
  });
});
