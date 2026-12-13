import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { beforeAll, afterAll, describe, expect, it } from 'vitest';
import { Client } from 'pg';
import { catalog } from '@qr/catalog';
import { ORDER_LIMITS } from '@qr/domain';
import type { INestApplication } from '@nestjs/common';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { Database } from '../src/database.js';
import type { LogEntry } from '../src/logging.js';
import { roundLockKey } from '../src/orders.js';

const runtime = process.env.QR_DEMO_DATABASE!;
const owner = process.env.QR_TEST_OWNER!;
if (
  process.env.QR_MODE !== 'local' ||
  !owner ||
  new URL(owner).hostname !== '127.0.0.1' ||
  new URL(owner).pathname !== '/qr_demo'
)
  throw Error('Use pnpm verify');
const config = loadConfig(process.env);
const admin = new Client({ connectionString: owner });
const logs: LogEntry[] = [];
let app: INestApplication, origin: string, base: string;
beforeAll(async () => {
  await admin.connect();
  app = await createApp(config, { log: (entry) => logs.push(entry) });
  app.useLogger(false);
  await app.listen(0, '127.0.0.1');
  origin = await app.getUrl();
  base = origin + '/v1/points/';
});
afterAll(async () => {
  await app?.close();
  await admin.end();
});

// Seeded points. Tests only read their shared state; anything a test changes lives in a venue
// or point created for that test (see `venue`).
const cafe = 'salon-12',
  room = 'oda-204',
  garden = 'bahce-7',
  other = 'diger-1';
const item = { productId: 'iced-latte', expectedUnitMinor: 18000, quantity: 1 };
const cart = { payment: 'PAY_LATER', policyVersion: 1, items: [item] };
const sha = (s: string) => createHash('sha256').update(s).digest('hex');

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
  return { status: r.status, headers: r.headers, data: await r.json() };
}
async function guest(code = cafe): Promise<string> {
  const result = await request(code + '/sessions', 'POST');
  expect(result.status).toBe(201);
  return result.data.token;
}
const submit = (t: string, body: unknown = cart, key: string = randomUUID(), code = cafe) =>
  request(code + '/orders', 'POST', t, body, key);

interface Venue {
  tenant: string;
  code: string;
  pointId: string;
}
/** A private venue with one open table, so a test can change prices, policy or visits freely. */
async function venue(
  products: { id: string; price: number; available?: boolean }[] = [
    { id: 'iced-latte', price: 18000 },
  ],
  methods: string[] = ['PAY_LATER'],
): Promise<Venue> {
  const tenant = randomUUID(),
    pointId = randomUUID(),
    code = 't-' + randomBytes(6).toString('hex');
  await admin.query('BEGIN');
  try {
    await admin.query(
      "INSERT INTO venues(id,name,brand,currency) VALUES ($1,'Test','default','TRY')",
      [tenant],
    );
    await admin.query("INSERT INTO categories VALUES($1,'kahve',0,'Kahve','Coffee')", [tenant]);
    for (const p of products)
      await admin.query(
        "INSERT INTO products(tenant_id,id,category_id,name,name_en,price_minor,available) VALUES($1,$2,'kahve',$2,$2,$3,$4)",
        [tenant, p.id, p.price, p.available ?? true],
      );
    await admin.query("INSERT INTO points VALUES($1,$2,$3,'Masa','CAFE',$4,$4,1)", [
      tenant,
      pointId,
      code,
      methods,
    ]);
    await admin.query('INSERT INTO visits(tenant_id,id,point_id) VALUES($1,$2,$3)', [
      tenant,
      randomUUID(),
      pointId,
    ]);
    await admin.query('COMMIT');
  } catch (error) {
    await admin.query('ROLLBACK');
    throw error;
  }
  return { tenant, code, pointId };
}
async function guestId(token: string): Promise<string> {
  const { rows } = await admin.query('SELECT id FROM guests WHERE token_hash=$1', [sha(token)]);
  return rows[0].id;
}
async function withRuntime<T>(fn: (db: Client) => Promise<T>): Promise<T> {
  const db = new Client({ connectionString: runtime });
  await db.connect();
  try {
    return await fn(db);
  } finally {
    await db.end();
  }
}

