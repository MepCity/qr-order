import { randomUUID } from 'node:crypto';
import { beforeAll, afterAll, expect, it } from 'vitest';
import { Client } from 'pg';
import { createApp } from '../src/app.js';
import { catalog } from '@qr/catalog';
import type { INestApplication } from '@nestjs/common';
const runtime = process.env.QR_DEMO_DATABASE!;
const owner = process.env.QR_TEST_OWNER!;
if (
  process.env.QR_MODE !== 'local' ||
  !owner ||
  new URL(owner).hostname !== '127.0.0.1' ||
  new URL(owner).pathname !== '/qr_demo'
)
  throw Error('Use pnpm verify');
const admin = new Client({ connectionString: owner });
let app: INestApplication, base: string;
beforeAll(async () => {
  await admin.connect();
  app = await createApp(runtime);
  app.useLogger(false);
  await app.listen(0, '127.0.0.1');
  base = (await app.getUrl()) + '/v1/points/';
});
afterAll(async () => {
  await app?.close();
  await admin.end();
});
const cafe = 'salon-12',
  room = 'oda-204',
  other = 'diger-1';
const item = { productId: 'iced-latte', expectedUnitMinor: 18000, quantity: 1 };
const cart = { payment: 'PAY_LATER', policyVersion: 1, items: [item] };
async function request(
  path: string,
  method = 'GET',
  token = '',
  body?: unknown,
  key: string = randomUUID(),
) {
  const r = await fetch(base + path, {
    method,
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': key,
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
    },
    body: JSON.stringify(body),
  });
  return { status: r.status, data: await r.json() };
}
async function guest(code = cafe): Promise<string> {
  const result = await request(code + '/sessions', 'POST');
  expect(result.status).toBe(201);
  return result.data.token;
}
const submit = (t: string, body: unknown = cart, key: string = randomUUID(), code = cafe) =>
  request(code + '/orders', 'POST', t, body, key);
