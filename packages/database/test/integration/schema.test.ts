import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  SettingsWriteError,
  bindMenu,
  closeVisit,
  createQrLink,
  hashQrToken,
  migrate,
  openVisit,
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
  it('provisions non-superuser login roles for owner, runtime and worker, placeholders without', async () => {
    const { rows } = await owner.query(
      `SELECT rolname, rolsuper, rolbypassrls, rolcanlogin, rolcreaterole, rolcreatedb
       FROM pg_roles WHERE rolname LIKE 'qr\\_%' ORDER BY rolname`,
    );
    expect(rows).toEqual(
      ['qr_directory', 'qr_owner', 'qr_runtime', 'qr_staff', 'qr_worker'].map((rolname) => ({
        rolname,
        rolsuper: false,
        rolbypassrls: false,
        rolcanlogin: ['qr_owner', 'qr_runtime', 'qr_worker'].includes(rolname),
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
       WHERE acl.grantee = (SELECT oid FROM pg_roles WHERE rolname = 'qr_staff')`,
    );
    expect(staff.rows[0].n).toBe(0);
  });

  it('grants the worker exactly the columns the cleanup job uses', async () => {
    const tables = await owner.query(
      `SELECT table_name, privilege_type FROM information_schema.table_privileges
       WHERE grantee = 'qr_worker' ORDER BY 1, 2`,
    );
    expect(tables.rows).toEqual([{ table_name: 'guests', privilege_type: 'DELETE' }]);
    const columns = await owner.query(
      `SELECT table_name || '.' || column_name || ':' || privilege_type AS grant
       FROM information_schema.column_privileges WHERE grantee = 'qr_worker' ORDER BY 1`,
    );
    expect(columns.rows.map((r) => r.grant)).toEqual(
      [
        'guests.expires_at:SELECT',
        'guests.expires_at:UPDATE',
        'guests.id:SELECT',
        'guests.tenant_id:SELECT',
        'rounds.guest_id:SELECT',
        'rounds.tenant_id:SELECT',
        'visits.closed_at:SELECT',
        'visits.closed_at:UPDATE',
        'visits.id:SELECT',
        'visits.idle_minutes:SELECT',
        'visits.last_activity_at:SELECT',
        'visits.mode:SELECT',
        'visits.tenant_id:SELECT',
      ].sort(),
    );
  });

  it('gives the runtime no UPDATE on the hierarchy and no INSERT on server-controlled columns', async () => {
    const updates = await owner.query(
      `SELECT DISTINCT table_name FROM information_schema.column_privileges
       WHERE grantee = 'qr_runtime' AND privilege_type = 'UPDATE' ORDER BY 1`,
    );
    expect(updates.rows).toEqual([{ table_name: 'visits' }]);
    const inserts = await owner.query(
      `SELECT table_name || '.' || column_name AS col FROM information_schema.column_privileges
       WHERE grantee = 'qr_runtime' AND privilege_type = 'INSERT'
         AND column_name IN ('created_at', 'opened_at', 'last_activity_at', 'closed_at',
                             'expires_at', 'attempts', 'published_at', 'id_seq')`,
    );
    expect(inserts.rows).toEqual([]);
    const tableLevel = await owner.query(
      `SELECT table_name, privilege_type FROM information_schema.table_privileges
       WHERE grantee = 'qr_runtime' AND privilege_type <> 'SELECT'`,
    );
    expect(tableLevel.rows).toEqual([]);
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

describe('settings history', () => {
  const history = (scopeId: string) =>
    withTenant(owner, a.tenantId, async () => {
      const { rows } = await owner.query(
        `SELECT version, old_document, new_document, actor_id FROM settings_history
         WHERE scope_id = $1 ORDER BY version`,
        [scopeId],
      );
      return rows;
    });

  it('records every accepted change with the previous document, and nothing for a rejected one', async () => {
    const area = a.points['a-1']!.areaId!;
    const target = { tenantId: a.tenantId, level: 'AREA' as const, scopeId: area };
    const actor = randomUUID();
    await withTenant(owner, a.tenantId, () =>
      putSettings(owner, target, { ordering: { notes: false } }),
    );
    await withTenant(owner, a.tenantId, () =>
      putSettings(owner, target, { ordering: { notes: true } }, { actorId: actor }),
    );
    await expect(
      withTenant(owner, a.tenantId, () =>
        putSettings(owner, target, { payment: { methods: ['ROOM_CHARGE'] } }),
      ),
    ).rejects.toBeInstanceOf(SettingsWriteError);
    expect(await history(area)).toEqual([
      {
        version: 1,
        old_document: null,
        new_document: { ordering: { notes: false } },
        actor_id: null,
      },
      {
        version: 2,
        old_document: { ordering: { notes: false } },
        new_document: { ordering: { notes: true } },
        actor_id: actor,
      },
    ]);
  });

  it('is append-only, even for the owner', async () => {
    for (const sql of [
      'UPDATE settings_history SET new_document = $1::jsonb',
      'DELETE FROM settings_history WHERE $1::jsonb IS NOT NULL',
      'TRUNCATE settings_history',
    ]) {
      const params = sql.includes('$1') ? ['{}'] : [];
      expect(await attempt(a.tenantId, sql, params)).toBe('42501');
    }
  });

  it('rejects re-opening ordering or raising a spend limit beneath a stricter parent', async () => {
    const t = b.tenantId;
    const point = b.points['b-1']!;
    await withTenant(owner, t, () =>
      putSettings(
        owner,
        { tenantId: t, level: 'BRANCH', scopeId: point.branchId },
        { ordering: { enabled: false, spendLimitMinor: 20000 } },
      ),
    );
    const write = (document: object) =>
      withTenant(owner, t, () =>
        putSettings(owner, { tenantId: t, level: 'POINT', scopeId: point.id }, document),
      );
    await expect(write({ ordering: { enabled: true } })).rejects.toEqual(
      new SettingsWriteError([{ code: 'REOPENS_PARENT' }]),
    );
    await expect(write({ ordering: { spendLimitMinor: 30000 } })).rejects.toEqual(
      new SettingsWriteError([{ code: 'RAISES_PARENT_LIMIT', parentLimitMinor: 20000 }]),
    );
    await expect(write({ ordering: { spendLimitMinor: 10000 } })).resolves.toEqual({ version: 1 });
  });
});

describe('runtime role at the database', () => {
  async function asRuntime(tenant: string, sql: string, params: unknown[] = []) {
    const runtime = await connect(db.runtime);
    try {
      await runtime.query('BEGIN');
      await runtime.query("SELECT set_config('qr.tenant', $1, true)", [tenant]);
      await runtime.query(sql, params);
      return null;
    } catch (error) {
      return (error as { code?: string }).code ?? 'unknown';
    } finally {
      await runtime.end();
    }
  }
  const t = () => a.tenantId;
  const point = () => a.points['a-1']!;

  it('cannot lock or update the hierarchy', async () => {
    for (const sql of [
      'UPDATE tenants SET name = name',
      'SELECT id FROM tenants FOR SHARE',
      'SELECT id FROM branches FOR NO KEY UPDATE',
      'SELECT id FROM service_points FOR KEY SHARE',
      'UPDATE menu_items SET price_minor = price_minor',
      'SELECT product_id FROM menu_items FOR SHARE',
    ])
      expect(await asRuntime(t(), sql)).toBe('42501');
  });

  it('opens AUTO visits only and cannot choose server-controlled columns', async () => {
    const free = a.points['a-2']!.id;
    await withTenant(owner, t(), () =>
      owner.query(
        `UPDATE visits SET closed_at = greatest(now(), last_activity_at)
         WHERE point_id = $1 AND closed_at IS NULL`,
        [free],
      ),
    );
    const insert = (mode: string, idle: number | null) =>
      asRuntime(
        t(),
        'INSERT INTO visits (tenant_id, id, point_id, mode, idle_minutes) VALUES ($1, $2, $3, $4, $5)',
        [t(), randomUUID(), free, mode, idle],
      );
    expect(await insert('STAFF', null)).toBe('42501');
    expect(await insert('STAY', null)).toBe('42501');
    expect(await insert('AUTO', 30)).toBeNull();
    expect(
      await asRuntime(
        t(),
        "INSERT INTO visits (tenant_id, id, point_id, mode, idle_minutes, opened_at) VALUES ($1, $2, $3, 'AUTO', 30, now() - interval '1 day')",
        [t(), randomUUID(), free],
      ),
    ).toBe('42501');
    expect(
      await asRuntime(
        t(),
        "INSERT INTO guests (tenant_id, id, visit_id, token_hash, expires_at) VALUES ($1, $2, $3, $4, now() + interval '1 year')",
        [t(), randomUUID(), randomUUID(), 'f'.repeat(64)],
      ),
    ).toBe('42501');
  });

  it('cannot close an open visit early or move its activity into the future', async () => {
    const visit = await withTenant(owner, t(), async () => {
      const { rows } = await owner.query(
        'SELECT id FROM visits WHERE point_id = $1 AND closed_at IS NULL',
        [point().id],
      );
      return rows[0]?.id as string;
    });
    expect(await asRuntime(t(), 'UPDATE visits SET closed_at = now() WHERE id = $1', [visit])).toBe(
      '42501',
    );
    expect(
      await asRuntime(
        t(),
        "UPDATE visits SET last_activity_at = now() + interval '1 day' WHERE id = $1",
        [visit],
      ),
    ).toBe('42501');
    expect(await asRuntime(t(), 'UPDATE visits SET point_id = point_id')).toBe('42501');
    expect(
      await asRuntime(
        t(),
        'UPDATE visits SET last_activity_at = statement_timestamp() WHERE id = $1',
        [visit],
      ),
    ).toBeNull();
  });

  it('writes only ROUND_SUBMITTED events tied to a round, and no server-controlled columns', async () => {
    const outbox = (type: string, round: string | null, payload: object) =>
      asRuntime(
        t(),
        'INSERT INTO outbox (tenant_id, id, event_type, round_id, payload) VALUES ($1, $2, $3, $4, $5)',
        [t(), randomUUID(), type, round, JSON.stringify(payload)],
      );
    expect(await outbox('STAFF_CALLED', null, {})).toBe('42501');
    expect(await outbox('ROUND_SUBMITTED', null, {})).toMatch(/^(42501|23514)$/);
    expect(
      await asRuntime(
        t(),
        "INSERT INTO outbox (tenant_id, id, event_type, payload, created_at) VALUES ($1, $2, 'ROUND_SUBMITTED', '{}', now())",
        [t(), randomUUID()],
      ),
    ).toBe('42501');
    expect(await asRuntime(t(), 'UPDATE outbox SET attempts = 0')).toBe('42501');
  });
});

describe('outbox and timestamps', () => {
  it('ties ROUND_* events to their round, even for the owner', async () => {
    const insert = (type: string, round: string | null, payload: object) =>
      attempt(
        a.tenantId,
        'INSERT INTO outbox (tenant_id, id, event_type, round_id, payload) VALUES ($1, $2, $3, $4, $5)',
        [a.tenantId, randomUUID(), type, round, JSON.stringify(payload)],
      );
    expect(await insert('ROUND_SUBMITTED', null, {})).toBe('23514');
    const round = randomUUID();
    expect(await insert('ROUND_SUBMITTED', round, { roundId: randomUUID() })).toBe('23514');
  });

  it('maintains updated_at by trigger and keeps archived_at after created_at', async () => {
    const before = await withTenant(owner, a.tenantId, async () => {
      const { rows } = await owner.query("SELECT updated_at FROM products WHERE id = 'tea'");
      return rows[0].updated_at as Date;
    });
    await withTenant(owner, a.tenantId, () =>
      owner.query('UPDATE products SET name = \'{"tr":"Demlik çay"}\' WHERE id = \'tea\''),
    );
    const after = await withTenant(owner, a.tenantId, async () => {
      const { rows } = await owner.query("SELECT updated_at FROM products WHERE id = 'tea'");
      return rows[0].updated_at as Date;
    });
    expect(after.getTime()).toBeGreaterThanOrEqual(before.getTime());
    expect(
      await attempt(
        a.tenantId,
        "UPDATE products SET archived_at = created_at - interval '1 day' WHERE id = 'tea'",
      ),
    ).toBe('23514');
    for (const table of [
      'brands',
      'branches',
      'areas',
      'service_points',
      'products',
      'menus',
      'menu_sections',
      'menu_items',
    ]) {
      const { rows } = await owner.query(
        `SELECT array_agg(column_name::text ORDER BY column_name) AS cols
         FROM information_schema.columns WHERE table_name = $1
           AND column_name IN ('created_at', 'updated_at', 'archived_at')`,
        [table],
      );
      expect({ table, cols: rows[0].cols }).toEqual({
        table,
        cols: ['archived_at', 'created_at', 'updated_at'],
      });
    }
  });

  it('indexes every foreign key of menu_bindings and settings', async () => {
    const { rows } = await owner.query(
      `SELECT indexname FROM pg_indexes WHERE tablename IN ('menu_bindings', 'settings')
       ORDER BY 1`,
    );
    const names = rows.map((r) => r.indexname as string);
    for (const expected of [
      'menu_bindings_area',
      'menu_bindings_branch',
      'menu_bindings_menu',
      'menu_bindings_point',
      'settings_area',
      'settings_branch',
      'settings_point',
    ])
      expect(names).toContain(expected);
  });
});

describe('visit writers', () => {
  it('open STAFF or STAY visits, one per point, and close them', async () => {
    const point = b.points['b-2']!;
    const t = b.tenantId;
    const open = await withTenant(owner, t, async () => {
      await owner.query(
        'UPDATE visits SET closed_at = greatest(now(), last_activity_at) WHERE point_id = $1 AND closed_at IS NULL',
        [point.id],
      );
      return openVisit(owner, t, point.id, 'STAY');
    });
    await expect(withTenant(owner, t, () => openVisit(owner, t, point.id))).rejects.toMatchObject({
      code: '23505',
    });
    expect(await withTenant(owner, t, () => closeVisit(owner, open))).toBe(true);
    expect(await withTenant(owner, t, () => closeVisit(owner, open))).toBe(false);
    const mode = await withTenant(owner, t, async () => {
      const { rows } = await owner.query('SELECT mode, idle_minutes FROM visits WHERE id = $1', [
        open,
      ]);
      return rows[0];
    });
    expect(mode).toEqual({ mode: 'STAY', idle_minutes: null });
    expect(
      await attempt(
        t,
        "INSERT INTO visits (tenant_id, id, point_id, mode) VALUES ($1, $2, $3, 'AUTO')",
        [t, randomUUID(), point.id],
      ),
    ).toBe('23514');
  });
});

describe('menu bindings', () => {
  const bindings = (tenant: string, scopeId: string) =>
    withTenant(owner, tenant, async () => {
      const { rows } = await owner.query<{ menu_id: string }>(
        'SELECT menu_id FROM menu_bindings WHERE scope_id = $1',
        [scopeId],
      );
      return rows.map((row) => row.menu_id);
    });

  it('replace the binding of a node and refuse an archived menu', async () => {
    const point = a.points['a-1']!;
    const t = a.tenantId;
    const second = randomUUID();
    await withTenant(owner, t, async () => {
      await owner.query("INSERT INTO menus (tenant_id, id, name) VALUES ($1, $2, 'İkinci')", [
        t,
        second,
      ]);
      await bindMenu(owner, t, 'POINT', point.id, a.menus.main);
      await bindMenu(owner, t, 'POINT', point.id, second);
    });
    expect(await bindings(t, point.id)).toEqual([second]);
    await withTenant(owner, t, () =>
      owner.query('UPDATE menus SET archived_at = now() WHERE id = $1', [second]),
    );
    await expect(
      withTenant(owner, t, () => bindMenu(owner, t, 'POINT', point.id, second)),
    ).rejects.toThrow(/not found or archived/);
    await withTenant(owner, t, () => bindMenu(owner, t, 'POINT', point.id, a.menus.main));
    expect(await bindings(t, point.id)).toEqual([a.menus.main]);
  });

  it('wait for a settings writer on the same node, like every writer (lockNode)', async () => {
    const point = a.points['a-2']!;
    const t = a.tenantId;
    const area = point.areaId!;
    const holder = await connect(db.owner);
    const binder = await connect(db.owner);
    try {
      await holder.query('BEGIN');
      await holder.query("SELECT set_config('qr.tenant', $1, true)", [t]);
      await putSettings(
        holder,
        { tenantId: t, level: 'AREA', scopeId: area },
        { payment: { methods: ['ONLINE'] } },
      );
      await binder.query('BEGIN');
      await binder.query("SELECT set_config('qr.tenant', $1, true)", [t]);
      await binder.query("SET LOCAL lock_timeout = '200ms'");
      await expect(bindMenu(binder, t, 'AREA', area, a.menus.main)).rejects.toMatchObject({
        code: '55P03',
      });
      await binder.query('ROLLBACK');
      // A point below the area waits too: the area is its ancestor (FOR SHARE vs NO KEY UPDATE).
      await binder.query('BEGIN');
      await binder.query("SELECT set_config('qr.tenant', $1, true)", [t]);
      await binder.query("SET LOCAL lock_timeout = '200ms'");
      await expect(bindMenu(binder, t, 'POINT', point.id, a.menus.main)).rejects.toMatchObject({
        code: '55P03',
      });
      await binder.query('ROLLBACK');
      await holder.query('COMMIT');
      await withTenant(binder, t, () => bindMenu(binder, t, 'AREA', area, a.menus.main));
    } finally {
      await holder.end();
      await binder.end();
    }
    expect(await bindings(t, area)).toEqual([a.menus.main]);
  });
});
