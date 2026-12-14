import { randomUUID } from 'node:crypto';
import { withTenant } from '@qr/database';
import { Client } from 'pg';
import { beforeAll, describe, expect, it } from 'vitest';
import { roundLockKey } from '../../src/orders.js';
import {
  ageVisit,
  finishWork,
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
const { guest, submit, cartFor, request } = client(api);
const AUTO = { visit: { mode: 'AUTO' as const, idleMinutes: 30 } };
const cafe = tokenOf('salon-12');
const tenant = tenantOf('salon-12');
const item = { productId: 'iced-latte', expectedUnitMinor: 18000, quantity: 1 };
let cart: Awaited<ReturnType<typeof cartFor>>;
beforeAll(async () => {
  cart = await cartFor(cafe);
});

/** The visit a guest session belongs to: request keys and their locks are scoped to it. */
async function visitOf(token: string, tenantId = tenant): Promise<string> {
  const { rows } = await owned(api, tenantId, 'SELECT visit_id FROM guests WHERE token_hash = $1', [
    sha(token),
  ]);
  return rows[0].visit_id;
}

/** Holds the advisory lock of `key` in `visit` until `release` is called, as an attempt would. */
async function holdKey(visit: string, key: string) {
  const holder = new Client({ connectionString: ownerUrl });
  await holder.connect();
  await holder.query('BEGIN');
  await holder.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
    roundLockKey(visit, key),
  ]);
  return async () => {
    await holder.query('ROLLBACK');
    await holder.end();
  };
}

