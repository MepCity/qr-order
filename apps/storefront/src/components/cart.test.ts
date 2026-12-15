import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  addLine,
  attemptFor,
  addProduct,
  chosenMethod,
  decrementProduct,
  undoAddition,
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
  categoryId: 'iced',
  available: true,
  priceMinor: 18000,
  optionGroups: [],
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

  it('stores lines and attempts by id only, so a language switch never leaves a stale name', () => {
    const memory = installSession();
    saveCart('salon-12', cart);
    const raw = [...memory.values()].join('');
    expect(raw).not.toContain(latte.name);
    const fields = ['expectedUnitMinor', 'note', 'productId', 'quantity', 'selections'];
    for (const line of JSON.parse(raw).items) expect(Object.keys(line).sort()).toEqual(fields);
    const attempt = attemptFor(cart, 'PAY_LATER', 'a'.repeat(32), 'TRY');
    expect(JSON.stringify(attempt)).not.toContain(latte.name);
    for (const line of attempt.body.items) expect(Object.keys(line).sort()).toEqual(fields);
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
    const pending = attemptFor(cart, 'PAY_LATER', '3'.repeat(32), 'TRY');
    expect(pending.key).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    expect(attemptFor(cart, 'PAY_LATER', '3'.repeat(32), 'TRY').key).not.toBe(pending.key);
    saveCart('salon-12', { ...cart, pending });
    const response = {
      id: 'demo-order',
      totalMinor: 54000,
      method: 'PAY_LATER',
      currency: 'TRY',
      createdAt: '2026-12-13T12:00:00.000Z',
      items: cart.items,
    };
    const mock = vi
      .fn()
      .mockRejectedValueOnce(new TypeError('offline'))
      .mockResolvedValueOnce(Response.json(response));
    vi.stubGlobal('fetch', mock);
    await expect(sendOrder('salon-12', cart.token!, pending)).rejects.toThrow('offline');
    const saved = readCart('salon-12');
    const retry = attemptFor(saved, 'ONLINE', '4'.repeat(32), 'TRY');
    expect(retry).toEqual(pending);
    expect(await sendOrder('salon-12', saved.token!, retry)).toEqual(response);
    for (const [url, init] of mock.mock.calls) {
      expect(url).toBe('/api/v1/q/salon-12/orders');
      expect(init.headers['Idempotency-Key']).toBe(pending.key);
      expect(init.headers.Authorization).toBe('Bearer test-token');
      expect(JSON.parse(init.body)).toEqual({
        payment: 'PAY_LATER',
        policyVersion: '3'.repeat(32),
        currency: 'TRY',
        note: cart.note,
        items: cart.items,
      });
    }
  });

  it('rejects bad receipts and exposes explicit price conflicts', async () => {
    const pending = attemptFor(cart, 'ONLINE', '1'.repeat(32), 'TRY');
    const mock = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ token: 'demo' }))
      .mockResolvedValueOnce(Response.json({ message: 'PRICE_CHANGED' }, { status: 409 }))
      .mockResolvedValueOnce(Response.json({}));
    vi.stubGlobal('fetch', mock);
    expect(await startGuest('oda-204')).toBe('demo');
    expect(mock.mock.calls[0]![0]).toBe('/api/v1/q/oda-204/sessions');
    await expect(sendOrder('oda-204', 'demo', pending)).rejects.toMatchObject({
      status: 409,
      message: 'PRICE_CHANGED',
    });
    await expect(sendOrder('oda-204', 'demo', pending)).rejects.toThrow('NO_RECEIPT');
  });
});

