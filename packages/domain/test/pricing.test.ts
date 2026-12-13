import { describe, expect, it } from 'vitest';
import { MIN_UNIT_PRICE_MINOR, priceLine, sumCents } from '../src/index.js';

describe('sumCents', () => {
  it('preserves exact minor units, including zero and the safe upper bound', () => {
    expect(sumCents([])).toBe(0);
    expect(sumCents([0, 10, 20, 15])).toBe(45);
    expect(sumCents([Number.MAX_SAFE_INTEGER - 1, 1])).toBe(Number.MAX_SAFE_INTEGER);
  });

  it.each([-1, 0.1, NaN, Infinity, 2 ** 53])('rejects invalid amount %s', (amount) => {
    expect(() => sumCents([100, amount])).toThrow(RangeError);
  });

  it('rejects addition overflow even if both amounts are safe', () => {
    expect(() => sumCents([Number.MAX_SAFE_INTEGER, 1])).toThrow(RangeError);
  });
});

describe('priceLine', () => {
  it('charges each extra per unit and preserves preparation instructions', () => {
    const result = priceLine({
      unitPriceCents: 19_200,
      quantity: 2,
      extraCents: [100, 250],
      note: '  Tuzsuz.\r\nSoğan olmasın.  ',
    });
    expect(result).toEqual({
      unitPriceCents: 19_550,
      quantity: 2,
      totalCents: 39_100,
      note: 'Tuzsuz.\nSoğan olmasın.',
    });
    expect(Object.isFrozen(result)).toBe(true);
  });

  it('defaults to an empty note and accepts free extras on a priced item', () => {
    expect(priceLine({ unitPriceCents: 1, quantity: 20, extraCents: [0] })).toMatchObject({
      note: '',
      totalCents: 20,
    });
  });

  // Matches products.price_minor > 0 and lines.unit_minor > 0 in the database.
  it('rejects a free sold item', () => {
    expect(MIN_UNIT_PRICE_MINOR).toBe(1);
    expect(() => priceLine({ unitPriceCents: 0, quantity: 1 })).toThrow(RangeError);
    expect(() => priceLine({ unitPriceCents: 0, quantity: 1, extraCents: [100] })).toThrow(
      RangeError,
    );
  });

  it('keeps distinct notes for the same base item', () => {
    const base = { unitPriceCents: 12_000, quantity: 1 };
    const lines = ['Az şekerli', 'Şekersiz'].map((note) => priceLine({ ...base, note }));
    expect(lines.map((line) => line.note)).toEqual(['Az şekerli', 'Şekersiz']);
    expect(sumCents(lines.map((line) => line.totalCents))).toBe(24_000);
  });

  it.each([0, -1, 1.5, 21, Infinity, NaN])('rejects quantity %s', (quantity) => {
    expect(() => priceLine({ unitPriceCents: 1, quantity })).toThrow(RangeError);
  });

  it('rejects invalid base or extra, and unit or line overflow', () => {
    const max = Number.MAX_SAFE_INTEGER;
    const item = { unitPriceCents: max, quantity: 1 };
    expect(() => priceLine({ ...item, unitPriceCents: -1 })).toThrow();
    expect(() => priceLine({ ...item, extraCents: [-1] })).toThrow();
    expect(() => priceLine({ ...item, extraCents: [1] })).toThrow();
    expect(() => priceLine({ ...item, quantity: 2 })).toThrow();
  });

  it('accepts 300 Unicode code points and never silently truncates a longer note', () => {
    const item = { unitPriceCents: 20, quantity: 1 };
    const note = 'ş'.repeat(299) + '🍰';
    expect(priceLine({ ...item, note }).note).toBe(note);
    expect(() => priceLine({ ...item, note: note + 'a' })).toThrow(RangeError);
    expect(() => priceLine({ ...item, note: 12 as unknown as string })).toThrow(TypeError);
  });
});
