import { describe, expect, it } from 'vitest';
import { en } from './en';
import { enPay } from './en-pay';
import { tr } from './tr';
import { trPay } from './tr-pay';

describe('catalog parts', () => {
  it('the payment part has the same keys in both languages and is merged into each catalog', () => {
    const keys = Object.keys(trPay).sort();
    expect(keys.length).toBeGreaterThan(0);
    expect(Object.keys(enPay).sort()).toEqual(keys);
    for (const key of keys) {
      expect(tr[key as keyof typeof tr], key).toEqual(trPay[key as keyof typeof trPay]);
      expect(en[key as keyof typeof en], key).toEqual(enPay[key as keyof typeof enPay]);
    }
  });
});