describe('quick add and undo', () => {
  it('adds exactly one unmodified line and restores the prior bag without merging notes', () => {
    const { cart: next, added } = addLine(cart, latte);
    expect(next.items).toEqual([...cart.items, makeItem(latte, 1, '')]);
    expect(totals(next.items)).toEqual({ count: 4, totalMinor: 72000 });
    expect(undoAddition(next, added!)).toEqual(cart);
  });
  it('grows an equal line and undoes only the quantity it added', () => {
    const { cart: next, added } = addLine(cart, latte, 2, 'Buzsuz');
    expect(next.items).toHaveLength(2);
    expect(next.items[1]).toMatchObject({ note: 'Buzsuz', quantity: 3 });
    expect(added).toMatchObject({ quantity: 2, line: next.items[1] });
    expect(undoAddition(next, added!)).toEqual(cart);
    // A line never grows past 20: the rest starts a new line.
    expect(addProduct(cart, latte, 19, 'Buzsuz').items.map((i) => i.quantity)).toEqual([2, 20]);
    expect(addProduct(cart, latte, 20, 'Buzsuz').items.map((i) => i.quantity)).toEqual([2, 1, 20]);
  });
  it('never undoes a newer item or modifies a pending order', () => {
    const { cart: first, added: previous } = addLine(cart, latte, 3, 'Farklı not');
    const second = addProduct(first, latte);
    expect(undoAddition(second, previous!)).toBe(second);
    const frozen = { ...first, pending: attemptFor(first, 'PAY_LATER', '2'.repeat(32), 'TRY') };
    expect(undoAddition(frozen, previous!)).toBe(frozen);
    expect(addProduct(frozen, latte)).toBe(frozen);
  });
  it('respects the stock and line-count restrictions', () => {
    expect(addProduct(cart, { ...latte, available: false })).toBe(cart);
    const full = {
      ...cart,
      items: Array.from({ length: 40 }, (_, i) => makeItem(latte, 1, 'not ' + i)),
    };
    expect(addProduct(full, latte)).toBe(full);
    // Growing an equal line adds no line, so it still fits.
    expect(addProduct(full, latte, 1, 'not 3').items[3]?.quantity).toBe(2);
  });
  it('keeps the previous receipt available while a new order is drafted or undone', () => {
    installSession();
    const previous: Cart = {
      ...emptyCart(),
      token: 'test',
      receipt: {
        id: 'ref',
        state: 'AWAITING_STAFF',
        method: 'PAY_LATER',
        currency: 'TRY',
        note: 'old order',
        items: [],
        totalMinor: 18000,
        createdAt: '2026-12-13T12:00:00.000Z',
      },
    };
    const { cart: draft, added } = addLine(previous, latte);
    expect(undoAddition(draft, added!)).toEqual(previous);
    saveCart('salon-12', draft);
    const restored = readCart('salon-12');
    expect(restored.receipt).toEqual(previous.receipt);
    expect(restored.items).toEqual([makeItem(latte, 1, '')]);
  });
});

