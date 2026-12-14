import { randomUUID } from 'node:crypto';
import { closeVisit, withTenant } from '@qr/database';
import { ORDER_LIMITS } from '@qr/domain';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  client,
  finishWork,
  fixture,
  owned,
  setSettings,
  tenantOf,
  tokenOf,
  useApi,
  type Fixture,
} from './support.js';

const api = useApi();
const { request, guest, submit, cartFor } = client(api);
const [cafe, room, garden, other] = ['salon-12', 'oda-204', 'bahce-7', 'diger-1'].map(tokenOf) as [
  string,
  string,
  string,
  string,
];
const item = { productId: 'iced-latte', expectedUnitMinor: 18000, quantity: 1 };
let cart: Awaited<ReturnType<typeof cartFor>>;
beforeAll(async () => {
  cart = await cartFor(cafe);
});

describe('ordering', () => {
  it('keeps two identical coffees on one visit with two separate guest shares', async () => {
    const [a, b] = await Promise.all([guest(cafe), guest(cafe)]);
    const result = await Promise.all([submit(cafe, a, cart), submit(cafe, b, cart)]);
    expect(result.map((r) => r.status)).toEqual([201, 201]);
    const ids = result.map((r) => r.data.id);
    const { rows } = await owned(
      api,
      tenantOf('salon-12'),
      'SELECT visit_id, guest_id, total_minor::int AS amount FROM rounds WHERE id = ANY ($1::uuid[])',
      [ids],
    );
    expect(rows.map((r) => r.amount)).toEqual([18000, 18000]);
    expect(rows[0].visit_id).toBe(rows[1].visit_id);
    expect(rows[0].guest_id).not.toBe(rows[1].guest_id);
    expect((await request(cafe, 'orders/' + ids[0], 'GET', b)).status).toBe(404);
    expect((await request(cafe, 'orders/' + ids[0], 'GET', a)).data).toEqual(result[0]?.data);
  });

  it('keeps the same product on separate lines within one basket', async () => {
    const r = await submit(cafe, await guest(cafe), {
      ...cart,
      items: [
        { ...item, quantity: 2, note: 'Az buzlu' },
        { ...item, quantity: 1, note: 'Şekersiz' },
      ],
    });
    expect(r.status).toBe(201);
    expect(r.data.totalMinor).toBe(54000);
    expect(r.data.items).toEqual([
      {
        productId: 'iced-latte',
        name: 'Iced Latte',
        quantity: 2,
        unitMinor: 18000,
        note: 'Az buzlu',
        selections: [],
      },
      {
        productId: 'iced-latte',
        name: 'Iced Latte',
        quantity: 1,
        unitMinor: 18000,
        note: 'Şekersiz',
        selections: [],
      },
    ]);
  });

  it('accepts exactly the line limit and rejects one more', async () => {
    const a = await guest(cafe);
    const lines = (n: number) => Array.from({ length: n }, () => item);
    const full = await submit(cafe, a, { ...cart, items: lines(ORDER_LIMITS.maxLines) });
    expect(full.status).toBe(201);
    expect(full.data.items).toHaveLength(40);
    expect(full.data.totalMinor).toBe(40 * 18000);
    const over = await submit(cafe, a, { ...cart, items: lines(ORDER_LIMITS.maxLines + 1) });
    expect(over.status).toBe(400);
    expect(over.data).toEqual({ statusCode: 400, message: 'INVALID_REQUEST' });
  });

  it('keeps payment and room approval separate and sends nothing to the kitchen', async () => {
    for (const [alias, payment, state] of [
      ['oda-204', 'ONLINE', 'AWAITING_PAYMENT'],
      ['oda-204', 'ROOM_CHARGE', 'AWAITING_ROOM_APPROVAL'],
      ['salon-12', 'PAY_LATER', 'AWAITING_STAFF'],
    ] as const) {
      const token = tokenOf(alias);
      const r = await submit(token, await guest(token), await cartFor(token, payment));
      expect(r.data.state).toBe(state);
      expect(r.data).toMatchObject({ method: payment, currency: 'TRY' });
      const events = await owned(
        api,
        tenantOf(alias),
        'SELECT event_type, payload, processed_at, attempts FROM outbox WHERE round_id = $1',
        [r.data.id],
      );
      expect(events.rows).toEqual([
        {
          event_type: 'ROUND_SUBMITTED',
          payload: {
            roundId: r.data.id,
            visitId: expect.any(String),
            pointId: expect.any(String),
            totalMinor: 18000,
            state,
          },
          processed_at: null,
          attempts: 0,
        },
      ]);
    }
  });

  it('refuses a round total above the storage limit with 422', async () => {
    const v = await fixture(api, { products: [{ id: 'grand', price: 100_000_000 }] });
    const body = {
      ...(await cartFor(v.token, 'PAY_LATER', 'grand')),
      items: [
        { productId: 'grand', expectedUnitMinor: 100_000_000, quantity: 20 },
        { productId: 'grand', expectedUnitMinor: 100_000_000, quantity: 2 },
      ],
    };
    const r = await submit(v.token, await guest(v.token), body);
    expect(r.status).toBe(422);
    expect(r.data).toEqual({ statusCode: 422, message: 'TOTAL_LIMIT' });
    expect((await owned(api, v.tenant, 'SELECT 1 FROM rounds')).rowCount).toBe(0);
  });
});

