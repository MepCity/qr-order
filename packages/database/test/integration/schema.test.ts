import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  SettingsWriteError,
  createQrLink,
  hashQrToken,
  migrate,
  putSettings,
  revokeQrLink,
  withTenant,
  writeTenant,
  type TenantDefinition,
  type WrittenTenant,
} from '../../src/index.js';
import { connect, scratchDatabase, type Scratch } from './support.js';

const definition = (name: string): TenantDefinition => ({
  name,
  capabilities: ['ONLINE', 'PAY_LATER'],
  settings: { payment: { methods: ['ONLINE', 'PAY_LATER'] } },
  products: [{ id: 'tea', name: { tr: 'Çay', en: 'Tea' }, taxRateBp: 1000, station: 'BAR' }],
  menus: [
    {
      key: 'main',
      name: 'Ana',
      sections: [
        { id: 'icecek', name: { tr: 'İçecek' }, items: [{ productId: 'tea', priceMinor: 5000 }] },
      ],
    },
  ],
  brands: [
    {
      name: name + ' marka',
      theme: 'default',
      branches: [
        {
          name: 'Merkez',
          currency: 'TRY',
          timeZone: 'Europe/Istanbul',
          locales: ['tr'],
          defaultLocale: 'tr',
          menu: 'main',
          areas: [
            { name: 'Salon', points: [{ alias: name + '-1', label: 'Masa 1', kind: 'TABLE' }] },
            {
              name: 'Bahçe',
              settings: { payment: { methods: ['ONLINE'] } },
              points: [{ alias: name + '-2', label: 'Bahçe 2', kind: 'TABLE' }],
            },
          ],
        },
      ],
    },
  ],
});

let db: Scratch, owner: pg.Client, a: WrittenTenant, b: WrittenTenant;
beforeAll(async () => {
  db = await scratchDatabase();
  await migrate({ connectionString: db.owner });
  owner = await connect(db.owner);
  a = await writeTenant(owner, definition('a'));
  b = await writeTenant(owner, definition('b'));
});
afterAll(async () => {
  await owner?.end();
  await db?.drop();
});

/** Runs one statement as the owner in tenant `tenant`'s context and returns the SQLSTATE, if any. */
async function attempt(tenant: string, sql: string, params: unknown[] = []) {
  try {
    await withTenant(owner, tenant, () => owner.query(sql, params));
    return null;
  } catch (error) {
    return (error as { code?: string }).code ?? 'unknown';
  }
}

async function tenantTables(): Promise<string[]> {
  const { rows } = await owner.query<{ name: string }>(
    `SELECT c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname <> 'schema_migrations'
     ORDER BY 1`,
  );
  return rows.map((r) => r.name);
}

describe('roles', () => {
  it('provisions a non-superuser owner and runtime, and login-less placeholders', async () => {
    const { rows } = await owner.query(
      `SELECT rolname, rolsuper, rolbypassrls, rolcanlogin, rolcreaterole, rolcreatedb
       FROM pg_roles WHERE rolname LIKE 'qr\\_%' ORDER BY rolname`,
    );
    expect(rows).toEqual(
      ['qr_directory', 'qr_owner', 'qr_runtime', 'qr_staff', 'qr_worker'].map((rolname) => ({
        rolname,
        rolsuper: false,
        rolbypassrls: false,
        rolcanlogin: rolname === 'qr_owner' || rolname === 'qr_runtime',
        rolcreaterole: false,
        rolcreatedb: false,
      })),
    );
    const owned = await owner.query(
      `SELECT DISTINCT pg_get_userbyid(c.relowner) AS owner FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public'`,
    );
    expect(owned.rows).toEqual([{ owner: 'qr_owner' }]);
    const staff = await owner.query(
      `SELECT count(*)::int AS n FROM pg_class c, aclexplode(c.relacl) AS acl
       WHERE acl.grantee IN (SELECT oid FROM pg_roles WHERE rolname IN ('qr_staff', 'qr_worker'))`,
    );
    expect(staff.rows[0].n).toBe(0);
  });
});

