import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  attemptFor,
  emptyCart,
  makeItem,
  readCart,
  saveCart,
  sendOrder,
  startGuest,
  totals,
} from './cart';
import type { Cart } from './cart';

const latte = {
  id: 'iced-latte',
  name: 'Buzlu Latte',
  nameEn: 'Iced Latte',
  categoryId: 'iced',
  available: true,
  priceMinor: 18000,
};
const cart: Cart = {
  token: 'test-token',
  items: [makeItem(latte, 2, ' Az buz '), makeItem(latte, 1, 'Buzsuz')],
  note: 'Birlikte gelsin',
};

function installSession() {
  const memory = new Map<string, string>();
  vi.stubGlobal('sessionStorage', {
    getItem: (key: string) => memory.get(key) ?? null,
    setItem: (key: string, value: string) => memory.set(key, value),
  });
  return memory;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('shopping bag', () => {
  it('preserves line notes separately and sums integer prices including quantities', () => {
    expect(cart.items.map((i) => i.note)).toEqual(['Az buz', 'Buzsuz']);
    expect(totals(cart.items)).toEqual({ count: 3, totalMinor: 54000 });
    expect(totals(emptyCart().items)).toEqual({ count: 0, totalMinor: 0 });
  });

  it('persists only in the same tab and point', () => {
    installSession();
    expect(saveCart('salon-12', cart)).toBe(true);
    expect(readCart('salon-12')).toEqual(cart);
    expect(readCart('oda-204')).toEqual(emptyCart());
    installSession();
    expect(readCart('salon-12')).toEqual(emptyCart());
  });

  it('handles unavailable or malformed tab storage', () => {
    const memory = installSession();
    saveCart('salon-12', cart);
    const key = [...memory.keys()][0]!;
    for (const text of [
      '{',
      'null',
      '{"items":[null],"note":""}',
      '{"items":[],"note":"","pending":{}}',
    ]) {
      memory.set(key, text);
      expect(readCart('salon-12')).toEqual(emptyCart());
    }
    vi.stubGlobal('sessionStorage', undefined);
    expect(saveCart('salon-12', cart)).toBe(false);
  });

  it('retains key, original policy and payload after a lost response and reload', async () => {
    installSession();
    const pending = attemptFor(cart, 'PAY_LATER', 3);
    expect(pending.key).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    expect(attemptFor(cart, 'PAY_LATER', 3).key).not.toBe(pending.key);
    saveCart('salon-12', { ...cart, pending });
    const response = {
      id: 'demo-order',
      totalMinor: 54000,
      policy: { method: 'PAY_LATER' },
      items: cart.items,
    };
    const mock = vi
      .fn()
      .mockRejectedValueOnce(new TypeError('offline'))
      .mockResolvedValueOnce(Response.json(response));
    vi.stubGlobal('fetch', mock);
    await expect(sendOrder('salon-12', cart.token!, pending)).rejects.toThrow('offline');
    const saved = readCart('salon-12');
    const retry = attemptFor(saved, 'ONLINE', 4);
    expect(retry).toEqual(pending);
    expect(await sendOrder('salon-12', saved.token!, retry)).toEqual(response);
    for (const [url, init] of mock.mock.calls) {
      expect(url).toBe('/api/v1/points/salon-12/orders');
      expect(init.headers['Idempotency-Key']).toBe(pending.key);
      expect(init.headers.Authorization).toBe('Bearer test-token');
      expect(JSON.parse(init.body)).toEqual({
        payment: 'PAY_LATER',
        policyVersion: 3,
        note: cart.note,
        items: cart.items,
      });
    }
  });

  it('rejects bad receipts and exposes explicit price conflicts', async () => {
    const pending = attemptFor(cart, 'ONLINE', 1);
    const mock = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ token: 'demo' }))
      .mockResolvedValueOnce(Response.json({ message: 'PRICE_CHANGED' }, { status: 409 }))
      .mockResolvedValueOnce(Response.json({}));
    vi.stubGlobal('fetch', mock);
    expect(await startGuest('oda-204')).toBe('demo');
    expect(mock.mock.calls[0]![0]).toBe('/api/v1/points/oda-204/sessions');
    await expect(sendOrder('oda-204', 'demo', pending)).rejects.toMatchObject({
      status: 409,
      message: 'PRICE_CHANGED',
    });
    await expect(sendOrder('oda-204', 'demo', pending)).rejects.toThrow('NO_RECEIPT');
  });
});
