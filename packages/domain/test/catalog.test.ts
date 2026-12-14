import { describe, expect, it } from 'vitest';
import { CURRENCIES, CURRENCY_MINOR_DIGITS, currencyMinorDigits } from '../src/index.js';

describe('currency minor digits', () => {
  it('defines integer digits for every supported currency and nothing else', () => {
    expect(Object.keys(CURRENCY_MINOR_DIGITS).sort()).toEqual([...CURRENCIES].sort());
    for (const currency of CURRENCIES) {
      const digits = currencyMinorDigits(currency);
      expect(Number.isInteger(digits), currency).toBe(true);
      expect(digits, currency).toBeGreaterThanOrEqual(0);
      expect(digits, currency).toBeLessThanOrEqual(3);
    }
  });

  it('matches the ISO 4217 exponent reported by Intl for each currency', () => {
    for (const currency of CURRENCIES) {
      const iso = new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions()
        .maximumFractionDigits;
      expect(currencyMinorDigits(currency), currency).toBe(iso);
    }
  });

  it('keeps today’s currencies at two digits, which pricing relies on', () => {
    expect(CURRENCIES.map(currencyMinorDigits)).toEqual([2, 2, 2, 2]);
    expect(Object.isFrozen(CURRENCY_MINOR_DIGITS)).toBe(true);
  });
});