describe('menu and tenant isolation', () => {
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
    const unknown = await request('unknown/menu');
    expect(unknown.status).toBe(404);
    expect(unknown.data).toEqual({ statusCode: 404, message: 'UNKNOWN_POINT' });
  });

  it('scopes successive requests on the same pooled connection and defaults closed', async () => {
    await withRuntime(async (db) => {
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
    });
  });

  it('rejects runtime writes into another tenant and any UPDATE or DELETE', async () => {
    const mine = await venue(),
      theirs = await venue();
    const { rows } = await admin.query('SELECT id FROM visits WHERE point_id=$1', [mine.pointId]);
    const visitId = rows[0].id;
    await withRuntime(async (db) => {
      const attempt = async (sql: string, params: unknown[] = []) => {
        await db.query('BEGIN');
        try {
          await db.query("SELECT set_config('qr.tenant',$1,true)", [mine.tenant]);
          await db.query(sql, params);
          return null;
        } catch (error) {
          return (error as { code?: string }).code;
        } finally {
          await db.query('ROLLBACK');
        }
      };
      const guestInsert =
        "INSERT INTO guests(tenant_id,id,visit_id,token_hash,expires_at) VALUES($1,$2,$3,$4,now()+interval '1 hour')";
      // Control: the same insert succeeds inside the caller's own tenant.
      expect(await attempt(guestInsert, [mine.tenant, randomUUID(), visitId, sha('a')])).toBe(null);
      // 42501: insufficient privilege or row-level security violation.
      expect(await attempt(guestInsert, [theirs.tenant, randomUUID(), visitId, sha('b')])).toBe(
        '42501',
      );
      expect(await attempt('UPDATE products SET price_minor=1')).toBe('42501');
      expect(await attempt('UPDATE visits SET closed_at=now()')).toBe('42501');
      expect(await attempt('UPDATE visits SET id=id')).toBe('42501');
      expect(await attempt('UPDATE points SET id=id')).toBe('42501');
      expect(await attempt('UPDATE rounds SET note=$1', ['x'])).toBe('42501');
      expect(await attempt('DELETE FROM visits')).toBe('42501');
      expect(await attempt('DELETE FROM rounds')).toBe('42501');
      expect(await attempt('DELETE FROM guests')).toBe('42501');
    });
    const after = await admin.query(
      'SELECT closed_at FROM visits WHERE point_id=$1 UNION ALL SELECT NULL FROM guests WHERE tenant_id=$2',
      [mine.pointId, mine.tenant],
    );
    expect(after.rows).toEqual([{ closed_at: null }]);
  });

  it('applies the configured session time limits to every pooled connection', async () => {
    const db = new Database(config.database, () => undefined);
    try {
      const settings = await db.atPoint(cafe, async (c) => {
        const { rows } = await c.query(
          "SELECT current_setting('statement_timeout') AS statement, current_setting('lock_timeout') AS lock, current_setting('idle_in_transaction_session_timeout') AS idle",
        );
        return rows[0];
      });
      expect(settings).toEqual({
        statement: config.database.statementTimeoutMs / 1000 + 's',
        lock: config.database.lockTimeoutMs / 1000 + 's',
        idle: config.database.idleInTransactionTimeoutMs / 1000 + 's',
      });
    } finally {
      await db.onModuleDestroy();
    }
  });
});

