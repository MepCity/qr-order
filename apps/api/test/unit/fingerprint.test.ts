import { describe, expect, it } from 'vitest';
import { fingerprint } from '../../src/fingerprint.js';
import { basket, type Basket } from '../../src/requests.js';

const parsed = (raw: unknown) => basket.parse(raw);
const body = {
  payment: 'PAY_LATER',
  policyVersion: 'a'.repeat(32),
  note: 'Birlikte gelsin',
  items: [{ productId: 'iced-latte', expectedUnitMinor: 18000, quantity: 2, note: 'Az buzlu' }],
};

describe('fingerprint', () => {
  it('is versioned and deterministic', () => {
    const a = fingerprint(parsed(body));
    expect(a).toMatch(/^v2:[a-f0-9]{64}$/);
    expect(fingerprint(parsed(structuredClone(body)))).toBe(a);
  });

  it('ignores key order', () => {
    const reordered = {
      items: [{ note: 'Az buzlu', quantity: 2, expectedUnitMinor: 18000, productId: 'iced-latte' }],
      note: 'Birlikte gelsin',
      policyVersion: 'a'.repeat(32),
      payment: 'PAY_LATER',
    };
    expect(fingerprint(parsed(reordered))).toBe(fingerprint(parsed(body)));
  });

  it('treats notes that normalise to the same text as equal', () => {
    const noisy = {
      ...body,
      note: '  Birlikte gelsin\r\n',
      items: [{ ...body.items[0], note: 'Az buzlu ' }],
    };
    expect(fingerprint(parsed(noisy))).toBe(fingerprint(parsed(body)));
    const direct: Basket = { ...parsed(body), note: ' Birlikte gelsin ' };
    expect(fingerprint(direct)).toBe(fingerprint(parsed(body)));
  });

  it('treats an omitted note like an empty one', () => {
    const { note: _omitted, ...withoutNote } = body;
    expect(fingerprint(parsed(withoutNote))).toBe(fingerprint(parsed({ ...body, note: '' })));
  });

  it('does not depend on fields outside the canonical list', () => {
    const extended = { ...parsed(body), futureField: 'default' } as Basket;
    expect(fingerprint(extended)).toBe(fingerprint(parsed(body)));
  });

  it.each([
    ['payment', { payment: 'ONLINE' }],
    ['policy version', { policyVersion: 'b'.repeat(32) }],
    ['round note', { note: 'Ayrı gelsin' }],
    ['quantity', { items: [{ ...body.items[0], quantity: 3 }] }],
    ['price', { items: [{ ...body.items[0], expectedUnitMinor: 19000 }] }],
    ['product', { items: [{ ...body.items[0], productId: 'latte' }] }],
    ['line note', { items: [{ ...body.items[0], note: 'Buzsuz' }] }],
    ['line count', { items: [body.items[0], body.items[0]] }],
  ])('changes when the %s changes', (_name, change) => {
    expect(fingerprint(parsed({ ...body, ...change }))).not.toBe(fingerprint(parsed(body)));
  });

  it('keeps line order significant', () => {
    const a = { productId: 'a-1', expectedUnitMinor: 100, quantity: 1 };
    const b = { productId: 'b-1', expectedUnitMinor: 100, quantity: 1 };
    expect(fingerprint(parsed({ ...body, items: [a, b] }))).not.toBe(
      fingerprint(parsed({ ...body, items: [b, a] })),
    );
  });
});
