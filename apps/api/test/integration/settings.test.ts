import { withTenant } from '@qr/database';
import { describe, expect, it } from 'vitest';
import { client, fixture, owned, setSettings, useApi, type Fixture } from './support.js';

const api = useApi();
const { request, menu, guest, submit, cartFor } = client(api);

const at = (v: Fixture, level: 'TENANT' | 'BRANCH' | 'AREA' | 'POINT') => ({
  tenantId: v.tenant,
  level,
  scopeId: { TENANT: v.tenant, BRANCH: v.branchId, AREA: v.areaId, POINT: v.pointId }[level],
});

/** Menu readable, ordering closed with `reason`, sessions refused with the same reason. */
async function expectClosed(v: Fixture, reason: string) {
  const m = await menu(v.token);
  expect(m.ordering).toEqual({ open: false, reason });
  expect(m.settings.payment.methods).toEqual([]);
  expect(m.sections[0]?.items).toHaveLength(1);
  const session = await request(v.token, 'sessions', 'POST');
  expect(session.status).toBe(409);
  expect(session.data).toEqual({
    statusCode: 409,
    message: 'ORDERING_CLOSED',
    details: { reason },
  });
}

describe('resolved settings', () => {
  it('narrows payment methods level by level and never past the tenant capabilities', async () => {
    const v = await fixture(api, { methods: ['ONLINE', 'PAY_LATER', 'ROOM_CHARGE'] });
    const methods = async () => (await menu(v.token)).settings.payment.methods;
    expect(await methods()).toEqual(['ONLINE', 'PAY_LATER', 'ROOM_CHARGE']);
    await setSettings(api, at(v, 'BRANCH'), { payment: { methods: ['ROOM_CHARGE', 'ONLINE'] } });
    expect(await methods()).toEqual(['ROOM_CHARGE', 'ONLINE']);
    await setSettings(api, at(v, 'POINT'), { payment: { methods: ['ONLINE'] } });
    expect(await methods()).toEqual(['ONLINE']);
    await expect(
      setSettings(api, at(v, 'AREA'), { payment: { methods: ['PAY_LATER'] } }),
    ).rejects.toThrow(/WIDENS_PARENT/);
    await owned(api, v.tenant, "UPDATE tenants SET payment_capabilities = '{PAY_LATER}'");
    await expectClosed(v, 'NO_PAYMENT_METHOD');
  });

  it('changes the version whenever any contributing document or capability changes', async () => {
    const v = await fixture(api, { methods: ['ONLINE', 'PAY_LATER'] });
    const versions = [(await menu(v.token)).settings.version];
    const step = async (change: () => Promise<unknown>) => {
      await change();
      versions.push((await menu(v.token)).settings.version);
    };
    await step(() => setSettings(api, at(v, 'AREA'), { ordering: { notes: true } }));
    await step(() =>
      setSettings(api, at(v, 'AREA'), { ordering: { notes: true }, service: { callWaiter: true } }),
    );
    await step(() => setSettings(api, at(v, 'POINT'), {}));
    await step(() =>
      owned(api, v.tenant, "UPDATE tenants SET payment_capabilities = '{ONLINE,PAY_LATER}'"),
    );
    await step(() =>
      owned(
        api,
        v.tenant,
        "UPDATE tenants SET payment_capabilities = '{ONLINE,PAY_LATER,ROOM_CHARGE}'",
      ),
    );
    expect(new Set(versions).size).toBe(5);
    // Same content as before → same version: it identifies content, not edits.
    expect(versions[5]).toBe(versions[3]);
    expect(versions.every((x) => /^[a-f0-9]{32}$/.test(x))).toBe(true);
  });

  it('keeps the menu readable but closes ordering, with the reason, when disabled', async () => {
    const v = await fixture(api);
    const a = await guest(v.token);
    const cart = await cartFor(v.token);
    await setSettings(api, at(v, 'AREA'), { ordering: { enabled: false } });
    await expectClosed(v, 'ORDERING_DISABLED');
    const fresh = { ...cart, policyVersion: (await menu(v.token)).settings.version };
    const order = await submit(v.token, a, fresh);
    expect(order.data).toEqual({
      statusCode: 409,
      message: 'ORDERING_CLOSED',
      details: { reason: 'ORDERING_DISABLED' },
    });
  });

  it('closes ordering outside service hours in the branch time zone', async () => {
    const v = await fixture(api);
    const now = new Date();
    const local = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Europe/Istanbul',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .format(now)
      .split(':')
      .map(Number) as [number, number];
    const minute = local[0] * 60 + local[1];
    const hhmm = (m: number) =>
      `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
    const all = [1, 2, 3, 4, 5, 6, 7] as const;
    // A window that ended an hour ago and opens again in an hour (overnight when needed).
    await setSettings(api, at(v, 'BRANCH'), {
      ordering: {
        serviceHours: [
          { days: [...all], open: hhmm((minute + 60) % 1440), close: hhmm((minute + 1380) % 1440) },
        ],
      },
    });
    await expectClosed(v, 'OUTSIDE_SERVICE_HOURS');
    await setSettings(api, at(v, 'BRANCH'), {
      ordering: { serviceHours: [{ days: [...all], open: '00:00', close: '24:00' }] },
    });
    expect((await menu(v.token)).ordering).toEqual({ open: true });
  });

  it('closes ordering when no menu is bound or a stored document is invalid', async () => {
    const v = await fixture(api);
    await owned(api, v.tenant, 'DELETE FROM menu_bindings');
    const m = await menu(v.token);
    expect(m.ordering).toEqual({ open: false, reason: 'NO_MENU' });
    expect(m.sections).toEqual([]);
    const w = await fixture(api);
    // Written past the validator, as a corrupted or future-format document would be.
    await owned(api, w.tenant, 'UPDATE settings SET document = \'{"ordering":{"enabled":"yes"}}\'');
    await expectClosed(w, 'SETTINGS_INVALID');
  });

  it('enforces disabled notes and the visit spend limit', async () => {
    const v = await fixture(api, {
      settings: { ordering: { notes: false, spendLimitMinor: 40000 } },
    });
    const s = await menu(v.token);
    expect(s.settings.ordering).toEqual({
      notes: false,
      staffApproval: false,
      spendLimitMinor: 40000,
    });
    const [a, b] = [await guest(v.token), await guest(v.token)];
    const cart = await cartFor(v.token);
    const noted = await submit(v.token, a, { ...cart, note: 'Lütfen' });
    expect(noted.data).toEqual({ statusCode: 422, message: 'NOTES_DISABLED' });
    expect(
      (await submit(v.token, a, { ...cart, items: [{ ...cart.items[0], quantity: 2 }] })).status,
    ).toBe(201);
    // The limit covers the whole visit, whichever guest orders.
    const over = await submit(v.token, b, cart);
    expect(over.data).toEqual({ statusCode: 422, message: 'SPEND_LIMIT' });
    await withTenant(api.admin, v.tenant, async () => {
      const { rows } = await api.admin.query('SELECT sum(total_minor)::int AS total FROM rounds');
      expect(rows[0].total).toBe(36000);
    });
  });

  it('snapshots the point, menu, currency and resolved settings on the round, not on the receipt', async () => {
    const v = await fixture(api, {
      settings: { ordering: { staffApproval: true }, visit: { mode: 'STAY' } },
    });
    const cart = await cartFor(v.token);
    const r = await submit(v.token, await guest(v.token), cart);
    expect(r.status).toBe(201);
    expect(Object.keys(r.data).sort()).toEqual(
      ['createdAt', 'currency', 'id', 'items', 'method', 'note', 'state', 'totalMinor'].sort(),
    );
    expect(r.data).toMatchObject({ method: 'PAY_LATER', currency: 'TRY', totalMinor: 18000 });
    const { rows } = await owned(
      api,
      v.tenant,
      `SELECT branch_id, area_id, point_id, point_label, menu_id, currency, payment_method,
              settings_version, settings
       FROM rounds WHERE id = $1`,
      [r.data.id],
    );
    expect(rows[0]).toEqual({
      branch_id: v.branchId,
      area_id: v.areaId,
      point_id: v.pointId,
      point_label: 'Masa',
      menu_id: v.menuId,
      currency: 'TRY',
      payment_method: 'PAY_LATER',
      settings_version: cart.policyVersion,
      settings: expect.objectContaining({
        ordering: expect.objectContaining({ staffApproval: true }),
        visit: { mode: 'STAY', idleMinutes: 90 },
        payment: { methods: ['PAY_LATER'] },
      }),
    });
    // A later rename of the point does not rewrite history.
    await owned(api, v.tenant, `UPDATE service_points SET label = '{"tr": "Yeni"}' WHERE id = $1`, [
      v.pointId,
    ]);
    const again = await owned(api, v.tenant, 'SELECT point_label FROM rounds WHERE id = $1', [
      r.data.id,
    ]);
    expect(again.rows[0].point_label).toBe('Masa');
  });

  it('applies the lowest spend limit and ANDs ordering.enabled across levels', async () => {
    const v = await fixture(api, { settings: { ordering: { spendLimitMinor: 30000 } } });
    // Written past the validator, as an older document might be: the area tries to raise the
    // limit and to re-open ordering the branch closed. Neither takes effect.
    await owned(
      api,
      v.tenant,
      `INSERT INTO settings (tenant_id, scope_type, scope_id, document)
       VALUES ($1, 'AREA', $2, '{"ordering":{"spendLimitMinor":90000,"enabled":true}}')`,
      [v.tenant, v.areaId],
    );
    expect((await menu(v.token)).settings.ordering.spendLimitMinor).toBe(30000);
    await setSettings(api, at(v, 'BRANCH'), { ordering: { enabled: false } });
    await expectClosed(v, 'ORDERING_DISABLED');
  });

  it('closes ordering with a reason and logs an error for a stored invalid time zone', async () => {
    const v = await fixture(api);
    await owned(api, v.tenant, "UPDATE branches SET time_zone = 'Mars/Olympus' WHERE id = $1", [
      v.branchId,
    ]);
    await expectClosed(v, 'TIME_ZONE_INVALID');
    const r = await request(v.token, 'sessions', 'POST');
    expect(r.status).toBe(409);
    expect(r.data).toEqual({
      statusCode: 409,
      message: 'ORDERING_CLOSED',
      details: { reason: 'TIME_ZONE_INVALID' },
    });
    expect(api.logs).toContainEqual(
      expect.objectContaining({ level: 'error', event: 'invalid_time_zone', branchId: v.branchId }),
    );
  });
});