describe('ordering', () => {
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

  it('keeps the same product on separate lines within one basket', async () => {
    const r = await submit(await guest(), {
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
        name: expect.any(String),
        quantity: 2,
        unitMinor: 18000,
        note: 'Az buzlu',
      },
      {
        productId: 'iced-latte',
        name: expect.any(String),
        quantity: 1,
        unitMinor: 18000,
        note: 'Şekersiz',
      },
    ]);
  });

  it('accepts exactly the line limit and rejects one more', async () => {
    const a = await guest();
    const lines = (n: number) => Array.from({ length: n }, () => item);
    const full = await submit(a, { ...cart, items: lines(ORDER_LIMITS.maxLines) });
    expect(full.status).toBe(201);
    expect(full.data.items).toHaveLength(40);
    expect(full.data.totalMinor).toBe(40 * 18000);
    const over = await submit(a, { ...cart, items: lines(ORDER_LIMITS.maxLines + 1) });
    expect(over.status).toBe(400);
    expect(over.data).toEqual({ statusCode: 400, message: 'INVALID_REQUEST' });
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

  it('refuses a round total above the storage limit with 422', async () => {
    const v = await venue([{ id: 'grand', price: 100_000_000 }]);
    const body = {
      ...cart,
      items: [
        { productId: 'grand', expectedUnitMinor: 100_000_000, quantity: 20 },
        { productId: 'grand', expectedUnitMinor: 100_000_000, quantity: 2 },
      ],
    };
    const r = await submit(await guest(v.code), body, randomUUID(), v.code);
    expect(r.status).toBe(422);
    expect(r.data).toEqual({ statusCode: 422, message: 'TOTAL_LIMIT' });
    expect(
      (await admin.query('SELECT 1 FROM rounds WHERE tenant_id=$1', [v.tenant])).rowCount,
    ).toBe(0);
  });
});

describe('stale baskets', () => {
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

  it('lists every offending product with its reason and current price', async () => {
    const v = await venue([
      { id: 'latte', price: 18000 },
      { id: 'mocha', price: 20000 },
      { id: 'tea', price: 6000 },
      { id: 'cake', price: 15000, available: false },
    ]);
    const a = await guest(v.code);
    const line = (productId: string, expectedUnitMinor: number) => ({
      productId,
      expectedUnitMinor,
      quantity: 1,
    });
    const prices = await submit(
      a,
      { ...cart, items: [line('latte', 18000), line('mocha', 19000), line('tea', 5000)] },
      randomUUID(),
      v.code,
    );
    expect(prices.status).toBe(409);
    expect(prices.data).toEqual({
      statusCode: 409,
      message: 'PRICE_CHANGED',
      details: {
        items: [
          { productId: 'mocha', reason: 'PRICE_CHANGED', currentUnitMinor: 20000 },
          { productId: 'tea', reason: 'PRICE_CHANGED', currentUnitMinor: 6000 },
        ],
      },
    });
    const mixed = await submit(
      a,
      { ...cart, items: [line('mocha', 19000), line('cake', 15000), line('gone', 100)] },
      randomUUID(),
      v.code,
    );
    expect(mixed.status).toBe(409);
    expect(mixed.data).toEqual({
      statusCode: 409,
      message: 'ITEM_UNAVAILABLE',
      details: {
        items: [
          { productId: 'mocha', reason: 'PRICE_CHANGED', currentUnitMinor: 20000 },
          { productId: 'cake', reason: 'ITEM_UNAVAILABLE' },
          { productId: 'gone', reason: 'ITEM_UNAVAILABLE' },
        ],
      },
    });
  });

  it('replays history after a policy change while blocking new orders', async () => {
    const v = await venue([{ id: 'iced-latte', price: 9000 }], ['ONLINE']);
    const a = await guest(v.code),
      key = randomUUID();
    const body = { ...cart, items: [{ ...item, expectedUnitMinor: 9000 }], payment: 'ONLINE' };
    const r = await submit(a, body, key, v.code);
    expect(r.status).toBe(201);
    await admin.query("UPDATE points SET version=2,capabilities='{}' WHERE id=$1", [v.pointId]);
    expect((await submit(a, body, key, v.code)).data).toEqual(r.data);
    expect(
      (await submit(a, { ...body, policyVersion: 2 }, randomUUID(), v.code)).data.message,
    ).toBe('METHOD_UNAVAILABLE');
  });

  it('preserves submitted prices after a price revision and rejects stale carts', async () => {
    const v = await venue([{ id: 'iced-latte', price: 18000 }], ['ONLINE']);
    const a = await guest(v.code),
      key = randomUUID();
    const body = { ...cart, payment: 'ONLINE' };
    const old = await submit(a, body, key, v.code);
    expect(old.status).toBe(201);
    await admin.query('UPDATE products SET price_minor=19500 WHERE tenant_id=$1', [v.tenant]);
    expect((await submit(a, body, key, v.code)).data).toEqual(old.data);
    const stale = await submit(a, body, randomUUID(), v.code);
    expect(stale.data.message).toBe('PRICE_CHANGED');
    expect(stale.data.details.items).toEqual([
      { productId: 'iced-latte', reason: 'PRICE_CHANGED', currentUnitMinor: 19500 },
    ]);
    const fresh = await submit(
      a,
      { ...body, items: [{ ...item, expectedUnitMinor: 19500 }] },
      randomUUID(),
      v.code,
    );
    expect(fresh.data.totalMinor).toBe(19500);
  });

  it('declines a sold-out product', async () => {
    const v = await venue();
    const a = await guest(v.code);
    await admin.query('UPDATE products SET available=false WHERE tenant_id=$1', [v.tenant]);
    const r = await submit(a, cart, randomUUID(), v.code);
    expect(r.status).toBe(409);
    expect(r.data).toEqual({
      statusCode: 409,
      message: 'ITEM_UNAVAILABLE',
      details: { items: [{ productId: 'iced-latte', reason: 'ITEM_UNAVAILABLE' }] },
    });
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
});

describe('idempotency', () => {
  it('converges concurrent retries on one round with notes, receipts and one event', async () => {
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
    // A retry that meets the first attempt mid-flight is told to come back, never queued.
    for (const r of responses) {
      if (r.status === 409) {
        expect(r.data).toEqual({ statusCode: 409, message: 'IN_PROGRESS' });
        expect(r.headers.get('retry-after')).toBe('1');
      } else expect(r.status).toBe(201);
    }
    expect(responses.some((r) => r.status === 201)).toBe(true);
    const settled = [];
    for (const r of responses) settled.push(r.status === 201 ? r : await submit(a, body, key));
    expect(settled.every((r) => r.status === 201)).toBe(true);
    const r = settled[0]!.data;
    expect(settled.every((x) => x.data.id === r.id)).toBe(true);
    expect(settled.every((x) => JSON.stringify(x.data) === JSON.stringify(r))).toBe(true);
    expect(r.totalMinor).toBe(36000);
    expect(r.note).toBe(body.note);
    expect(r.items.map((i: { note: string }) => i.note)).toEqual(['Az buzlu', 'Şekersiz']);
    expect((await admin.query('SELECT * FROM lines WHERE round_id=$1', [r.id])).rowCount).toBe(2);
    expect((await admin.query('SELECT * FROM outbox WHERE round_id=$1', [r.id])).rowCount).toBe(1);
    expect((await submit(a, cart, key)).status).toBe(409);
    expect((await submit(a, body)).data.id).not.toBe(r.id);
  });

  it('treats a retry with differently formatted notes as the same request', async () => {
    const a = await guest(),
      key = randomUUID();
    const first = await submit(
      a,
      { ...cart, note: 'Birlikte', items: [{ ...item, note: 'Az buz' }] },
      key,
    );
    expect(first.status).toBe(201);
    const retry = await submit(
      a,
      {
        items: [
          { note: ' Az buz\r\n', quantity: 1, expectedUnitMinor: 18000, productId: 'iced-latte' },
        ],
        note: 'Birlikte ',
        policyVersion: 1,
        payment: 'PAY_LATER',
      },
      key,
    );
    expect(retry.status).toBe(201);
    expect(retry.data).toEqual(first.data);
    const { rows } = await admin.query('SELECT fingerprint FROM rounds WHERE id=$1', [
      first.data.id,
    ]);
    expect(rows[0].fingerprint).toMatch(/^v1:[a-f0-9]{64}$/);
  });

  it('answers IN_PROGRESS while another attempt holds the key, then succeeds', async () => {
    const a = await guest(),
      key = randomUUID();
    const holder = new Client({ connectionString: owner });
    await holder.connect();
    try {
      await holder.query('BEGIN');
      await holder.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [
        roundLockKey(await guestId(a), key),
      ]);
      const started = Date.now();
      const busy = await submit(a, cart, key);
      expect(busy.status).toBe(409);
      expect(busy.data).toEqual({ statusCode: 409, message: 'IN_PROGRESS' });
      expect(busy.headers.get('retry-after')).toBe('1');
      expect(Date.now() - started).toBeLessThan(config.database.lockTimeoutMs);
      // Another key from the same guest is not blocked.
      expect((await submit(a, cart)).status).toBe(201);
      await holder.query('ROLLBACK');
    } finally {
      await holder.end();
    }
    expect((await admin.query('SELECT 1 FROM rounds WHERE request_key=$1', [key])).rowCount).toBe(
      0,
    );
    expect((await submit(a, cart, key)).status).toBe(201);
  });

  it('accepts only one of two concurrent bodies sharing a key', async () => {
    const a = await guest(),
      key = randomUUID();
    const bodies = [cart, { ...cart, items: [{ ...item, quantity: 2 }] }];
    const results = await Promise.all(bodies.map((body) => submit(a, body, key)));
    const statuses = results.map((r) => r.status).sort();
    expect(statuses).toEqual([201, 409]);
    const loser = results.find((r) => r.status === 409)!;
    expect(['IN_PROGRESS', 'REQUEST_KEY_REUSED']).toContain(loser.data.message);
    const { rows } = await admin.query(
      'SELECT total_minor::int AS total FROM rounds WHERE request_key=$1',
      [key],
    );
    expect(rows).toHaveLength(1);
    const winner = results.findIndex((r) => r.status === 201);
    expect(rows[0].total).toBe(winner === 0 ? 18000 : 36000);
    const retryLoser = await submit(a, bodies[1 - winner], key);
    expect(retryLoser.data).toEqual({ statusCode: 409, message: 'REQUEST_KEY_REUSED' });
  });

  it('rolls back rows and lines if durable event delivery cannot be scheduled', async () => {
    const v = await venue();
    const a = await guest(v.code),
      key = randomUUID();
    const name = 'test_fail_outbox_' + v.tenant.replaceAll('-', '');
    // Fails outbox inserts for this test's venue only, leaving every other tenant unaffected.
    await admin.query(
      `CREATE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN RAISE EXCEPTION 'outbox unavailable at 10.0.0.5'; END$$`,
    );
    await admin.query(
      `CREATE TRIGGER ${name} BEFORE INSERT ON outbox FOR EACH ROW WHEN (NEW.tenant_id = '${v.tenant}'::uuid) EXECUTE FUNCTION ${name}()`,
    );
    const before = logs.length;
    try {
      const failed = await submit(a, cart, key, v.code);
      expect(failed.status).toBe(500);
      expect(failed.data).toEqual({ statusCode: 500, message: 'INTERNAL' });
      expect((await admin.query('SELECT * FROM rounds WHERE request_key=$1', [key])).rowCount).toBe(
        0,
      );
      const logged = logs.slice(before).find((l) => l.event === 'unhandled_error');
      expect(logged).toMatchObject({
        level: 'error',
        requestId: failed.headers.get('x-request-id'),
      });
      expect(JSON.stringify(logged)).toContain('outbox unavailable');
    } finally {
      await admin.query(`DROP TRIGGER ${name} ON outbox`);
      await admin.query(`DROP FUNCTION ${name}()`);
    }
    expect((await submit(a, cart, key, v.code)).status).toBe(201);
  });
});

describe('sessions', () => {
  it('revokes old sessions on turnover even though the printed code is unchanged', async () => {
    const v = await venue();
    const a = await guest(v.code);
    const r = await submit(a, cart, randomUUID(), v.code);
    expect(r.status).toBe(201);
    await admin.query('UPDATE visits SET closed_at=now() WHERE point_id=$1', [v.pointId]);
    const closed = await request(v.code + '/sessions', 'POST');
    expect(closed.status).toBe(409);
    expect(closed.data).toEqual({ statusCode: 409, message: 'POINT_CLOSED' });
    await admin.query('INSERT INTO visits(tenant_id,id,point_id) VALUES($1,$2,$3)', [
      v.tenant,
      randomUUID(),
      v.pointId,
    ]);
    expect((await submit(a, cart, randomUUID(), v.code)).status).toBe(401);
    expect(
      (await request(v.code + '/orders/' + r.data.id, 'GET', await guest(v.code))).status,
    ).toBe(404);
  });

  it('expires a guest credential without touching other guests', async () => {
    const [a, b] = await Promise.all([guest(), guest()]);
    await admin.query(
      "UPDATE guests SET expires_at=now()-interval '1 minute' WHERE token_hash=$1",
      [sha(a)],
    );
    const expired = await submit(a);
    expect(expired.status).toBe(401);
    expect(expired.data).toEqual({ statusCode: 401, message: 'SESSION_INVALID' });
    expect((await submit(b)).status).toBe(201);
  });

  it('does not reveal an order through another point code', async () => {
    const a = await guest(cafe);
    const r = await submit(a);
    expect(r.status).toBe(201);
    const elsewhere = await request(garden + '/orders/' + r.data.id, 'GET', a);
    expect(elsewhere.status).toBe(401);
    expect(elsewhere.data).toEqual({ statusCode: 401, message: 'SESSION_INVALID' });
    const local = await request(garden + '/orders/' + r.data.id, 'GET', await guest(garden));
    expect(local.data).toEqual({ statusCode: 404, message: 'ORDER_NOT_FOUND' });
    const tenant = await request(other + '/orders/' + r.data.id, 'GET', await guest(other));
    expect(tenant.data).toEqual({ statusCode: 404, message: 'ORDER_NOT_FOUND' });
  });
});

describe('HTTP boundary', () => {
  const post = (headers: Record<string, string>, body: string) =>
    fetch(base + cafe + '/orders', { method: 'POST', headers, body }).then(async (r) => ({
      status: r.status,
      data: await r.json(),
    }));

  it('requires a valid Idempotency-Key and Authorization header', async () => {
    const token = await guest();
    const json = { 'Content-Type': 'application/json' };
    const body = JSON.stringify(cart);
    const auth = { Authorization: 'Bearer ' + token };
    const invalid = { statusCode: 400, message: 'INVALID_REQUEST' };
    expect(await post({ ...json, ...auth }, body)).toEqual({ status: 400, data: invalid });
    expect(await post({ ...json, ...auth, 'Idempotency-Key': 'abc' }, body)).toEqual({
      status: 400,
      data: invalid,
    });
    const key = { 'Idempotency-Key': randomUUID() };
    for (const [headers, message] of [
      [{}, 'SESSION_REQUIRED'],
      [{ Authorization: token }, 'SESSION_REQUIRED'],
      [{ Authorization: 'Bearer ' + token.toUpperCase() }, 'SESSION_REQUIRED'],
      [{ Authorization: 'Basic ' + token }, 'SESSION_REQUIRED'],
      [{ Authorization: 'Bearer ' + 'a'.repeat(64) }, 'SESSION_INVALID'],
    ] as const) {
      expect(await post({ ...json, ...key, ...headers }, body)).toEqual({
        status: 401,
        data: { statusCode: 401, message },
      });
    }
    const order = await request(cafe + '/orders/' + randomUUID(), 'GET');
    expect(order.data).toEqual({ statusCode: 401, message: 'SESSION_REQUIRED' });
    expect((await request(cafe + '/orders/not-a-uuid', 'GET', token)).status).toBe(400);
  });

  it('answers malformed, oversized and non-JSON bodies with the uniform error body', async () => {
    const headers = {
      'Content-Type': 'application/json',
      'Idempotency-Key': randomUUID(),
      Authorization: 'Bearer ' + (await guest()),
    };
    expect(await post(headers, '{"payment":')).toEqual({
      status: 400,
      data: { statusCode: 400, message: 'INVALID_JSON' },
    });
    const huge = JSON.stringify({ ...cart, note: 'a'.repeat(70 * 1024) });
    expect(await post(headers, huge)).toEqual({
      status: 413,
      data: { statusCode: 413, message: 'PAYLOAD_TOO_LARGE' },
    });
    expect(await post({ ...headers, 'Content-Type': 'text/plain' }, JSON.stringify(cart))).toEqual({
      status: 400,
      data: { statusCode: 400, message: 'INVALID_REQUEST' },
    });
  });

  it('answers unknown routes with the uniform body and hides the framework', async () => {
    const r = await fetch(origin + '/v1/nothing-here');
    expect(r.status).toBe(404);
    expect(await r.json()).toEqual({ statusCode: 404, message: 'NOT_FOUND' });
    expect(r.headers.get('x-powered-by')).toBe(null);
    expect((await fetch(base + cafe + '/menu')).headers.get('x-powered-by')).toBe(null);
  });

  it('echoes a safe request id, replaces an unsafe one and logs each request', async () => {
    const own = 'trace-' + randomBytes(4).toString('hex');
    const echoed = await fetch(base + cafe + '/menu', { headers: { 'X-Request-Id': own } });
    expect(echoed.headers.get('x-request-id')).toBe(own);
    const replaced = await fetch(base + cafe + '/menu', {
      headers: { 'X-Request-Id': 'bad id; drop' },
    });
    const generated = replaced.headers.get('x-request-id');
    expect(generated).toMatch(/^[0-9a-f-]{36}$/);
    const failed = await fetch(base + 'unknown/menu');
    expect(failed.headers.get('x-request-id')).toMatch(/^[0-9a-f-]{36}$/);
    await new Promise((resolve) => setTimeout(resolve, 20));
    const line = logs.find((l) => l.requestId === own);
    expect(line).toMatchObject({
      level: 'info',
      event: 'http_request',
      method: 'GET',
      path: '/v1/points/' + cafe + '/menu',
      status: 200,
      aborted: false,
    });
    expect(typeof line?.durationMs).toBe('number');
    expect(logs.find((l) => l.requestId === generated)).toMatchObject({ status: 200 });
    expect(logs.find((l) => l.requestId === failed.headers.get('x-request-id'))).toMatchObject({
      status: 404,
    });
  });

  it('reports liveness and readiness outside /v1', async () => {
    for (const path of ['/healthz', '/readyz']) {
      const r = await fetch(origin + path);
      expect(r.status).toBe(200);
      expect(await r.json()).toEqual({ status: 'ok' });
      expect(r.headers.get('cache-control')).toBe('no-store');
    }
    expect((await fetch(origin + '/v1/healthz')).status).toBe(404);
  });

  it('reports not ready when the database is unreachable but stays alive', async () => {
    const unreachable = new URL(runtime);
    unreachable.port = '1';
    const down = await createApp(
      { ...config, database: { ...config.database, url: unreachable.href } },
      { log: () => undefined },
    );
    down.useLogger(false);
    await down.listen(0, '127.0.0.1');
    try {
      const url = await down.getUrl();
      expect((await fetch(url + '/healthz')).status).toBe(200);
      const ready = await fetch(url + '/readyz');
      expect(ready.status).toBe(503);
      expect(await ready.json()).toEqual({ statusCode: 503, message: 'NOT_READY' });
    } finally {
      await down.close();
    }
  });
});