async function countFor(tenantId: string, key: string) {
  const { rows } = await owned(
    api,
    tenantId,
    `SELECT (SELECT count(*)::int FROM rounds WHERE request_key = $1) AS rounds,
            (SELECT count(*)::int FROM outbox o JOIN rounds r ON r.id = o.round_id
             WHERE r.request_key = $1 AND o.event_type = 'ROUND_SUBMITTED') AS events`,
    [key],
  );
  return rows[0];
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
      (
        await owned(
          api,
          tenant,
          "SELECT * FROM outbox WHERE round_id = $1 AND event_type = 'ROUND_SUBMITTED'",
          [r.id],
        )
      ).rowCount,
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
        currency: 'TRY',
        payment: 'PAY_LATER',
      },
      key,
    );
    expect(retry.status).toBe(201);
    expect(retry.data).toEqual(first.data);
    const { rows } = await owned(api, tenant, 'SELECT fingerprint FROM rounds WHERE id = $1', [
      first.data.id,
    ]);
    expect(rows[0].fingerprint).toMatch(/^v4:[a-f0-9]{64}$/);
  });

  it('answers IN_PROGRESS while another attempt holds the key, then succeeds', async () => {
    const a = await guest(cafe),
      key = randomUUID();
    const release = await holdKey(await visitOf(a), key);
    try {
      const started = Date.now();
      const busy = await submit(cafe, a, cart, key);
      expect(busy.status).toBe(409);
      expect(busy.data).toEqual({ statusCode: 409, message: 'IN_PROGRESS' });
      expect(busy.headers.get('retry-after')).toBe('1');
      expect(Date.now() - started).toBeLessThan(config.database.lockTimeoutMs);
      // Another key from the same guest is not blocked.
      expect((await submit(cafe, a, cart)).status).toBe(201);
    } finally {
      await release();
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
      // Submitted, and accepted at commit: these tenants ask for no staff approval
      // (release_round, 0009_operations.sql).
      expect(
        (await api.admin.query('SELECT event_type FROM outbox ORDER BY event_type')).rows,
      ).toEqual([{ event_type: 'ROUND_ACCEPTED' }, { event_type: 'ROUND_SUBMITTED' }]);
    });
  });
  it('replays one key across the sessions of one visit: one round, one event, one receipt', async () => {
    // Two tabs holding a copy of one draft open two sessions of the same visit (docs/api.md).
    const v = await fixture(api, { settings: AUTO });
    const [a, b] = await Promise.all([guest(v.token), guest(v.token)]);
    expect(await visitOf(b, v.tenant)).toBe(await visitOf(a, v.tenant));
    const body = { ...(await cartFor(v.token)), note: 'Tek taslak' };
    const key = randomUUID();
    const first = await submit(v.token, a, body, key);
    expect(first.status).toBe(201);
    const replay = await submit(v.token, b, body, key);
    expect(replay.status).toBe(201);
    expect(replay.data).toEqual(first.data);
    expect(await countFor(v.tenant, key)).toEqual({ rounds: 1, events: 1 });
    // The key is the draft's: other content under it is refused, whoever sends it.
    expect((await submit(v.token, b, { ...body, note: 'Başka' }, key)).data).toEqual({
      statusCode: 409,
      message: 'REQUEST_KEY_REUSED',
    });
    // Reading a round by id stays with the session that placed it.
    expect((await request(v.token, 'orders/' + first.data.id, 'GET', b)).data).toEqual({
      statusCode: 404,
      message: 'ORDER_NOT_FOUND',
    });
    expect((await request(v.token, 'orders/' + first.data.id, 'GET', a)).data).toEqual(first.data);
    // Same content under another key is another order: two guests, or the same coffee again.
    const again = await submit(v.token, b, body);
    expect(again.status).toBe(201);
    expect(again.data.id).not.toBe(first.data.id);
    const { rows } = await owned(api, v.tenant, 'SELECT guest_id FROM rounds ORDER BY created_at');
    expect(rows).toHaveLength(2);
  });

  it('compares a replay under the version of the stored fingerprint, never guessing an unknown one', async () => {
    const v = await fixture(api, { settings: AUTO });
    const a = await guest(v.token);
    const body = { ...(await cartFor(v.token)), note: 'Sürüm' };
    const key = randomUUID();
    const first = await submit(v.token, a, body, key);
    expect(first.status).toBe(201);
    const { rows } = await owned(api, v.tenant, 'SELECT fingerprint FROM rounds WHERE id = $1', [
      first.data.id,
    ]);
    expect(rows[0].fingerprint).toMatch(/^v4:[a-f0-9]{64}$/);
    // A round written by a server that knew another version (rolled back since): neither the
    // same order (another order's receipt) nor a different one (the client would send again).
    // A recorded round is immutable but for its state (round_transition, 0009_operations.sql),
    // so the forgery lifts that trigger for its own transaction only.
    await withTenant(api.admin, v.tenant, async () => {
      await api.admin.query('ALTER TABLE rounds DISABLE TRIGGER transition');
      await api.admin.query("UPDATE rounds SET fingerprint = 'v9:' || fingerprint WHERE id = $1", [
        first.data.id,
      ]);
      // The update queued its feed row (assign_seq); ALTER TABLE needs the queue empty.
      await api.admin.query('SET CONSTRAINTS ALL IMMEDIATE');
      await api.admin.query('ALTER TABLE rounds ENABLE TRIGGER transition');
    });
    const internal = { status: 500, data: { statusCode: 500, message: 'INTERNAL' } };
    expect(await submit(v.token, a, body, key)).toMatchObject(internal);
    expect(await submit(v.token, a, { ...body, note: 'Başka' }, key)).toMatchObject(internal);
    expect(await countFor(v.tenant, key)).toEqual({ rounds: 1, events: 1 });
  });

  it('converges simultaneous first attempts from two sessions of one visit', async () => {
    const v = await fixture(api, { settings: AUTO });
    const [a, b] = await Promise.all([guest(v.token), guest(v.token)]);
    const body = await cartFor(v.token);
    const key = randomUUID();
    const sessions = Array.from({ length: 12 }, (_, i) => (i % 2 ? a : b));
    const responses = await Promise.all(sessions.map((s) => submit(v.token, s, body, key)));
    for (const r of responses)
      if (r.status !== 201) expect(r.data).toEqual({ statusCode: 409, message: 'IN_PROGRESS' });
    const settled = [];
    for (const [i, r] of responses.entries())
      settled.push(r.status === 201 ? r : await submit(v.token, sessions[i]!, body, key));
    expect(settled.map((r) => r.status)).toEqual(sessions.map(() => 201));
    expect(new Set(settled.map((r) => r.data.id)).size).toBe(1);
    expect(await countFor(v.tenant, key)).toEqual({ rounds: 1, events: 1 });
  });

  it('scopes a key to its visit and tenant: a later visit or another tenant starts afresh', async () => {
    const v = await fixture(api, { settings: AUTO });
    const w = await fixture(api, { settings: AUTO });
    const a = await guest(v.token);
    const key = randomUUID();
    const body = await cartFor(v.token);
    const first = await submit(v.token, a, body, key);
    expect(first.status).toBe(201);
    // The first visit ends (its work done); the session can still learn what it ordered.
    await finishWork(api, v.tenant, v.pointId);
    await ageVisit(api, v.tenant, v.pointId, 31);
    // A replay answers the round as it is now (served meanwhile: COMPLETED).
    expect((await submit(v.token, a, body, key)).data).toEqual({
      ...first.data,
      state: 'COMPLETED',
    });
    const later = await guest(v.token);
    expect(await visitOf(later, v.tenant)).not.toBe(await visitOf(a, v.tenant));
    const fresh = await submit(v.token, later, body, key);
    expect(fresh.status).toBe(201);
    expect(fresh.data.id).not.toBe(first.data.id);
    const elsewhere = await submit(w.token, await guest(w.token), await cartFor(w.token), key);
    expect(elsewhere.status).toBe(201);
    expect(elsewhere.data.id).not.toBe(first.data.id);
    expect(await countFor(v.tenant, key)).toEqual({ rounds: 2, events: 2 });
    expect(await countFor(w.tenant, key)).toEqual({ rounds: 1, events: 1 });
  });

  it('normalises the key: both spellings share one lock, one round and one receipt', async () => {
    const v = await fixture(api, { settings: AUTO });
    const a = await guest(v.token);
    const body = await cartFor(v.token);
    const key = 'e5cc8981-ce85-4568-ad31-df7c1cfb69cb';
    const upper = key.toUpperCase();
    const busy = { statusCode: 409, message: 'IN_PROGRESS' };
    // An attempt with the key is in flight: both spellings are told to come back.
    const release = await holdKey(await visitOf(a, v.tenant), key);
    try {
      expect((await submit(v.token, a, body, key)).data).toEqual(busy);
      expect((await submit(v.token, a, body, upper)).data).toEqual(busy);
    } finally {
      await release();
    }
    const placed = await submit(v.token, a, body, upper);
    expect(placed.status).toBe(201);
    expect((await submit(v.token, a, body, key)).data).toEqual(placed.data);
    expect((await submit(v.token, a, body, upper)).data).toEqual(placed.data);
    const { rows } = await owned(api, v.tenant, 'SELECT request_key::text AS key FROM rounds');
    expect(rows).toEqual([{ key }]);
    // Racing spellings converge as well: one round, never a duplicate-key failure.
    const racing = randomUUID();
    const results = await Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        submit(v.token, a, body, i % 2 ? racing : racing.toUpperCase()),
      ),
    );
    for (const r of results) expect([201, 409]).toContain(r.status);
    expect(await countFor(v.tenant, racing)).toEqual({ rounds: 1, events: 1 });
  });
});
