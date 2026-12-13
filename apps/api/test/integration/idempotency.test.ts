import { randomUUID } from 'node:crypto';
import { withTenant } from '@qr/database';
import { Client } from 'pg';
import { beforeAll, describe, expect, it } from 'vitest';
import { roundLockKey } from '../../src/orders.js';
import {
  client,
  config,
  fixture,
  ownerUrl,
  owned,
  sha,
  tenantOf,
  tokenOf,
  useApi,
} from './support.js';

const api = useApi();
const { guest, submit, cartFor } = client(api);
const cafe = tokenOf('salon-12');
const tenant = tenantOf('salon-12');
const item = { productId: 'iced-latte', expectedUnitMinor: 18000, quantity: 1 };
let cart: Awaited<ReturnType<typeof cartFor>>;
beforeAll(async () => {
  cart = await cartFor(cafe);
});

async function guestId(token: string): Promise<string> {
  const { rows } = await owned(api, tenant, 'SELECT id FROM guests WHERE token_hash = $1', [
    sha(token),
  ]);
  return rows[0].id;
}

describe('idempotency', () => {
  it('converges concurrent retries on one round with notes, receipts and one event', async () => {
    const a = await guest(cafe),
      key = randomUUID();
    const body = {
      ...cart,
      note: 'Beraber gelsin',
      items: [
        { ...item, note: 'Az buzlu' },
        { ...item, note: 'Şekersiz' },
      ],
    };
    const responses = await Promise.all(
      Array.from({ length: 16 }, () => submit(cafe, a, body, key)),
    );
    // A retry that meets the first attempt mid-flight is told to come back, never queued.
    for (const r of responses) {
      if (r.status === 409) {
        expect(r.data).toEqual({ statusCode: 409, message: 'IN_PROGRESS' });
        expect(r.headers.get('retry-after')).toBe('1');
      } else expect(r.status).toBe(201);
    }
    expect(responses.some((r) => r.status === 201)).toBe(true);
    const settled = [];
    for (const r of responses)
      settled.push(r.status === 201 ? r : await submit(cafe, a, body, key));
    expect(settled.every((r) => r.status === 201)).toBe(true);
    const r = settled[0]?.data;
    expect(settled.every((x) => x.data.id === r.id)).toBe(true);
    expect(settled.every((x) => JSON.stringify(x.data) === JSON.stringify(r))).toBe(true);
    expect(r.totalMinor).toBe(36000);
    expect(r.note).toBe(body.note);
    expect(r.items.map((i: { note: string }) => i.note)).toEqual(['Az buzlu', 'Şekersiz']);
    expect(
      (await owned(api, tenant, 'SELECT * FROM lines WHERE round_id = $1', [r.id])).rowCount,
    ).toBe(2);
    expect(
      (await owned(api, tenant, 'SELECT * FROM outbox WHERE round_id = $1', [r.id])).rowCount,
    ).toBe(1);
    expect((await submit(cafe, a, cart, key)).status).toBe(409);
    expect((await submit(cafe, a, body)).data.id).not.toBe(r.id);
  });

  it('treats a retry with differently formatted notes as the same request', async () => {
    const a = await guest(cafe),
      key = randomUUID();
    const first = await submit(
      cafe,
      a,
      { ...cart, note: 'Birlikte', items: [{ ...item, note: 'Az buz' }] },
      key,
    );
    expect(first.status).toBe(201);
    const retry = await submit(
      cafe,
      a,
      {
        items: [
          { note: ' Az buz\r\n', quantity: 1, expectedUnitMinor: 18000, productId: 'iced-latte' },
        ],
        note: 'Birlikte ',
        policyVersion: cart.policyVersion,
        payment: 'PAY_LATER',
      },
      key,
    );
    expect(retry.status).toBe(201);
    expect(retry.data).toEqual(first.data);
    const { rows } = await owned(api, tenant, 'SELECT fingerprint FROM rounds WHERE id = $1', [
      first.data.id,
    ]);
    expect(rows[0].fingerprint).toMatch(/^v2:[a-f0-9]{64}$/);
  });

  it('answers IN_PROGRESS while another attempt holds the key, then succeeds', async () => {
    const a = await guest(cafe),
      key = randomUUID();
    const holder = new Client({ connectionString: ownerUrl });
    await holder.connect();
    try {
      await holder.query('BEGIN');
      await holder.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
        roundLockKey(await guestId(a), key),
      ]);
      const started = Date.now();
      const busy = await submit(cafe, a, cart, key);
      expect(busy.status).toBe(409);
      expect(busy.data).toEqual({ statusCode: 409, message: 'IN_PROGRESS' });
      expect(busy.headers.get('retry-after')).toBe('1');
      expect(Date.now() - started).toBeLessThan(config.database.lockTimeoutMs);
      // Another key from the same guest is not blocked.
      expect((await submit(cafe, a, cart)).status).toBe(201);
      await holder.query('ROLLBACK');
    } finally {
      await holder.end();
    }
    expect(
      (await owned(api, tenant, 'SELECT 1 FROM rounds WHERE request_key = $1', [key])).rowCount,
    ).toBe(0);
    expect((await submit(cafe, a, cart, key)).status).toBe(201);
  });

  it('accepts only one of two concurrent bodies sharing a key', async () => {
    const a = await guest(cafe),
      key = randomUUID();
    const bodies = [cart, { ...cart, items: [{ ...item, quantity: 2 }] }];
    const results = await Promise.all(bodies.map((body) => submit(cafe, a, body, key)));
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    const loser = results.find((r) => r.status === 409);
    expect(['IN_PROGRESS', 'REQUEST_KEY_REUSED']).toContain(loser?.data.message);
    const { rows } = await owned(
      api,
      tenant,
      'SELECT total_minor::int AS total FROM rounds WHERE request_key = $1',
      [key],
    );
    expect(rows).toHaveLength(1);
    const winner = results.findIndex((r) => r.status === 201);
    expect(rows[0].total).toBe(winner === 0 ? 18000 : 36000);
    const retryLoser = await submit(cafe, a, bodies[1 - winner], key);
    expect(retryLoser.data).toEqual({ statusCode: 409, message: 'REQUEST_KEY_REUSED' });
  });

  it('rolls back rows and lines if durable event delivery cannot be scheduled', async () => {
    const v = await fixture(api);
    const a = await guest(v.token),
      key = randomUUID();
    const body = await cartFor(v.token);
    const name = 'test_fail_outbox_' + v.tenant.replaceAll('-', '');
    // Fails outbox inserts for this test's tenant only, leaving every other tenant unaffected.
    await api.admin.query(
      `CREATE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN RAISE EXCEPTION 'outbox unavailable at 10.0.0.5'; END$$`,
    );
    await api.admin.query(
      `CREATE TRIGGER ${name} BEFORE INSERT ON outbox FOR EACH ROW WHEN (NEW.tenant_id = '${v.tenant}'::uuid) EXECUTE FUNCTION ${name}()`,
    );
    const before = api.logs.length;
    try {
      const failed = await submit(v.token, a, body, key);
      expect(failed.status).toBe(500);
      expect(failed.data).toEqual({ statusCode: 500, message: 'INTERNAL' });
      expect(
        (await owned(api, v.tenant, 'SELECT * FROM rounds WHERE request_key = $1', [key])).rowCount,
      ).toBe(0);
      expect((await owned(api, v.tenant, 'SELECT * FROM lines')).rowCount).toBe(0);
      const logged = api.logs.slice(before).find((l) => l.event === 'unhandled_error');
      expect(logged).toMatchObject({
        level: 'error',
        requestId: failed.headers.get('x-request-id'),
      });
      expect(JSON.stringify(logged)).toContain('outbox unavailable');
    } finally {
      await api.admin.query(`DROP TRIGGER ${name} ON outbox`);
      await api.admin.query(`DROP FUNCTION ${name}()`);
    }
    expect((await submit(v.token, a, body, key)).status).toBe(201);
    await withTenant(api.admin, v.tenant, async () => {
      expect((await api.admin.query('SELECT 1 FROM outbox')).rowCount).toBe(1);
    });
  });
});
