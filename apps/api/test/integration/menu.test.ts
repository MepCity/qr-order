import { randomUUID } from 'node:crypto';
import { createQrLink, hashQrToken, revokeQrLink, withTenant } from '@qr/database';
import { atasehirCatalog, luwi } from '@qr/sample-data';
import { describe, expect, it } from 'vitest';
import { Database } from '../../src/database.js';
import {
  client,
  config,
  fixture,
  owned,
  seed,
  sha,
  tenantOf,
  tokenOf,
  useApi,
  withRuntime,
} from './support.js';

const api = useApi();
const { request, menu, guest, submit, cartFor } = client(api);
const [cafe, room, garden, kadikoy, other] = [
  'salon-12',
  'oda-204',
  'bahce-7',
  'kadikoy-5',
  'diger-1',
].map(tokenOf) as [string, string, string, string, string];

type Section = {
  id: string;
  name: string;
  items: { id: string; name: string; priceMinor: number; available: boolean }[];
};
const itemsOf = (m: { sections: Section[] }) => m.sections.flatMap((s) => s.items);
const unknownBody = { statusCode: 404, message: 'UNKNOWN_POINT' };

describe('menu', () => {
  it('serves every Ataşehir section and item in order with branch, brand and settings', async () => {
    const a = await menu(cafe);
    expect(a).toMatchObject({
      mode: 'DEMO',
      brand: { name: 'Luwi House Coffee', theme: 'luwi' },
      branch: { name: 'Ataşehir' },
      point: { label: 'Salon • Masa 12', kind: 'TABLE' },
      currency: 'TRY',
      timeZone: 'Europe/Istanbul',
      locale: 'tr',
      locales: ['tr', 'en'],
      defaultLocale: 'tr',
      ordering: { open: true },
      settings: { payment: { methods: ['PAY_LATER'] }, ordering: { notes: true } },
    });
    expect(a.settings.version).toMatch(/^[a-f0-9]{32}$/);
    expect(a.sections).toHaveLength(20);
    expect(a.sections.slice(0, 3).map((s: Section) => s.id)).toEqual([
      'sicak-kahveler',
      'soguk-kahveler',
      'tatlilar',
    ]);
    const items = itemsOf(a);
    expect(items).toHaveLength(147);
    for (const item of atasehirCatalog.items)
      expect(items).toContainEqual(
        expect.objectContaining({ id: item.id, name: item.name, priceMinor: item.priceMinor }),
      );
    const kampanyalar = a.sections.find((s: Section) => s.id === 'kampanyalar');
    expect(kampanyalar.items.map((i: { id: string }) => i.id)).toEqual(
      atasehirCatalog.items.filter((i) => i.categoryId === 'kampanyalar').map((i) => i.id),
    );
    // The set menus take their drink as an option now: every item is orderable.
    expect(items.filter((i) => !i.available)).toEqual([]);
  });

  it('keeps branch payment settings and the second tenant apart', async () => {
    expect((await menu(room)).settings.payment.methods).toEqual(['ONLINE', 'ROOM_CHARGE']);
    expect((await menu(garden)).settings.payment.methods).toEqual(['ONLINE']);
    const b = await menu(other);
    expect(b.brand).toEqual({ name: 'Örnek Kahve', theme: 'default' });
    expect(itemsOf(b)).toEqual([
      {
        id: 'iced-latte',
        name: 'Iced Latte',
        priceMinor: 9000,
        available: true,
        optionGroups: [
          {
            id: 'surup-secimi',
            name: 'Şurup',
            min: 0,
            max: 1,
            choices: [
              { id: 'vanilya', name: 'Vanilya', priceDeltaMinor: 1000, available: true },
              { id: 'karamel', name: 'Karamel', priceDeltaMinor: 1000, available: true },
            ],
          },
        ],
      },
    ]);
    expect(b.settings.version).not.toBe((await menu(cafe)).settings.version);
  });

  it('prices one shared product per branch and records the order at that price', async () => {
    const espresso = (m: { sections: Section[] }) => itemsOf(m).find((i) => i.id === 'espresso');
    expect(espresso(await menu(cafe))?.priceMinor).toBe(10000);
    const k = await menu(kadikoy);
    expect(k.branch).toEqual({ name: 'Kadıköy' });
    expect(k.sections).toHaveLength(11);
    expect(itemsOf(k)).toHaveLength(117);
    expect(espresso(k)?.priceMinor).toBe(12000);
    const order = await submit(
      kadikoy,
      await guest(kadikoy),
      await cartFor(kadikoy, 'PAY_LATER', 'espresso'),
    );
    expect(order.status).toBe(201);
    expect(order.data.totalMinor).toBe(12000);
    expect(order.data.items).toEqual([
      {
        productId: 'espresso',
        name: 'Espresso',
        quantity: 1,
        unitMinor: 12000,
        note: '',
        selections: [],
      },
    ]);
    const { rows } = await owned(
      api,
      tenantOf('kadikoy-5'),
      'SELECT l.unit_minor, l.tax_rate_bp, r.menu_id FROM lines l JOIN rounds r ON r.id = l.round_id WHERE l.round_id = $1',
      [order.data.id],
    );
    expect(rows).toEqual([
      { unit_minor: 12000, tax_rate_bp: 1000, menu_id: seed.menus.luwi?.kadikoy },
    ]);
    // The Ataşehir price is refused at Kadıköy: prices belong to the menu, not the product.
    const stale = await submit(kadikoy, await guest(kadikoy), {
      ...(await cartFor(kadikoy, 'PAY_LATER', 'espresso')),
      items: [{ productId: 'espresso', expectedUnitMinor: 10000, quantity: 1 }],
    });
    expect(stale.data.details).toEqual({
      items: [
        { index: 0, productId: 'espresso', reason: 'PRICE_CHANGED', currentUnitMinor: 12000 },
      ],
    });
    // A product only on the other branch's menu is not orderable here.
    const elsewhere = await submit(kadikoy, await guest(kadikoy), {
      ...(await cartFor(kadikoy, 'PAY_LATER', 'espresso')),
      items: [{ productId: 'gunun-corbasi', expectedUnitMinor: 12000, quantity: 1 }],
    });
    expect(elsewhere.data.message).toBe('ITEM_UNAVAILABLE');
  });

  it('localises by ?locale=, then Accept-Language, then the branch default', async () => {
    const name = (m: { sections: Section[] }) => [
      m.sections[0]?.name,
      itemsOf(m).find((i) => i.id === 'sicak-cikolata')?.name,
    ];
    expect(name(await menu(cafe))).toEqual(['Sıcak Kahveler', 'Sıcak Çikolata']);
    const en = await menu(cafe, '?locale=en');
    expect(en.locale).toBe('en');
    expect(name(en)).toEqual(['Hot Coffees', 'Hot Chocolate']);
    // The point label is localised like the menu names.
    expect(en.point).toEqual({ label: 'Indoor • Table 12', kind: 'TABLE' });
    expect((await menu(cafe, '', { 'Accept-Language': 'en-GB,en;q=0.8' })).locale).toBe('en');
    expect((await menu(cafe, '?locale=tr', { 'Accept-Language': 'en' })).locale).toBe('tr');
    const german = await menu(cafe, '?locale=de', { 'Accept-Language': 'de-DE' });
    expect(german.locale).toBe('tr');
    expect(name(german)).toEqual(['Sıcak Kahveler', 'Sıcak Çikolata']);
    expect(german.point.label).toBe('Salon • Masa 12');
    expect((await request(cafe, 'menu?locale=%3Cx%3E')).status).toBe(400);
    // A name missing in the requested locale falls back to the branch default.
    const v = await fixture(api, {
      locales: ['tr', 'en'],
      products: [{ id: 'tea', price: 5000, name: { tr: 'Çay' } }],
      morePoints: ['yan'],
    });
    const mixed = await menu(v.token, '?locale=en');
    expect([mixed.locale, mixed.sections[0].name, mixed.sections[0].items[0].name]).toEqual([
      'en',
      'Coffee',
      'Çay',
    ]);
    expect(mixed.point.label).toBe('Table');
    // A label without the requested locale falls back to the branch default.
    const yan = await menu(v.tokens.yan ?? '', '?locale=en');
    expect(yan.point.label).toBe('yan');
  });

  it('binds the most specific menu: point, then area, then branch', async () => {
    const v = await fixture(api, { products: [{ id: 'iced-latte', price: 18000 }] });
    const addMenu = async (price: number) => {
      const menuId = randomUUID();
      await withTenant(api.admin, v.tenant, async () => {
        await api.admin.query("INSERT INTO menus (tenant_id, id, name) VALUES ($1, $2, 'x')", [
          v.tenant,
          menuId,
        ]);
        await api.admin.query(
          `INSERT INTO menu_sections (tenant_id, menu_id, id, position, name) VALUES ($1, $2, 'kahve', 0, '{"tr":"Kahve"}')`,
          [v.tenant, menuId],
        );
        await api.admin.query(
          `INSERT INTO menu_items (tenant_id, menu_id, product_id, section_id, position, price_minor)
           VALUES ($1, $2, 'iced-latte', 'kahve', 0, $3)`,
          [v.tenant, menuId, price],
        );
      });
      return menuId;
    };
    const bind = (scope: string, scopeId: string, menuId: string) =>
      owned(
        api,
        v.tenant,
        'INSERT INTO menu_bindings (tenant_id, scope_type, scope_id, menu_id) VALUES ($1, $2, $3, $4)',
        [v.tenant, scope, scopeId, menuId],
      );
    const price = async () => itemsOf(await menu(v.token))[0]?.priceMinor;
    expect(await price()).toBe(18000);
    await bind('AREA', v.areaId, await addMenu(19000));
    expect(await price()).toBe(19000);
    await bind('POINT', v.pointId, await addMenu(20000));
    expect(await price()).toBe(20000);
    const order = await submit(v.token, await guest(v.token), await cartFor(v.token));
    expect(order.data.totalMinor).toBe(20000);
    await owned(api, v.tenant, 'DELETE FROM menu_bindings WHERE scope_type = $1', ['POINT']);
    expect(await price()).toBe(19000);
  });
});

