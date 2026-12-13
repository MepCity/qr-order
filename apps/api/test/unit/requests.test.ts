import { describe, it, expect } from 'vitest';
import { ORDER_LIMITS } from '@qr/domain';
import { basket } from '../../src/requests.js';
const item = { productId: 'iced-latte', expectedUnitMinor: 18000, quantity: 1 };
const cart = {
  payment: 'ONLINE',
  policyVersion: '0123456789abcdef0123456789abcdef',
  items: [item],
};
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
  it.each([1, '', 'A'.repeat(32), 'a'.repeat(31), 'a'.repeat(33)])(
    'rejects the settings version %j',
    (policyVersion) => expect(basket.safeParse({ ...cart, policyVersion }).success).toBe(false),
  );
  it('does not accept tenant data from callers', () =>
    expect(basket.safeParse({ ...cart, tenantId: 'abc' }).success).toBe(false));
  it('keeps Turkish letters and trims comments', () =>
    expect(basket.parse({ ...cart, note: ' Çayı sıcak getir ' }).note).toBe('Çayı sıcak getir'));

  it('normalises round notes exactly like line notes', () => {
    const raw = ' Birlikte\r\ngelsin Şekersiz ';
    const parsed = basket.parse({ ...cart, note: raw, items: [{ ...item, note: raw }] });
    expect(parsed.note).toBe('Birlikte\ngelsin Şekersiz');
    expect(parsed.items[0]?.note).toBe(parsed.note);
    expect(basket.safeParse({ ...cart, note: 'a\0' }).success).toBe(false);
    expect(basket.safeParse({ ...cart, note: 'a'.repeat(301) }).success).toBe(false);
  });

  it('takes quantity and line limits from @qr/domain', () => {
    const { maxQuantity, maxLines } = ORDER_LIMITS;
    const lines = (n: number) => Array.from({ length: n }, () => item);
    expect(basket.safeParse({ ...cart, items: [{ ...item, quantity: maxQuantity }] }).success).toBe(
      true,
    );
    expect(
      basket.safeParse({ ...cart, items: [{ ...item, quantity: maxQuantity + 1 }] }).success,
    ).toBe(false);
    expect(basket.safeParse({ ...cart, items: lines(maxLines) }).success).toBe(true);
    expect(basket.safeParse({ ...cart, items: lines(maxLines + 1) }).success).toBe(false);
  });

  it('rejects a zero expected price, matching the domain and database rule', () =>
    expect(basket.safeParse({ ...cart, items: [{ ...item, expectedUnitMinor: 0 }] }).success).toBe(
      false,
    ));
});