describe('row-level security', () => {
  it('is enabled and forced on every table, each with a tenant policy', async () => {
    const tables = await tenantTables();
    expect(tables).toContain('qr_links');
    const { rows } = await owner.query(
      `SELECT c.relname AS name, c.relrowsecurity AS enabled, c.relforcerowsecurity AS forced,
              EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid = c.oid AND p.polname = 'tenant_scope') AS policy
       FROM pg_class c WHERE c.oid = ANY ($1::regclass[]) ORDER BY 1`,
      [tables],
    );
    expect(rows).toEqual(
      tables.map((name) => ({ name, enabled: true, forced: true, policy: true })),
    );
  });

  it('shows the owner no row of any table without a tenant context', async () => {
    for (const table of await tenantTables()) {
      const { rows } = await owner.query(`SELECT count(*)::int AS n FROM ${table}`);
      expect({ table, rows: rows[0].n }).toEqual({ table, rows: 0 });
    }
  });

  it('shows the owner exactly one tenant inside its context', async () => {
    const counts = await withTenant(owner, a.tenantId, async () => {
      const { rows } = await owner.query(
        `SELECT (SELECT count(*) FROM tenants)::int AS tenants,
                (SELECT count(*) FROM service_points)::int AS points,
                (SELECT count(*) FROM qr_links)::int AS links,
                (SELECT count(*) FROM products WHERE tenant_id <> $1)::int AS foreign_products`,
        [a.tenantId],
      );
      return rows[0];
    });
    expect(counts).toEqual({ tenants: 1, points: 2, links: 2, foreign_products: 0 });
  });

  it('refuses owner writes for a tenant other than the context', async () => {
    expect(
      await attempt(
        a.tenantId,
        "INSERT INTO products (tenant_id, id, name, tax_rate_bp, station) VALUES ($1, 'x', '{\"tr\":\"X\"}', 1000, 'BAR')",
        [b.tenantId],
      ),
    ).toBe('42501');
  });
});

describe('cross-tenant references', () => {
  const [pointA, pointB] = ['a-1', 'b-1'];

  it('are impossible at the data layer, even for the owner inside its own tenant', async () => {
    const theirs = b.points[pointB]!;
    const mine = a.points[pointA]!;
    const t = a.tenantId;
    const fk = '23503';
    expect(
      await attempt(
        t,
        "INSERT INTO service_points (tenant_id, id, branch_id, kind, label) VALUES ($1, $2, $3, 'TABLE', 'x')",
        [t, randomUUID(), theirs.branchId],
      ),
    ).toBe(fk);
    expect(
      await attempt(
        t,
        'INSERT INTO qr_links (tenant_id, id, point_id, token_hash) VALUES ($1, $2, $3, $4)',
        [t, randomUUID(), theirs.id, hashQrToken(randomUUID())],
      ),
    ).toBe(fk);
    expect(
      await attempt(
        t,
        "INSERT INTO settings (tenant_id, scope_type, scope_id, document) VALUES ($1, 'AREA', $2, '{}')",
        [t, theirs.areaId],
      ),
    ).toBe(fk);
    expect(
      await attempt(
        t,
        "INSERT INTO menu_bindings (tenant_id, scope_type, scope_id, menu_id) VALUES ($1, 'POINT', $2, $3)",
        [t, mine.id, b.menus.main],
      ),
    ).toBe(fk);
    expect(
      await attempt(
        t,
        "INSERT INTO menu_items (tenant_id, menu_id, product_id, section_id, position, price_minor) VALUES ($1, $2, 'tea', 'icecek', 9, 100)",
        [t, b.menus.main],
      ),
    ).toBe(fk);
    expect(
      await attempt(t, 'INSERT INTO visits (tenant_id, id, point_id) VALUES ($1, $2, $3)', [
        t,
        randomUUID(),
        theirs.id,
      ]),
    ).toBe(fk);
    // Within one tenant, a point's area must belong to the point's own branch.
    const otherBranch = randomUUID();
    expect(
      await attempt(
        t,
        `WITH b AS (INSERT INTO branches (tenant_id, id, brand_id, name, currency, time_zone, locales, default_locale)
           SELECT tenant_id, $2, brand_id, 'İkinci', 'TRY', 'Europe/Istanbul', '{tr}', 'tr' FROM branches WHERE id = $3 RETURNING id)
         INSERT INTO service_points (tenant_id, id, branch_id, area_id, kind, label)
         SELECT $1, $4, b.id, $5, 'TABLE', 'x' FROM b`,
        [t, otherBranch, mine.branchId, randomUUID(), mine.areaId],
      ),
    ).toBe(fk);
  });
});

