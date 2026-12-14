import { randomInt, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { bindMenu, putSettings, withTenant } from '@qr/database';
import { Client } from 'pg';
import { describe, expect, it } from 'vitest';
import {
  ageVisit,
  client,
  finishWork,
  fixture,
  ownerUrl,
  owned,
  setSettings,
  useApi,
  type Fixture,
} from './support.js';

const api = useApi();
const { request, menu, guest, submit, cartFor } = client(api);

const AUTO = { visit: { mode: 'AUTO' as const, idleMinutes: 30 } };

async function visitsAt(v: Fixture) {
  const { rows } = await owned(
    api,
    v.tenant,
    `SELECT id, mode, idle_minutes, closed_at, last_activity_at,
            idle_deadline(last_activity_at, idle_minutes) AS deadline
     FROM visits WHERE point_id = $1 ORDER BY opened_at`,
    [v.pointId],
  );
  return rows;
}

describe('AUTO visits', () => {
  it('start closed and open with the first scan; the menu does not report POINT_CLOSED', async () => {
    const v = await fixture(api, { settings: AUTO });
    expect(await visitsAt(v)).toEqual([]);
    expect((await menu(v.token)).ordering).toEqual({ open: true });
    await guest(v.token);
    expect(await visitsAt(v)).toEqual([
      expect.objectContaining({ mode: 'AUTO', idle_minutes: 30, closed_at: null }),
    ]);
  });

  it('let simultaneous first scans share one visit', async () => {
    const v = await fixture(api, { settings: AUTO });
    const tokens = await Promise.all(Array.from({ length: 12 }, () => guest(v.token)));
    expect(new Set(tokens).size).toBe(12);
    const visits = await visitsAt(v);
    expect(visits).toHaveLength(1);
    const { rows } = await owned(
      api,
      v.tenant,
      'SELECT DISTINCT visit_id FROM guests g JOIN visits v ON v.id = g.visit_id WHERE v.point_id = $1',
      [v.pointId],
    );
    expect(rows).toEqual([{ visit_id: visits[0].id }]);
  });

  it('end after the idle time: sessions stop working and a new visit starts empty', async () => {
    const v = await fixture(api, {
      settings: { ...AUTO, ordering: { spendLimitMinor: 20000 } },
    });
    const first = await guest(v.token);
    const cart = await cartFor(v.token);
    const round = await submit(v.token, first, cart);
    expect(round.status).toBe(201);
    // The visit is at its limit now.
    expect((await submit(v.token, first, cart)).data.message).toBe('SPEND_LIMIT');

    await ageVisit(api, v.tenant, v.pointId, 31);
    const late = await submit(v.token, first, cart);
    expect(late).toMatchObject({ status: 401, data: { message: 'SESSION_INVALID' } });
    expect((await request(v.token, 'orders/' + round.data.id, 'GET', first)).status).toBe(401);

    // Its round's ticket is not served yet: the table is neither handed to a new guest (who would
    // join the old bill) nor reopened. The guest is asked to call the staff.
    expect((await request(v.token, 'sessions', 'POST')).data).toEqual({
      statusCode: 409,
      message: 'TABLE_BUSY',
    });
    expect(await visitsAt(v)).toEqual([expect.objectContaining({ closed_at: null })]);
    await finishWork(api, v.tenant, v.pointId);
    const next = await guest(v.token);
    const visits = await visitsAt(v);
    expect(visits).toHaveLength(2);
    // The idle visit was closed at the moment it became idle, not when it was noticed.
    expect(visits[0].closed_at).toEqual(visits[0].deadline);
    expect(visits[1].closed_at).toBeNull();
    // The new group sees nothing of the old one and has its own spend limit.
    const old = await request(v.token, 'orders/' + round.data.id, 'GET', next);
    expect(old).toMatchObject({ status: 404, data: { message: 'ORDER_NOT_FOUND' } });
    expect((await submit(v.token, next, cart)).status).toBe(201);
    expect((await submit(v.token, first, cart)).status).toBe(401);
  });

  it('stay open while there is activity: a session or an order resets the idle time', async () => {
    const v = await fixture(api, { settings: AUTO });
    const a = await guest(v.token);
    const cart = await cartFor(v.token);
    await ageVisit(api, v.tenant, v.pointId, 20);
    expect((await submit(v.token, a, cart)).status).toBe(201);
    await ageVisit(api, v.tenant, v.pointId, 20);
    await guest(v.token);
    await ageVisit(api, v.tenant, v.pointId, 20);
    expect((await submit(v.token, a, cart)).status).toBe(201);
    expect(await visitsAt(v)).toHaveLength(1);
  });

  it('keep the idle time they opened with when the setting changes', async () => {
    const v = await fixture(api, { settings: AUTO });
    const a = await guest(v.token);
    await setSettings(
      api,
      { tenantId: v.tenant, level: 'TENANT', scopeId: v.tenant },
      {
        payment: { methods: ['PAY_LATER'] },
        visit: { mode: 'AUTO', idleMinutes: 120 },
      },
    );
    await ageVisit(api, v.tenant, v.pointId, 31);
    expect((await submit(v.token, a, await cartFor(v.token))).status).toBe(401);
    await guest(v.token);
    const visits = await visitsAt(v);
    expect(visits.map((x) => x.idle_minutes)).toEqual([30, 120]);
  });

  it('do not open at a point archived while the first scan is under way', async () => {
    const v = await fixture(api, { settings: AUTO });
    const writer = new Client({ connectionString: ownerUrl });
    await writer.connect();
    try {
      await writer.query('BEGIN');
      await writer.query("SELECT set_config('qr.tenant', $1, true)", [v.tenant]);
      await writer.query('UPDATE service_points SET archived_at = now() WHERE id = $1', [
        v.pointId,
      ]);
      const { rows } = await writer.query<{ xid: string }>(
        'SELECT pg_current_xact_id()::text AS xid',
      );
      // The scan reads the point before the archive commits, then waits for it at the visit.
      const scan = request(v.token, 'sessions', 'POST');
      let waits = false;
      for (let i = 0; i < 100 && !waits; i++) {
        const lock = await api.admin.query(
          `SELECT 1 FROM pg_locks
           WHERE locktype = 'transactionid' AND transactionid::text = $1 AND NOT granted`,
          [rows[0]?.xid],
        );
        waits = (lock.rowCount ?? 0) > 0;
        if (!waits) await delay(20);
      }
      expect(waits).toBe(true);
      await writer.query('COMMIT');
      expect(await scan).toMatchObject({ status: 404, data: { message: 'UNKNOWN_POINT' } });
    } finally {
      await writer.end();
    }
    expect(await visitsAt(v)).toEqual([]);
  });
});

describe('visit mode changes', () => {
  // docs/veri-modeli.md: an open visit runs under the mode it opened with until it closes; only
  // the next visit follows the new setting.
  const setMode = (v: Fixture, visit: { mode: 'AUTO'; idleMinutes: number } | { mode: 'STAFF' }) =>
    setSettings(
      api,
      { tenantId: v.tenant, level: 'TENANT', scopeId: v.tenant },
      { payment: { methods: ['PAY_LATER'] }, visit },
    );

  it('AUTO to STAFF: the open AUTO visit keeps admitting guests until it goes idle', async () => {
    const v = await fixture(api, { settings: AUTO });
    const a = await guest(v.token);
    await setMode(v, { mode: 'STAFF' });
    expect((await menu(v.token)).settings.visit).toMatchObject({ mode: 'STAFF' });
    const b = await guest(v.token);
    expect((await menu(v.token)).ordering).toEqual({ open: true });
    for (const session of [a, b])
      expect((await submit(v.token, session, await cartFor(v.token))).status).toBe(201);
    expect(await visitsAt(v)).toEqual([
      expect.objectContaining({ mode: 'AUTO', idle_minutes: 30, closed_at: null }),
    ]);
    await finishWork(api, v.tenant, v.pointId);
    await ageVisit(api, v.tenant, v.pointId, 31);
    expect((await request(v.token, 'sessions', 'POST')).data).toEqual({
      statusCode: 409,
      message: 'POINT_CLOSED',
    });
    expect((await menu(v.token)).ordering).toEqual({ open: false, reason: 'POINT_CLOSED' });
    // No new visit was opened; the idle one is left for the cleanup job to close.
    expect(await visitsAt(v)).toEqual([expect.objectContaining({ mode: 'AUTO' })]);
  });

  it('STAFF to AUTO: the staff visit runs on without an idle end; the next one is AUTO', async () => {
    const v = await fixture(api);
    const a = await guest(v.token);
    await setMode(v, { mode: 'AUTO', idleMinutes: 30 });
    const b = await guest(v.token);
    await ageVisit(api, v.tenant, v.pointId, 120);
    expect((await submit(v.token, b, await cartFor(v.token))).status).toBe(201);
    expect(await visitsAt(v)).toEqual([
      expect.objectContaining({ mode: 'STAFF', idle_minutes: null, closed_at: null }),
    ]);
    await finishWork(api, v.tenant, v.pointId);
    await owned(
      api,
      v.tenant,
      'UPDATE visits SET closed_at = greatest(now(), last_activity_at) WHERE point_id = $1',
      [v.pointId],
    );
    expect((await submit(v.token, a, await cartFor(v.token))).status).toBe(401);
    await guest(v.token);
    expect((await visitsAt(v)).map((x) => [x.mode, x.idle_minutes])).toEqual([
      ['STAFF', null],
      ['AUTO', 30],
    ]);
  });
});

describe('STAFF and STAY visits', () => {
  it.each(['STAFF', 'STAY'] as const)('%s points never open a visit themselves', async (mode) => {
    const v = await fixture(api, { settings: { visit: { mode } } });
    expect(await visitsAt(v)).toEqual([
      expect.objectContaining({ mode, idle_minutes: null, closed_at: null }),
    ]);
    const a = await guest(v.token);
    await owned(
      api,
      v.tenant,
      'UPDATE visits SET closed_at = greatest(now(), last_activity_at) WHERE point_id = $1',
      [v.pointId],
    );
    expect((await submit(v.token, a, await cartFor(v.token))).status).toBe(401);
    expect((await menu(v.token)).ordering).toEqual({ open: false, reason: 'POINT_CLOSED' });
    expect((await request(v.token, 'sessions', 'POST')).data).toEqual({
      statusCode: 409,
      message: 'POINT_CLOSED',
    });
    expect(await visitsAt(v)).toHaveLength(1);
  });

  it('never expire by idle time', async () => {
    const v = await fixture(api);
    const a = await guest(v.token);
    await ageVisit(api, v.tenant, v.pointId, 24 * 60);
    expect((await submit(v.token, a, await cartFor(v.token))).status).toBe(201);
  });
});

describe('concurrency', () => {
  it('lets exactly floor(limit / price) of many simultaneous rounds through the spend limit', async () => {
    const price = 18000;
    const limit = 50000;
    const v = await fixture(api, { settings: { ...AUTO, ordering: { spendLimitMinor: limit } } });
    const cart = await cartFor(v.token);
    const guests = await Promise.all(Array.from({ length: 10 }, () => guest(v.token)));
    const results = await Promise.all(guests.map((g) => submit(v.token, g, cart)));
    const created = results.filter((r) => r.status === 201);
    expect(created).toHaveLength(Math.floor(limit / price));
    expect(results.filter((r) => r.status !== 201).map((r) => r.data.message)).toEqual(
      Array(10 - created.length).fill('SPEND_LIMIT'),
    );
    const { rows } = await owned(
      api,
      v.tenant,
      'SELECT sum(total_minor)::int AS total FROM rounds',
    );
    expect(rows[0].total).toBe(created.length * price);
  });

  it('never mixes settings: a racing change yields the old snapshot or POLICY_CHANGED', async () => {
    const v = await fixture(api, { settings: { ordering: { spendLimitMinor: 900000 } } });
    const cart = await cartFor(v.token);
    const a = await guest(v.token);
    const area = { tenantId: v.tenant, level: 'AREA' as const, scopeId: v.areaId };

    // A writer holding its locks does not block orders, and they use the committed snapshot.
    const writer = new Client({ connectionString: ownerUrl });
    await writer.connect();
    try {
      await writer.query('BEGIN');
      await writer.query("SELECT set_config('qr.tenant', $1, true)", [v.tenant]);
      await putSettings(writer, area, { ordering: { spendLimitMinor: 800000 } });
      const during = await submit(v.token, a, cart);
      expect(during.status).toBe(201);
      await writer.query('COMMIT');
    } finally {
      await writer.end();
    }
    const after = await submit(v.token, a, cart);
    expect(after.data).toEqual({ statusCode: 409, message: 'POLICY_CHANGED' });

    // Many orders racing many changes: every accepted round carries exactly the version the
    // guest confirmed and the settings of that version.
    let fresh = await cartFor(v.token);
    const versions = new Map<string, number>([[fresh.policyVersion, 800000]]);
    for (let i = 0; i < 6; i++) {
      const limitMinor = 700000 - i * 10000;
      const change = setSettings(api, area, { ordering: { spendLimitMinor: limitMinor } });
      const orders = await Promise.all(
        Array.from({ length: 4 }, async () => submit(v.token, await guest(v.token), fresh)),
      );
      await change;
      for (const r of orders)
        expect(r.status === 201 || r.data.message === 'POLICY_CHANGED').toBe(true);
      fresh = await cartFor(v.token);
      versions.set(fresh.policyVersion, limitMinor);
    }
    const { rows } = await owned(
      api,
      v.tenant,
      `SELECT settings_version AS version, (settings -> 'ordering' ->> 'spendLimitMinor')::int AS limit
       FROM rounds ORDER BY created_at, id`,
    );
    for (const row of rows.slice(1)) expect(versions.get(row.version)).toBe(row.limit);
    expect(rows[0]).toEqual({ version: cart.policyVersion, limit: 900000 });
  });

  it('keeps one snapshot of settings and menu while every level changes during the order', async () => {
    const v = await fixture(api, {
      settings: { ordering: { spendLimitMinor: 900000, notes: true } },
      methods: ['PAY_LATER', 'ONLINE'],
    });
    const cart = await cartFor(v.token);
    const levels = [
      {
        level: 'BRANCH' as const,
        scopeId: v.branchId,
        document: { ordering: { spendLimitMinor: 800000 } },
      },
      { level: 'AREA' as const, scopeId: v.areaId, document: { ordering: { notes: false } } },
      {
        level: 'POINT' as const,
        scopeId: v.pointId,
        document: { payment: { methods: ['PAY_LATER' as const] } },
      },
    ];
    const other = randomUUID();
    await owned(api, v.tenant, 'INSERT INTO menus (tenant_id, id, name) VALUES ($1, $2, $3)', [
      v.tenant,
      other,
      'Yeni',
    ]);

    // A barrier inside the order, after it read point, settings and menu in one statement:
    // touching the visit waits for an advisory lock this test holds. Only this tenant's visits.
    const key = randomInt(1, 2 ** 31 - 1);
    const gate = new Client({ connectionString: ownerUrl });
    await gate.connect();
    const barrier = 'order_barrier_' + key;
    try {
      await gate.query(`CREATE FUNCTION ${barrier}() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN PERFORM pg_advisory_xact_lock_shared(${key}); RETURN NEW; END $$`);
      await gate.query(
        `CREATE TRIGGER ${barrier} BEFORE UPDATE ON visits FOR EACH ROW
         WHEN (NEW.tenant_id = '${v.tenant}'::uuid) EXECUTE FUNCTION ${barrier}()`,
      );
      const paused = async (basket: typeof cart, run: () => Promise<void>) => {
        // Session first: opening one touches the visit too, and must not wait at the barrier.
        const session = await guest(v.token);
        await gate.query('SELECT pg_advisory_lock($1)', [key]);
        const order = submit(v.token, session, basket);
        // Proven overlap: the order is waiting at the barrier before anything changes.
        for (let waited = 0; ; waited += 10) {
          const { rows } = await gate.query<{ n: number }>(
            `SELECT count(*)::int AS n FROM pg_locks
             WHERE locktype = 'advisory' AND NOT granted AND classid = 0 AND objid = $1`,
            [key],
          );
          if (rows[0]?.n === 1) break;
          if (waited > 5000) throw new Error('the order never reached the barrier');
          await delay(10);
        }
        await run();
        await gate.query('SELECT pg_advisory_unlock($1)', [key]);
        return order;
      };
      const changed = await paused(cart, async () => {
        for (const { level, scopeId, document } of levels)
          await setSettings(api, { tenantId: v.tenant, level, scopeId }, document);
      });
      expect(changed.status).toBe(201);
      const { rows } = await owned(
        api,
        v.tenant,
        `SELECT settings_version AS version, settings, menu_id FROM rounds WHERE id = $1`,
        [changed.data.id],
      );
      expect(rows[0].version).toBe(cart.policyVersion);
      expect(rows[0].menu_id).toBe(v.menuId);
      expect(rows[0].settings.ordering).toMatchObject({ spendLimitMinor: 900000, notes: true });
      expect([...rows[0].settings.payment.methods].sort()).toEqual(['ONLINE', 'PAY_LATER']);

      // A menu rebound while the order waits: the database refuses the stale menu.
      const fresh = await cartFor(v.token);
      expect(fresh.policyVersion).not.toBe(cart.policyVersion);
      const count = async () =>
        (await owned(api, v.tenant, 'SELECT count(*)::int AS n FROM rounds')).rows[0].n as number;
      const roundsBefore = await count();
      const rebound = await paused(fresh, async () => {
        await withTenant(api.admin, v.tenant, () =>
          bindMenu(api.admin, v.tenant, 'POINT', v.pointId, other),
        );
      });
      expect(rebound.data).toEqual({ statusCode: 409, message: 'POLICY_CHANGED' });
      expect(await count()).toBe(roundsBefore);
    } finally {
      await gate.query('SELECT pg_advisory_unlock_all()');
      await gate.query(`DROP TRIGGER IF EXISTS ${barrier} ON visits`);
      await gate.query(`DROP FUNCTION IF EXISTS ${barrier}()`);
      await gate.end();
    }
  });
});