describe('stale baskets', () => {
  it('rejects stale prices, stale settings and unavailable methods', async () => {
    const a = await guest(cafe);
    for (const [body, reason] of [
      [{ ...cart, items: [{ ...item, expectedUnitMinor: 1 }] }, 'PRICE_CHANGED'],
      [{ ...cart, policyVersion: 'f'.repeat(32) }, 'POLICY_CHANGED'],
      [{ ...cart, policyVersion: (await cartFor(garden)).policyVersion }, 'POLICY_CHANGED'],
      [{ ...cart, payment: 'ROOM_CHARGE' }, 'METHOD_UNAVAILABLE'],
      [{ ...cart, items: [{ ...item, productId: 'missing' }] }, 'ITEM_UNAVAILABLE'],
    ] as const) {
      const r = await submit(cafe, a, body);
      expect(r.status).toBe(409);
      expect(r.data.message).toBe(reason);
    }
    expect((await submit(cafe, a, { ...cart, tenantId: tenantOf('diger-1') })).status).toBe(400);
    expect((await submit(other, a, cart)).status).toBe(401);
    expect((await submit(room, a, cart)).status).toBe(401);
  });

  it('lists every offending product with its reason and current price', async () => {
    const v = await fixture(api, {
      products: [
        { id: 'latte', price: 18000 },
        { id: 'mocha', price: 20000 },
        { id: 'tea', price: 6000 },
        { id: 'cake', price: 15000, available: false },
      ],
    });
    const a = await guest(v.token);
    const base = await cartFor(v.token, 'PAY_LATER', 'latte');
    const line = (productId: string, expectedUnitMinor: number) => ({
      productId,
      expectedUnitMinor,
      quantity: 1,
    });
    const prices = await submit(v.token, a, {
      ...base,
      items: [line('latte', 18000), line('mocha', 19000), line('tea', 5000)],
    });
    expect(prices.status).toBe(409);
    expect(prices.data).toEqual({
      statusCode: 409,
      message: 'PRICE_CHANGED',
      details: {
        items: [
          { index: 1, productId: 'mocha', reason: 'PRICE_CHANGED', currentUnitMinor: 20000 },
          { index: 2, productId: 'tea', reason: 'PRICE_CHANGED', currentUnitMinor: 6000 },
        ],
      },
    });
    const mixed = await submit(v.token, a, {
      ...base,
      items: [line('mocha', 19000), line('cake', 15000), line('gone', 100)],
    });
    expect(mixed.status).toBe(409);
    expect(mixed.data).toEqual({
      statusCode: 409,
      message: 'ITEM_UNAVAILABLE',
      details: {
        items: [
          { index: 0, productId: 'mocha', reason: 'PRICE_CHANGED', currentUnitMinor: 20000 },
          { index: 1, productId: 'cake', reason: 'ITEM_UNAVAILABLE' },
          { index: 2, productId: 'gone', reason: 'ITEM_UNAVAILABLE' },
        ],
      },
    });
  });

  it('replays history after a settings change while blocking new orders', async () => {
    const v = await fixture(api, {
      products: [{ id: 'iced-latte', price: 9000 }],
      methods: ['ONLINE', 'PAY_LATER'],
    });
    const a = await guest(v.token),
      key = randomUUID();
    const body = await cartFor(v.token, 'ONLINE');
    const r = await submit(v.token, a, body, key);
    expect(r.status).toBe(201);
    await setSettings(
      api,
      { tenantId: v.tenant, level: 'POINT', scopeId: v.pointId },
      { payment: { methods: ['PAY_LATER'] } },
    );
    expect((await submit(v.token, a, body, key)).data).toEqual(r.data);
    expect((await submit(v.token, a, body)).data.message).toBe('POLICY_CHANGED');
    const fresh = await cartFor(v.token, 'ONLINE');
    expect(fresh.policyVersion).not.toBe(body.policyVersion);
    expect((await submit(v.token, a, fresh)).data.message).toBe('METHOD_UNAVAILABLE');
  });

  it('replays the stored receipt after the visit closed, but takes no new order', async () => {
    const v = await fixture(api);
    const a = await guest(v.token),
      key = randomUUID();
    const body = await cartFor(v.token);
    const r = await submit(v.token, a, body, key);
    expect(r.status).toBe(201);
    await finishWork(api, v.tenant, v.pointId);
    await owned(
      api,
      v.tenant,
      'UPDATE visits SET closed_at = greatest(now(), last_activity_at) WHERE point_id = $1 AND closed_at IS NULL',
      [v.pointId],
    );
    // A retry whose first response was lost still learns that the order went through.
    const replay = await submit(v.token, a, body, key);
    // As the round is now: its work was done before the visit closed.
    expect(replay).toMatchObject({ status: 201, data: { ...r.data, state: 'COMPLETED' } });
    expect((await submit(v.token, a, body)).data).toEqual({
      statusCode: 401,
      message: 'SESSION_INVALID',
    });
    expect((await submit(v.token, a, { ...body, note: 'x' }, key)).data.message).toBe(
      'REQUEST_KEY_REUSED',
    );
    const { rows } = await owned(api, v.tenant, 'SELECT count(*)::int AS n FROM rounds');
    expect(rows[0].n).toBe(1);
  });

  it('preserves submitted prices after a price revision and rejects stale carts', async () => {
    const v = await fixture(api, { methods: ['ONLINE'] });
    const a = await guest(v.token),
      key = randomUUID();
    const body = await cartFor(v.token, 'ONLINE');
    const old = await submit(v.token, a, body, key);
    expect(old.status).toBe(201);
    await owned(api, v.tenant, 'UPDATE menu_items SET price_minor = 19500');
    expect((await submit(v.token, a, body, key)).data).toEqual(old.data);
    const stale = await submit(v.token, a, body);
    expect(stale.data.message).toBe('PRICE_CHANGED');
    expect(stale.data.details.items).toEqual([
      { index: 0, productId: 'iced-latte', reason: 'PRICE_CHANGED', currentUnitMinor: 19500 },
    ]);
    const fresh = await submit(v.token, a, {
      ...body,
      items: [{ ...item, expectedUnitMinor: 19500 }],
    });
    expect(fresh.data.totalMinor).toBe(19500);
  });

  it('declines a sold-out product', async () => {
    const v = await fixture(api);
    const a = await guest(v.token);
    const body = await cartFor(v.token);
    await owned(api, v.tenant, 'UPDATE menu_items SET available = false');
    const r = await submit(v.token, a, body);
    expect(r.status).toBe(409);
    expect(r.data).toEqual({
      statusCode: 409,
      message: 'ITEM_UNAVAILABLE',
      details: { items: [{ index: 0, productId: 'iced-latte', reason: 'ITEM_UNAVAILABLE' }] },
    });
  });

  it('takes a drink bundle only with its required drink choice', async () => {
    const productId = 'burger-cesitleri-icecek';
    const body = await cartFor(cafe, 'PAY_LATER', productId);
    expect(body.items[0]?.expectedUnitMinor).toBe(44000);
    const a = await guest(cafe);
    const bare = await submit(cafe, a, body);
    expect(bare.status).toBe(422);
    expect(bare.data.message).toBe('INVALID_SELECTION');
    const chosen = await submit(cafe, a, {
      ...body,
      items: [
        {
          ...body.items[0],
          selections: [
            { groupId: 'set-burger', choiceIds: ['cheese'] },
            { groupId: 'set-icecek', choiceIds: ['kola'] },
          ],
        },
      ],
    });
    expect(chosen.status).toBe(201);
    expect(chosen.data.totalMinor).toBe(44000);
  });
});