describe('archived rows', () => {
  it('hide archived items, sections, products and menus, and make an archived point unknown', async () => {
    const v = await fixture(api, {
      products: [
        { id: 'iced-latte', price: 18000 },
        { id: 'mocha', price: 20000 },
        { id: 'tea', price: 5000 },
      ],
      morePoints: ['yan'],
    });
    const ids = async () => itemsOf(await menu(v.token)).map((i) => i.id);
    expect(await ids()).toEqual(['iced-latte', 'mocha', 'tea']);
    const archive = (sql: string, params: unknown[]) => owned(api, v.tenant, sql, params);
    await archive(
      "UPDATE menu_items SET archived_at = now() WHERE menu_id = $1 AND product_id = 'mocha'",
      [v.menuId],
    );
    await archive("UPDATE products SET archived_at = now() WHERE id = 'tea'", []);
    expect(await ids()).toEqual(['iced-latte']);
    const g = await guest(v.token);
    const cart = await cartFor(v.token);
    for (const productId of ['mocha', 'tea']) {
      const r = await submit(v.token, g, {
        ...cart,
        items: [{ productId, expectedUnitMinor: 5000, quantity: 1 }],
      });
      expect(r.data).toMatchObject({
        message: 'ITEM_UNAVAILABLE',
        details: { items: [{ index: 0, productId, reason: 'ITEM_UNAVAILABLE' }] },
      });
    }
    await archive('UPDATE menu_sections SET archived_at = now() WHERE menu_id = $1', [v.menuId]);
    expect((await menu(v.token)).sections).toEqual([]);
    // A bound menu is not archived (menus_bound): its bindings go first.
    await expect(
      archive('UPDATE menus SET archived_at = now() WHERE id = $1', [v.menuId]),
    ).rejects.toMatchObject({ code: '23514', constraint: 'menus_bound' });
    await archive('DELETE FROM menu_bindings WHERE menu_id = $1', [v.menuId]);
    await archive('UPDATE menus SET archived_at = now() WHERE id = $1', [v.menuId]);
    expect((await menu(v.token)).ordering).toEqual({ open: false, reason: 'NO_MENU' });
    const yan = v.tokens.yan ?? '';
    // Points with an open visit cannot be archived (hierarchy_archive_guard): staff close it first.
    await archive(
      'UPDATE visits SET closed_at = greatest(now(), last_activity_at) WHERE closed_at IS NULL',
      [],
    );
    await archive("UPDATE service_points SET archived_at = now() WHERE label ->> 'tr' = 'yan'", []);
    expect((await request(yan, 'menu')).data).toEqual(unknownBody);
    expect((await request(yan, 'sessions', 'POST')).data).toEqual(unknownBody);
    await archive('UPDATE areas SET archived_at = now() WHERE id = $1', [v.areaId]);
    expect((await request(v.token, 'menu')).data).toEqual(unknownBody);
  });
});

