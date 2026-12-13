import { describe, it, expect } from 'vitest';
import { basket } from '../src/requests.js';
const item = { productId: 'iced-latte', expectedUnitMinor: 18000, quantity: 1 };
const cart = { payment: 'ONLINE', policyVersion: 1, items: [item] };
describe('Input boundary', () => {
  it.each([
    [],
    [{ ...item, quantity: 0 }],
    [{ ...item, quantity: 1.2 }],
    [{ ...item, price: 1 }],
    [{ ...item, note: 'a'.repeat(301) }],
    [{ ...item, note: 'abc\0' }],
  ])('rejects malformed input %#', (...items) => {
    expect(basket.safeParse({ ...cart, items }).success).toBe(false);
  });
  it('does not accept tenant data from callers', () =>
    expect(basket.safeParse({ ...cart, tenantId: 'abc' }).success).toBe(false));
  it('keeps Turkish letters and trims comments', () =>
    expect(basket.parse({ ...cart, note: ' Çayı sıcak getir ' }).note).toBe('Çayı sıcak getir'));
});