describe('currency', () => {
  const AUTO = { visit: { mode: 'AUTO' as const, idleMinutes: 30 } };
  const setCurrency = (v: Fixture, currency: string) =>
    owned(api, v.tenant, 'UPDATE branches SET currency = $2 WHERE id = $1', [v.branchId, currency]);
  const rounds = async (v: Fixture) =>
    (
      await owned(
        api,
        v.tenant,
        'SELECT currency, total_minor::int AS total FROM rounds ORDER BY created_at',
      )
    ).rows;

  it('refuses a basket confirmed in a currency the branch no longer uses', async () => {
    // The audit's case: 18,000 minor units confirmed as TRY must never be recorded as EUR.
    const v = await fixture(api, { settings: AUTO });
    const confirmed = await cartFor(v.token);
    expect(confirmed.currency).toBe('TRY');
    // No visit is open yet: the change is allowed, while the guest still holds a TRY basket.
    await setCurrency(v, 'EUR');
    const g = await guest(v.token);
    const refused = await submit(v.token, g, confirmed);
    expect(refused.data).toEqual({ statusCode: 409, message: 'CURRENCY_CHANGED' });
    expect(await rounds(v)).toEqual([]);
    // Confirmed again against the menu, which now says EUR, it goes through.
    const again = await cartFor(v.token);
    expect(again).toMatchObject({ currency: 'EUR', policyVersion: confirmed.policyVersion });
    expect((await submit(v.token, g, again)).data).toMatchObject({
      currency: 'EUR',
      totalMinor: 18000,
    });
    expect(await rounds(v)).toEqual([{ currency: 'EUR', total: 18000 }]);
  });

  it('requires the confirmed currency in every order', async () => {
    const v = await fixture(api, { settings: AUTO });
    const { currency: _confirmed, ...unconfirmed } = await cartFor(v.token);
    const g = await guest(v.token);
    for (const body of [unconfirmed, { ...unconfirmed, currency: 'XXX' }])
      expect((await submit(v.token, g, body)).data).toEqual({
        statusCode: 400,
        message: 'INVALID_REQUEST',
      });
    expect(await rounds(v)).toEqual([]);
  });

  it('keeps the branch currency while a visit is open and replays a recorded order unchanged', async () => {
    const v = await fixture(api, { settings: AUTO });
    const g = await guest(v.token);
    const body = await cartFor(v.token);
    const key = randomUUID();
    const first = await submit(v.token, g, body, key);
    expect(first.data).toMatchObject({ currency: 'TRY', totalMinor: 18000 });
    await expect(setCurrency(v, 'EUR')).rejects.toMatchObject({
      code: '23514',
      constraint: 'branches_currency_open_visit',
    });
    const { rows } = await owned(api, v.tenant, 'SELECT id FROM visits WHERE closed_at IS NULL');
    await finishWork(api, v.tenant, v.pointId);
    await withTenant(api.admin, v.tenant, () => closeVisit(api.admin, rows[0].id));
    await setCurrency(v, 'EUR');
    // The session outlives its visit: replaying the same key still returns the first receipt.
    const replay = await submit(v.token, g, body, key);
    expect(replay.status).toBe(201);
    expect(replay.data).toEqual({ ...first.data, state: 'COMPLETED' });
    expect(await rounds(v)).toEqual([{ currency: 'TRY', total: 18000 }]);
  });
});