describe('QR tokens', () => {
  it('answers unknown, malformed and revoked tokens identically', async () => {
    const v = await fixture(api);
    const second = await withTenant(api.admin, v.tenant, () =>
      createQrLink(api.admin, v.tenant, v.pointId),
    );
    // Overlap: the old and the reprinted token both work.
    expect((await menu(v.token)).point.label).toBe('Masa');
    expect((await menu(second.token)).point.label).toBe('Masa');
    const { rows } = await owned(api, v.tenant, 'SELECT id FROM qr_links WHERE token_hash = $1', [
      hashQrToken(v.token),
    ]);
    await withTenant(api.admin, v.tenant, () => revokeQrLink(api.admin, rows[0].id));
    const revoked = await request(v.token, 'menu');
    const unknown = await request('A'.repeat(22), 'menu');
    const malformed = await request('salon-12', 'menu');
    for (const r of [revoked, unknown, malformed]) {
      expect(r.status).toBe(404);
      expect(r.data).toEqual(unknownBody);
    }
    expect((await request(v.token, 'sessions', 'POST')).data).toEqual(unknownBody);
    expect((await menu(second.token)).point.label).toBe('Masa');
  });
});

describe('tenant isolation', () => {
  it('scopes successive requests on the same pooled connection and defaults closed', async () => {
    await withRuntime(async (db) => {
      for (const [token, count] of [
        [cafe, luwi.products.length],
        [other, 1],
      ] as const) {
        await db.query('BEGIN');
        await db.query(
          "SELECT set_config('qr.tenant', tenant_id::text, true) FROM resolve_qr_link($1)",
          [hashQrToken(token)],
        );
        expect((await db.query('SELECT id FROM products')).rowCount).toBe(count);
        await db.query('COMMIT');
        expect((await db.query('SELECT id FROM products')).rowCount).toBe(0);
      }
    });
  });

  it('rejects runtime writes into another tenant and any other UPDATE or DELETE', async () => {
    const mine = await fixture(api),
      theirs = await fixture(api);
    const { rows } = await owned(api, mine.tenant, 'SELECT id FROM visits WHERE point_id = $1', [
      mine.pointId,
    ]);
    const visitId = rows[0].id;
    await withRuntime(async (db) => {
      const attempt = async (sql: string, params: unknown[] = []) => {
        await db.query('BEGIN');
        try {
          await db.query("SELECT set_config('qr.tenant', $1, true)", [mine.tenant]);
          await db.query(sql, params);
          return null;
        } catch (error) {
          return (error as { code?: string }).code;
        } finally {
          await db.query('ROLLBACK');
        }
      };
      const guestInsert =
        'INSERT INTO guests (tenant_id, id, visit_id, token_hash) VALUES ($1, $2, $3, $4)';
      // Control: the same insert succeeds inside the caller's own tenant.
      expect(await attempt(guestInsert, [mine.tenant, randomUUID(), visitId, sha('a')])).toBe(null);
      // 42501: insufficient privilege or row-level security violation.
      expect(await attempt(guestInsert, [theirs.tenant, randomUUID(), visitId, sha('b')])).toBe(
        '42501',
      );
      for (const sql of [
        'UPDATE menu_items SET price_minor = 1',
        'UPDATE menu_items SET product_id = product_id',
        'UPDATE products SET tax_rate_bp = 0',
        'UPDATE visits SET closed_at = now()',
        'UPDATE visits SET id = id',
        'UPDATE service_points SET id = id',
        'UPDATE tenants SET id = id',
        "UPDATE settings SET document = '{}'",
        "UPDATE rounds SET note = 'x'",
        'DELETE FROM visits',
        'DELETE FROM rounds',
        'DELETE FROM guests',
        'SELECT * FROM qr_links',
        'SELECT * FROM outbox',
        'SELECT * FROM schema_migrations',
        "INSERT INTO settings (tenant_id, scope_type, scope_id, document) VALUES ($1, 'TENANT', $1, '{}')",
      ])
        expect({ sql, code: await attempt(sql, sql.includes('$1') ? [mine.tenant] : []) }).toEqual({
          sql,
          code: '42501',
        });
    });
    const after = await owned(
      api,
      mine.tenant,
      'SELECT closed_at FROM visits WHERE point_id = $1 UNION ALL SELECT NULL FROM guests',
      [mine.pointId],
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

describe('stock stops', () => {
  it('show a stopped product unavailable at its branch and refuse ordering it', async () => {
    const v = await fixture(api, {
      products: [
        { id: 'iced-latte', price: 18000 },
        { id: 'tea', price: 5000 },
      ],
    });
    const available = async () =>
      Object.fromEntries(itemsOf(await menu(v.token)).map((i) => [i.id, i.available]));
    expect(await available()).toEqual({ 'iced-latte': true, tea: true });
    // As staff stop it (set_stock_out, 0010_operations_api.sql; the endpoint comes in E2).
    await owned(
      api,
      v.tenant,
      `INSERT INTO branch_stock_outs (tenant_id, branch_id, product_id, created_by)
       VALUES ($1, $2, 'tea', $3)`,
      [v.tenant, v.branchId, randomUUID()],
    );
    expect(await available()).toEqual({ 'iced-latte': true, tea: false });
    const g = await guest(v.token);
    const cart = await cartFor(v.token);
    const r = await submit(v.token, g, {
      ...cart,
      items: [
        { productId: 'iced-latte', expectedUnitMinor: 18000, quantity: 1 },
        { productId: 'tea', expectedUnitMinor: 5000, quantity: 1 },
      ],
    });
    expect(r.status).toBe(409);
    expect(r.data).toMatchObject({
      message: 'ITEM_UNAVAILABLE',
      details: { items: [{ index: 1, productId: 'tea', reason: 'ITEM_UNAVAILABLE' }] },
    });
    // A stop that has ended stops nothing.
    await owned(
      api,
      v.tenant,
      "UPDATE branch_stock_outs SET until = now() + interval '1 second' WHERE product_id = 'tea'",
    );
    await new Promise((resolve) => setTimeout(resolve, 1100));
    expect(await available()).toEqual({ 'iced-latte': true, tea: true });
  });
});