describe('decrementProduct', () => {
  const latteWithMilk = {
    ...latte,
    optionGroups: [
      {
        id: 'sut-secimi',
        name: 'Süt seçimi',
        min: 0,
        max: 1,
        choices: [{ id: 'yulaf', name: 'Yulaf sütü', priceDeltaMinor: 5000, available: true }],
      },
    ],
  };

  it('decrements a plain line 2 -> 1 -> removed and clears order note only when empty', () => {
    const products = new Map([[latte.id, latte]]);
    const once = addProduct(emptyCart(), latte);
    const twice: Cart = { ...addProduct(once, latte), note: 'Acele etmeyin' };
    expect(twice.items).toHaveLength(1);
    expect(twice.items[0]?.quantity).toBe(2);

    const afterMinus = decrementProduct(twice, latte.id, products);
    expect(afterMinus.kind).toBe('updated');
    expect(afterMinus.cart.items).toHaveLength(1);
    expect(afterMinus.cart.items[0]?.quantity).toBe(1);
    expect(afterMinus.cart.note).toBe('Acele etmeyin');

    const emptied = decrementProduct(afterMinus.cart, latte.id, products);
    expect(emptied.kind).toBe('updated');
    expect(emptied.cart.items).toEqual([]);
    expect(emptied.cart.note).toBe('');
  });

  it('reduces the plain line even when it is first and a customised line is last', () => {
    const products = new Map([[latteWithMilk.id, latteWithMilk]]);
    const plain = makeItem(latteWithMilk, 2, '');
    const customised = makeItem(latteWithMilk, 1, '', [
      { groupId: 'sut-secimi', choiceIds: ['yulaf'] },
    ]);
    const mixed: Cart = { items: [plain, customised], note: 'Birlikte' };

    const first = decrementProduct(mixed, latteWithMilk.id, products);
    expect(first.kind).toBe('updated');
    expect(first.cart.items).toEqual([{ ...plain, quantity: 1 }, customised]);
    expect(first.cart.note).toBe('Birlikte');

    const second = decrementProduct(first.cart, latteWithMilk.id, products);
    expect(second.kind).toBe('updated');
    expect(second.cart.items).toEqual([customised]);
    // Order note stays because the customised line is still in the cart.
    expect(second.cart.note).toBe('Birlikte');
  });

  it('opens the bag without changing the cart when only customised lines exist', () => {
    const products = new Map([[latteWithMilk.id, latteWithMilk]]);
    const notedOnly: Cart = {
      items: [makeItem(latteWithMilk, 2, 'Az buz')],
      note: 'Birlikte',
    };
    const notedResult = decrementProduct(notedOnly, latteWithMilk.id, products);
    expect(notedResult).toEqual({ kind: 'openBag', cart: notedOnly });
    expect(notedResult.cart).toBe(notedOnly);

    const optionsOnly: Cart = {
      items: [makeItem(latteWithMilk, 1, '', [{ groupId: 'sut-secimi', choiceIds: ['yulaf'] }])],
      note: 'Birlikte',
    };
    const optionsResult = decrementProduct(optionsOnly, latteWithMilk.id, products);
    expect(optionsResult).toEqual({ kind: 'openBag', cart: optionsOnly });
    expect(optionsResult.cart).toBe(optionsOnly);
  });

  it('leaves the cart unchanged (noop) for unavailable, unknown, absent, or pending orders', () => {
    const unavailable = { ...latte, available: false };
    const base = addProduct(emptyCart(), latte);

    expect(decrementProduct(base, latte.id, new Map([[latte.id, unavailable]]))).toEqual({
      kind: 'noop',
      cart: base,
    });
    expect(decrementProduct(base, 'unknown-item', new Map([[latte.id, latte]]))).toEqual({
      kind: 'noop',
      cart: base,
    });
    expect(decrementProduct(base, 'unknown-item')).toEqual({ kind: 'noop', cart: base });

    const frozen: Cart = {
      ...base,
      pending: attemptFor(base, 'PAY_LATER', '2'.repeat(32), 'TRY'),
    };
    expect(decrementProduct(frozen, latte.id, new Map([[latte.id, latte]]))).toEqual({
      kind: 'noop',
      cart: frozen,
    });
  });
});

describe('payment selection', () => {
  it('requires explicit intent when more than one method is available', () => {
    expect(chosenMethod(cart, [])).toBeUndefined();
    expect(chosenMethod(cart, ['PAY_LATER'])).toBe('PAY_LATER');
    expect(chosenMethod(cart, ['ONLINE', 'ROOM_CHARGE'])).toBeUndefined();
    expect(chosenMethod({ ...cart, method: 'ROOM_CHARGE' }, ['ONLINE', 'ROOM_CHARGE'])).toBe(
      'ROOM_CHARGE',
    );
    expect(
      chosenMethod({ ...cart, method: 'PAY_LATER' }, ['ONLINE', 'ROOM_CHARGE']),
    ).toBeUndefined();
  });
  it('replays the previous payment even if a refreshed menu differs', () => {
    const pending = attemptFor(cart, 'ROOM_CHARGE', '2'.repeat(32), 'TRY');
    expect(chosenMethod({ ...cart, pending }, ['ONLINE'])).toBe('ROOM_CHARGE');
  });
});
