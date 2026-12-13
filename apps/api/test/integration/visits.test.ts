import { putSettings } from '@qr/database';
import { Client } from 'pg';
import { describe, expect, it } from 'vitest';
import {
  ageVisit,
  client,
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
});