describe('constraints', () => {
  it.each([
    ['"Çay"', 'a string'],
    ['{}', 'an empty object'],
    ['{"tr": "  "}', 'a blank text'],
    ['{"TR": "Çay"}', 'a malformed locale'],
    ['{"tr": 1}', 'a non-string text'],
  ])('rejects a product name that is %s (%s)', async (name) => {
    expect(
      await attempt(
        a.tenantId,
        "INSERT INTO products (tenant_id, id, name, tax_rate_bp, station) VALUES ($1, 'bad', $2::jsonb, 1000, 'BAR')",
        [a.tenantId, name],
      ),
    ).toBe('23514');
  });

  it('rejects out-of-range tax rates, zero prices and a default locale outside the list', async () => {
    const t = a.tenantId;
    expect(
      await attempt(
        t,
        "INSERT INTO products (tenant_id, id, name, tax_rate_bp, station) VALUES ($1, 'bad', '{\"tr\":\"x\"}', 10001, 'BAR')",
        [t],
      ),
    ).toBe('23514');
    expect(await attempt(t, 'UPDATE menu_items SET price_minor = 0')).toBe('23514');
    expect(await attempt(t, "UPDATE branches SET default_locale = 'en'")).toBe('23514');
    expect(await attempt(t, "UPDATE branches SET locales = '{tr,tr}'")).toBe('23514');
  });
});

describe('QR directory', () => {
  it('resolves active links only, through the definer function, for the runtime role', async () => {
    const point = a.points['a-1']!;
    const extra = await withTenant(owner, a.tenantId, () =>
      createQrLink(owner, a.tenantId, point.id),
    );
    const runtime = await connect(db.runtime);
    try {
      const resolve = async (token: string) =>
        (
          await runtime.query('SELECT tenant_id, point_id FROM resolve_qr_link($1)', [
            hashQrToken(token),
          ])
        ).rows;
      const expected = [{ tenant_id: a.tenantId, point_id: point.id }];
      expect(await resolve(point.token)).toEqual(expected);
      expect(await resolve(extra.token)).toEqual(expected);
      await withTenant(owner, a.tenantId, () => revokeQrLink(owner, point.linkId));
      expect(await resolve(point.token)).toEqual([]);
      expect(await resolve(extra.token)).toEqual(expected);
      expect(await resolve('A'.repeat(22))).toEqual([]);
      await expect(runtime.query('SELECT count(*) FROM qr_links')).rejects.toMatchObject({
        code: '42501',
      });
    } finally {
      await runtime.end();
    }
    // The owner neither executes the function nor reads links through its owner's policy.
    await expect(
      owner.query('SELECT * FROM resolve_qr_link($1)', [hashQrToken('x')]),
    ).rejects.toMatchObject({
      code: '42501',
    });
  });
});

describe('settings writes', () => {
  it('accept narrowing, reject widening and unsupported methods, and leave nothing behind', async () => {
    const point = a.points['a-2']!;
    const target = { tenantId: a.tenantId, level: 'POINT' as const, scopeId: point.id };
    const stored = () =>
      withTenant(owner, a.tenantId, async () => {
        const { rows } = await owner.query(
          'SELECT document, version FROM settings WHERE scope_id = $1',
          [point.id],
        );
        return rows[0];
      });
    // The garden area allows ONLINE only.
    await expect(
      withTenant(owner, a.tenantId, () =>
        putSettings(owner, target, { payment: { methods: ['ONLINE', 'PAY_LATER'] } }),
      ),
    ).rejects.toEqual(new SettingsWriteError([{ code: 'WIDENS_PARENT', methods: ['PAY_LATER'] }]));
    expect(await stored()).toBeUndefined();
    await withTenant(owner, a.tenantId, () =>
      putSettings(owner, target, { payment: { methods: ['ONLINE'] } }),
    );
    await withTenant(owner, a.tenantId, () =>
      putSettings(owner, target, { ordering: { notes: false } }),
    );
    expect(await stored()).toEqual({ document: { ordering: { notes: false } }, version: 2 });
    await expect(
      withTenant(owner, a.tenantId, () =>
        putSettings(
          owner,
          { tenantId: a.tenantId, level: 'TENANT', scopeId: a.tenantId },
          { payment: { methods: ['ROOM_CHARGE'] } },
        ),
      ),
    ).rejects.toBeInstanceOf(SettingsWriteError);
    await expect(
      withTenant(owner, a.tenantId, () =>
        putSettings(owner, target, { ordering: { enabled: 'yes' } }),
      ),
    ).rejects.toBeInstanceOf(SettingsWriteError);
  });
});