it('serves all Luwi titles and prices and separate branch policies', async () => {
  const a = (await request(cafe + '/menu')).data;
  expect(a.brand).toBe('luwi');
  expect(a.categories).toEqual(catalog.categories);
  expect(a.items).toHaveLength(147);
  expect(a.items).toEqual(
    expect.arrayContaining(catalog.items.map((i) => expect.objectContaining(i))),
  );
  const b = (await request(other + '/menu')).data;
  expect(a.items.filter((i: { available: boolean }) => !i.available)).toHaveLength(5);
  expect(b.brand).toBe('default');
  expect(b.items).toHaveLength(1);
  expect(b.items[0].priceMinor).toBe(9000);
  expect(a.policy.methods).toEqual(['PAY_LATER']);
  expect((await request(room + '/menu')).data.policy.methods).toEqual(['ONLINE', 'ROOM_CHARGE']);
  expect((await request('unknown/menu')).status).toBe(404);
});
it('scopes successive requests on the same pooled connection and defaults closed', async () => {
  const db = new Client({ connectionString: runtime });
  await db.connect();
  try {
    for (const [code, count] of [
      [cafe, 147],
      [other, 1],
    ] as const) {
      await db.query('BEGIN');
      await db.query("SELECT set_config('qr.tenant',tenant_for_code($1)::text,true)", [code]);
      expect((await db.query('SELECT id FROM products')).rowCount).toBe(count);
      await db.query('COMMIT');
      expect((await db.query('SELECT id FROM products')).rowCount).toBe(0);
    }
  } finally {
    await db.end();
  }
});
it('keeps two identical coffees on one visit with two separate guest shares', async () => {
  const [a, b] = await Promise.all([guest(), guest()]);
  const result = await Promise.all([submit(a), submit(b)]);
  expect(result.map((r) => r.status)).toEqual([201, 201]);
  const ids = result.map((r) => r.data.id);
  const { rows } = await admin.query(
    'SELECT visit_id,guest_id,total_minor::int AS amount FROM rounds WHERE id=ANY($1::uuid[])',
    [ids],
  );
  expect(rows.map((r) => r.amount)).toEqual([18000, 18000]);
  expect(rows[0].visit_id).toBe(rows[1].visit_id);
  expect(rows[0].guest_id).not.toBe(rows[1].guest_id);
  expect((await request(cafe + '/orders/' + ids[0], 'GET', b)).status).toBe(404);
  expect((await request(cafe + '/orders/' + ids[0], 'GET', a)).data).toEqual(result[0]!.data);
});
it('serializes 16 concurrent retries and retains notes, receipts and one event', async () => {
  const a = await guest(),
    key = randomUUID();
  const body = {
    ...cart,
    note: 'Beraber gelsin',
    items: [
      { ...item, note: 'Az buzlu' },
      { ...item, note: 'Şekersiz' },
    ],
  };
  const responses = await Promise.all(Array.from({ length: 16 }, () => submit(a, body, key)));
  expect(responses.every((r) => r.status === 201)).toBe(true);
  const r = responses[0]!.data;
  expect(responses.every((x) => x.data.id === r.id)).toBe(true);
  expect(r.totalMinor).toBe(36000);
  expect(r.note).toBe(body.note);
  expect(r.items.map((i: { note: string }) => i.note)).toEqual(['Az buzlu', 'Şekersiz']);
  expect((await admin.query('SELECT * FROM lines WHERE round_id=$1', [r.id])).rowCount).toBe(2);
  expect((await admin.query('SELECT * FROM outbox WHERE round_id=$1', [r.id])).rowCount).toBe(1);
  expect((await submit(a, cart, key)).status).toBe(409);
  expect((await submit(a, body)).data.id).not.toBe(r.id);
});
it('rejects stale prices, stale policies and unavailable methods', async () => {
  const a = await guest();
  for (const [body, reason] of [
    [{ ...cart, items: [{ ...item, expectedUnitMinor: 1 }] }, 'PRICE_CHANGED'],
    [{ ...cart, policyVersion: 9 }, 'POLICY_CHANGED'],
    [{ ...cart, payment: 'ROOM_CHARGE' }, 'METHOD_UNAVAILABLE'],
    [{ ...cart, items: [{ ...item, productId: 'missing' }] }, 'ITEM_UNAVAILABLE'],
  ]) {
    const r = await submit(a, body);
    expect(r.status).toBe(409);
    expect(r.data.message).toBe(reason);
  }
  expect((await submit(a, { ...cart, tenantId: other })).status).toBe(400);
  expect((await submit(a, cart, randomUUID(), other)).status).toBe(401);
  expect((await submit(a, cart, randomUUID(), room)).status).toBe(401);
});
it('keeps payment and room approval separate and sends nothing to the kitchen', async () => {
  for (const [code, payment, state] of [
    [room, 'ONLINE', 'AWAITING_PAYMENT'],
    [room, 'ROOM_CHARGE', 'AWAITING_ROOM_APPROVAL'],
    [cafe, 'PAY_LATER', 'AWAITING_STAFF'],
  ] as const) {
    const r = await submit(await guest(code), { ...cart, payment }, randomUUID(), code);
    expect(r.data.state).toBe(state);
    expect(
      (await admin.query('SELECT event_type FROM outbox WHERE round_id=$1', [r.data.id])).rows,
    ).toEqual([{ event_type: 'ROUND_SUBMITTED' }]);
  }
});
it('replays history after a policy change while blocking new orders', async () => {
  const a = await guest(other),
    key = randomUUID();
  const body = { ...cart, items: [{ ...item, expectedUnitMinor: 9000 }], payment: 'ONLINE' };
  const r = await submit(a, body, key, other);
  expect(r.status).toBe(201);
  await admin.query("UPDATE points SET version=2,capabilities='{}' WHERE code=$1", [other]);
  expect((await submit(a, body, key, other)).data).toEqual(r.data);
  expect((await submit(a, { ...body, policyVersion: 2 }, randomUUID(), other)).data.message).toBe(
    'METHOD_UNAVAILABLE',
  );
});
it('rolls back rows and lines if durable event delivery cannot be scheduled', async () => {
  const a = await guest(),
    key = randomUUID();
  await admin.query('REVOKE INSERT ON outbox FROM qr_runtime');
  try {
    expect((await submit(a, cart, key)).status).toBe(500);
    expect((await admin.query('SELECT * FROM rounds WHERE request_key=$1', [key])).rowCount).toBe(
      0,
    );
  } finally {
    await admin.query('GRANT INSERT ON outbox TO qr_runtime');
  }
  expect((await submit(a, cart, key)).status).toBe(201);
});
it('revokes old sessions on turnover even though the printed code is unchanged', async () => {
  const a = await guest();
  const r = await submit(a);
  const closed = await admin.query(
    'UPDATE visits SET closed_at=now() WHERE point_id=(SELECT id FROM points WHERE code=$1) RETURNING tenant_id,point_id',
    [cafe],
  );
  expect((await request(cafe + '/sessions', 'POST')).status).toBe(409);
  await admin.query('INSERT INTO visits(tenant_id,id,point_id) VALUES($1,$2,$3)', [
    closed.rows[0].tenant_id,
    randomUUID(),
    closed.rows[0].point_id,
  ]);
  expect((await submit(a)).status).toBe(401);
  expect((await request(cafe + '/orders/' + r.data.id, 'GET', await guest())).status).toBe(404);
});
it('preserves submitted prices after a price revision and rejects stale carts', async () => {
  const code = 'bahce-7',
    a = await guest(code),
    key = randomUUID();
  const body = { ...cart, payment: 'ONLINE' };
  const old = await submit(a, body, key, code);
  expect(old.status).toBe(201);
  const update =
    "UPDATE products SET price_minor=$1 WHERE id='iced-latte' AND tenant_id=tenant_for_code('bahce-7')";
  try {
    await admin.query(update, [19500]);
    expect((await submit(a, body, key, code)).data).toEqual(old.data);
    expect((await submit(a, body, randomUUID(), code)).data.message).toBe('PRICE_CHANGED');
    const fresh = await submit(
      a,
      { ...body, items: [{ ...item, expectedUnitMinor: 19500 }] },
      randomUUID(),
      code,
    );
    expect(fresh.data.totalMinor).toBe(19500);
  } finally {
    await admin.query(update, [18000]);
  }
});
it('declines a sold-out product and expires demo credentials', async () => {
  const a = await guest();
  const update =
    "UPDATE products SET available=$1 WHERE id='iced-latte' AND tenant_id=tenant_for_code('salon-12')";
  try {
    await admin.query(update, [false]);
    expect((await submit(a)).data.message).toBe('ITEM_UNAVAILABLE');
  } finally {
    await admin.query(update, [true]);
  }
  await admin.query(
    "UPDATE guests SET expires_at=now()-interval '1 minute' WHERE tenant_id=tenant_for_code('salon-12')",
  );
  expect((await submit(a)).status).toBe(401);
});

it('keeps unconfigured drink bundles visible but rejects orders for them', async () => {
  const productId = 'burger-cesitleri-icecek';
  const menu = (await request(cafe + '/menu')).data;
  const product = menu.items.find((p: { id: string }) => p.id === productId);
  expect(product.available).toBe(false);
  const result = await submit(await guest(), {
    ...cart,
    items: [{ productId, quantity: 1, expectedUnitMinor: product.priceMinor }],
  });
  expect(result.status).toBe(409);
  expect(result.data.message).toBe('ITEM_UNAVAILABLE');
});
