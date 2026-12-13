import { describe, it, expect } from 'vitest';
import {
  NOTE_RAW_MAX_LENGTH,
  OPTION_LIMITS,
  ORDER_BODY_LIMIT_BYTES,
  ORDER_LIMITS,
  largestOrderBody,
  utf8Length,
  worstCaseJson,
} from '@qr/domain';
import { basket, requestKey } from '../../src/requests.js';
const item = { productId: 'iced-latte', expectedUnitMinor: 18000, quantity: 1 };
const cart = {
  payment: 'ONLINE',
  policyVersion: '0123456789abcdef0123456789abcdef',
  currency: 'TRY',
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
  it.each([undefined, '', 'try', 'XXX', 'JPY', 1])('rejects the currency %j', (currency) => {
    const { currency: _confirmed, ...unconfirmed } = cart;
    expect(
      basket.safeParse(currency === undefined ? unconfirmed : { ...cart, currency }).success,
    ).toBe(false);
  });
  it('accepts the largest body the size limit is derived from', () =>
    expect(basket.safeParse(largestOrderBody()).success).toBe(true));
  it('bounds a note as sent, before normalisation can shrink it', () => {
    // Valid once trimmed, but only up to the raw length the body size limit was derived from.
    const padded = (spaces: number) => 'Az buz' + ' '.repeat(spaces);
    const fits = padded(NOTE_RAW_MAX_LENGTH - 6);
    expect(basket.parse({ ...cart, note: fits }).note).toBe('Az buz');
    expect(basket.parse({ ...cart, items: [{ ...item, note: fits }] }).items[0]?.note).toBe(
      'Az buz',
    );
    const over = padded(NOTE_RAW_MAX_LENGTH - 5);
    expect(basket.safeParse({ ...cart, note: over }).success).toBe(false);
    expect(basket.safeParse({ ...cart, items: [{ ...item, note: over }] }).success).toBe(false);
    // So no valid body outgrows the limit, written however expensively.
    const body = largestOrderBody();
    expect(utf8Length(worstCaseJson(basket.parse(body)))).toBeLessThan(
      utf8Length(worstCaseJson(body)),
    );
    expect(utf8Length(worstCaseJson(body))).toBeLessThanOrEqual(ORDER_BODY_LIMIT_BYTES);
  });
  it('normalises request keys to lower case and rejects anything but a UUID', () => {
    const key = 'E5CC8981-CE85-4568-AD31-DF7C1CFB69CB';
    expect(requestKey.parse(key)).toBe(key.toLowerCase());
    expect(requestKey.parse(key.toLowerCase())).toBe(key.toLowerCase());
    for (const bad of ['', 'abc', key + '0', '{' + key + '}', undefined])
      expect(requestKey.safeParse(bad).success).toBe(false);
  });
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

  it('accepts selections, defaults them to none and checks only their shape and size', () => {
    expect(basket.parse(cart).items[0]?.selections).toEqual([]);
    const ok = { groupId: 'sut-secimi', choiceIds: ['yulaf'] };
    expect(basket.safeParse({ ...cart, items: [{ ...item, selections: [ok] }] }).success).toBe(
      true,
    );
    // Unknown and duplicate ids are the order's business (422), not the schema's.
    const dup = { groupId: 'x', choiceIds: ['a', 'a'] };
    expect(
      basket.safeParse({ ...cart, items: [{ ...item, selections: [dup, dup] }] }).success,
    ).toBe(true);
    for (const selections of [
      [{ groupId: 'Sut', choiceIds: ['yulaf'] }],
      [{ groupId: 'sut', choiceIds: ['-yulaf'] }],
      [{ groupId: 'sut' }],
      [{ groupId: 'sut', choiceIds: 'yulaf' }],
      [{ ...ok, price: 0 }],
      ok,
    ])
      expect(basket.safeParse({ ...cart, items: [{ ...item, selections }] }).success).toBe(false);
  });

  it('takes the selection limits from @qr/domain', () => {
    const { maxGroupsPerProduct, maxSelectionsPerLine } = OPTION_LIMITS;
    const ids = (n: number) => Array.from({ length: n }, (_, i) => 'c' + i);
    const groups = (n: number, per: number) =>
      Array.from({ length: n }, (_, i) => ({ groupId: 'g' + i, choiceIds: ids(per) }));
    const parse = (selections: unknown) =>
      basket.safeParse({ ...cart, items: [{ ...item, selections }] }).success;
    expect(parse(groups(1, maxSelectionsPerLine))).toBe(true);
    expect(parse(groups(1, maxSelectionsPerLine + 1))).toBe(false);
    expect(parse(groups(maxGroupsPerProduct, 2))).toBe(true);
    expect(parse(groups(maxGroupsPerProduct + 1, 0))).toBe(false);
    expect(parse(groups(maxGroupsPerProduct, 3))).toBe(false);
  });
});
