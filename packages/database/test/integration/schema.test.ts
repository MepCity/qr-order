import { randomUUID } from 'node:crypto';
import { initialRoundState, PAYMENT_METHODS } from '@qr/domain';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  SettingsWriteError,
  bindMenu,
  closeVisit,
  createQrLink,
  hashQrToken,
  openVisit,
  putSettings,
  revokeQrLink,
  withTenant,
  writeTenant,
  type TenantDefinition,
  type WrittenTenant,
} from '../../src/index.js';
import {
  connect,
  migrateScratch,
  scratchDatabase,
  withMigrationWindow,
  type Scratch,
} from './support.js';

const definition = (name: string): TenantDefinition => ({
  name,
  capabilities: ['ONLINE', 'PAY_LATER'],
  settings: { payment: { methods: ['ONLINE', 'PAY_LATER'] } },
  products: [
    {
      id: 'tea',
      name: { tr: 'Çay', en: 'Tea' },
      taxRateBp: 1000,
      station: 'BAR',
      optionGroups: [name + '-seker'],
    },
    // The component product of choice 'az': a choice cannot contain the product offering its group.
    { id: 'water', name: { tr: 'Su' }, taxRateBp: 1000, station: 'BAR' },
  ],
  // Each tenant has a group of its own (a-seker, b-seker): cross-tenant ids can be tried.
  optionGroups: [
    {
      id: name + '-seker',
      name: { tr: 'Şeker' },
      min: 0,
      max: 1,
      choices: [{ id: 'az', name: { tr: 'Az şekerli' }, priceDeltaMinor: 100, productId: 'water' }],
    },
  ],
  menus: [
    {
      key: 'main',
      name: 'Ana',
      sections: [
        { id: 'icecek', name: { tr: 'İçecek' }, items: [{ productId: 'tea', priceMinor: 5000 }] },
      ],
      choiceOverrides: [{ groupId: name + '-seker', choiceId: 'az', priceDeltaMinor: 200 }],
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
            {
              name: 'Salon',
              points: [{ alias: name + '-1', label: { tr: 'Masa 1' }, kind: 'TABLE' }],
            },
            {
              name: 'Bahçe',
              settings: { payment: { methods: ['ONLINE'] } },
              points: [{ alias: name + '-2', label: { tr: 'Bahçe 2' }, kind: 'TABLE' }],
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
  await migrateScratch(db);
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

/** Schema identity: owned by qr_identity, reachable only through its functions (0006, 0007). */
const IDENTITY_TABLES = [
  'identity.audit_log',
  'identity.audited_tables',
  'identity.auth_events',
  'identity.identity_keys',
  'identity.invitations',
  'identity.kdf_policy',
  'identity.login_throttle',
  'identity.mail_outbox',
  'identity.memberships',
  'identity.password_resets',
  'identity.staff_sessions',
  'identity.staff_users',
  'identity.tenant_locks',
];

/** Tables owned by qr_owner, each scoped to a tenant by its tenant_scope policy. */
async function tenantTables(): Promise<string[]> {
  const { rows } = await owner.query<{ name: string }>(
    `SELECT c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname <> 'schema_migrations'
       AND c.relname <> ALL ($1::text[])
     ORDER BY 1`,
    [IDENTITY_TABLES],
  );
  return rows.map((r) => r.name);
}

describe('roles', () => {
  it('provisions non-superuser login roles for owner, runtime, worker, staff, mail, payments and hooks, definer owners without', async () => {
    const { rows } = await owner.query(
      `SELECT rolname, rolsuper, rolbypassrls, rolcanlogin, rolcreaterole, rolcreatedb
       FROM pg_roles WHERE rolname LIKE 'qr\\_%' ORDER BY rolname`,
    );
    expect(rows).toEqual(
      [
        'qr_directory',
        'qr_hooks',
        'qr_identity',
        'qr_ledger',
        'qr_mailer',
        'qr_owner',
        'qr_payments',
        'qr_platform',
        'qr_runtime',
        'qr_staff',
        'qr_worker',
      ].map((rolname) => ({
        rolname,
        rolsuper: false,
        rolbypassrls: false,
        rolcanlogin: !['qr_directory', 'qr_identity', 'qr_ledger', 'qr_platform'].includes(rolname),
        rolcreaterole: false,
        rolcreatedb: false,
      })),
    );
    // qr_owner owns all of schema public; schema identity is qr_identity's, schema ledger
    // qr_ledger's, everything in them (functions included).
    const owners = await owner.query(
      `SELECT n.nspname AS schema, pg_get_userbyid(n.nspowner) AS schema_owner,
              array(SELECT DISTINCT pg_get_userbyid(c.relowner)::text FROM pg_class c
                    WHERE c.relnamespace = n.oid ORDER BY 1) AS relation_owners
       FROM pg_namespace n WHERE n.nspname IN ('public', 'identity', 'ledger') ORDER BY 1`,
    );
    expect(owners.rows).toEqual([
      { schema: 'identity', schema_owner: 'qr_identity', relation_owners: ['qr_identity'] },
      { schema: 'ledger', schema_owner: 'qr_ledger', relation_owners: ['qr_ledger'] },
      { schema: 'public', schema_owner: 'pg_database_owner', relation_owners: ['qr_owner'] },
    ]);
    const ledgerFunctions = await owner.query(
      `SELECT DISTINCT pg_get_userbyid(p.proowner) AS owner FROM pg_proc p
       WHERE p.pronamespace = 'ledger'::regnamespace`,
    );
    expect(ledgerFunctions.rows).toEqual([{ owner: 'qr_ledger' }]);
    const identityTables = await owner.query(
      `SELECT c.oid::regclass::text AS name FROM pg_class c
       WHERE c.relnamespace = 'identity'::regnamespace AND c.relkind = 'r' ORDER BY 1`,
    );
    expect(identityTables.rows.map((r) => r.name)).toEqual(IDENTITY_TABLES);
  });

  it('grants the worker exactly the columns the cleanup job uses', async () => {
    const tables = await owner.query(
      `SELECT table_name, privilege_type FROM information_schema.table_privileges
       WHERE grantee = 'qr_worker' ORDER BY 1, 2`,
    );
    expect(tables.rows).toEqual([
      { table_name: 'admin_requests', privilege_type: 'DELETE' },
      { table_name: 'guests', privilege_type: 'DELETE' },
    ]);
    const columns = await owner.query(
      `SELECT table_name || '.' || column_name || ':' || privilege_type AS grant
       FROM information_schema.column_privileges WHERE grantee = 'qr_worker' ORDER BY 1`,
    );
    expect(columns.rows.map((r) => r.grant)).toEqual(
      [
        'admin_requests.created_at:SELECT',
        'admin_requests.created_at:UPDATE',
        'admin_requests.key:SELECT',
        'admin_requests.tenant_id:SELECT',
        'guests.expires_at:SELECT',
        'guests.expires_at:UPDATE',
        'guests.id:SELECT',
        'guests.tenant_id:SELECT',
        'visits.closed_at:SELECT',
        'visits.closed_at:UPDATE',
        'visits.id:SELECT',
        'visits.idle_minutes:SELECT',
        'visits.last_activity_at:SELECT',
        'visits.mode:SELECT',
        'visits.tenant_id:SELECT',
      ].sort(),
    );
    // Whether a session has rounds comes from guest_has_rounds, never from reading rounds;
    // whether a visit is busy from visit_busy (0009_operations.sql), never from reading tickets;
    // the feed is purged by feed_purge, a prefix per branch, never by reading the feed.
    const routines = await owner.query<{ name: string }>(
      `SELECT p.oid::regprocedure::text AS name FROM pg_proc AS p
       JOIN pg_namespace AS n ON n.oid = p.pronamespace
       WHERE n.nspname = 'public' AND has_function_privilege('qr_worker', p.oid, 'EXECUTE')
       ORDER BY 1`,
    );
    expect(routines.rows.map((r) => r.name)).toEqual([
      'current_tenant()',
      'feed_purge(integer)',
      'guest_has_rounds(uuid,uuid)',
      'idle_deadline(timestamp with time zone,integer)',
      'visit_busy(uuid,uuid)',
    ]);
  });

  it('leaves no function executable by PUBLIC, now or for functions created later', async () => {
    const open = await owner.query<{ name: string }>(
      `SELECT p.oid::regprocedure::text AS name FROM pg_proc AS p
       JOIN pg_namespace AS n ON n.oid = p.pronamespace
       WHERE n.nspname = 'public'
         AND (p.proacl IS NULL
           OR EXISTS (SELECT 1 FROM aclexplode(p.proacl) AS acl
                      WHERE acl.grantee = 0 AND acl.privilege_type = 'EXECUTE'))`,
    );
    expect(open.rows).toEqual([]);
    const later = 'later_' + randomUUID().replaceAll('-', '');
    await owner.query('BEGIN');
    try {
      await owner.query(`CREATE FUNCTION ${later}() RETURNS int LANGUAGE sql AS 'SELECT 1'`);
      const { rows } = await owner.query<{ runtime: boolean; directory: boolean }>(
        `SELECT has_function_privilege('qr_runtime', $1, 'EXECUTE') AS runtime,
                has_function_privilege('qr_directory', $1, 'EXECUTE') AS directory`,
        [later + '()'],
      );
      expect(rows[0]).toEqual({ runtime: false, directory: false });
    } finally {
      await owner.query('ROLLBACK');
    }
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
    // Identity tables: forced too, with policies for qr_identity (and audit_log for staff) only.
    const identity = await owner.query(
      `SELECT c.relname AS name, c.relrowsecurity AS enabled, c.relforcerowsecurity AS forced,
              array(SELECT DISTINCT r.rolname::text FROM pg_policy p, unnest(p.polroles) AS role_id
                    JOIN pg_roles AS r ON r.oid = role_id WHERE p.polrelid = c.oid ORDER BY 1) AS roles
       FROM pg_class c WHERE c.oid = ANY ($1::regclass[]) ORDER BY 1`,
      [IDENTITY_TABLES],
    );
    expect(identity.rows).toEqual(
      IDENTITY_TABLES.map((name) => ({
        name: name.replace('identity.', ''),
        enabled: true,
        forced: true,
        roles: name === 'identity.audit_log' ? ['qr_identity', 'qr_staff'] : ['qr_identity'],
      })),
    );
  });

  it('shows the owner no row of any table without a tenant context', async () => {
    for (const table of await tenantTables()) {
      const { rows } = await owner.query(`SELECT count(*)::int AS n FROM ${table}`);
      expect({ table, rows: rows[0].n }).toEqual({ table, rows: 0 });
    }
    // The identity tables are not the owner's at all (with the migration window closed).
    await withMigrationWindow(async () => {
      for (const table of IDENTITY_TABLES)
        await expect(owner.query(`SELECT count(*) FROM ${table}`)).rejects.toMatchObject({
          code: '42501',
        });
    }, false);
  });

  it('classifies every column of every audited table as audited or left out on purpose (D2)', async () => {
    // identity.audited_tables is qr_identity's: read as the superuser.
    const su = await connect(db.superuser);
    try {
      const relation = `to_regclass(CASE WHEN strpos(a.table_name, '.') > 0
                          THEN a.table_name ELSE 'public.' || a.table_name END)`;
      const { rows } = await su.query<{ table_name: string; missing: string[]; extra: string[] }>(
        `SELECT a.table_name,
                array(SELECT att.attname::text FROM pg_attribute att
                      WHERE att.attrelid = ${relation} AND att.attnum > 0 AND NOT att.attisdropped
                        AND att.attname <> ALL (a.audited || a.unaudited) ORDER BY 1) AS missing,
                array(SELECT x FROM unnest(a.audited || a.unaudited) AS x
                      WHERE NOT EXISTS (SELECT 1 FROM pg_attribute att
                        WHERE att.attrelid = ${relation} AND att.attname = x
                          AND NOT att.attisdropped) ORDER BY 1) AS extra
         FROM identity.audited_tables a ORDER BY 1`,
      );
      // 15 public tables, identity.memberships and identity.invitations (0007), the 10
      // operations tables of 0009_operations.sql, and ledger.payments, ledger.refunds and
      // ledger.payment_accounts (0011_payments.sql).
      expect(rows).toHaveLength(30);
      for (const { table_name, missing, extra } of rows)
        expect({ table_name, missing, extra }).toEqual({ table_name, missing: [], extra: [] });
      // Every table with an audit trigger is listed, and the secret stays out of the trail.
      const triggered = await su.query(
        `SELECT t.tgrelid::regclass::text AS t FROM pg_trigger t
         WHERE t.tgname = 'audit' AND NOT t.tgisinternal ORDER BY 1`,
      );
      expect(triggered.rows.map((r) => r.t).sort()).toEqual(rows.map((r) => r.table_name).sort());
      const links = await su.query(
        "SELECT audited FROM identity.audited_tables WHERE table_name = 'qr_links'",
      );
      expect(links.rows[0].audited).not.toContain('token_hash');
      const invitations = await su.query(
        "SELECT audited FROM identity.audited_tables WHERE table_name = 'identity.invitations'",
      );
      expect(invitations.rows[0].audited).not.toContain('token_hash');
      // Sealed secrets and buyer data never reach the trail (stage G).
      const sealed = await su.query(
        `SELECT table_name, audited FROM identity.audited_tables
         WHERE table_name IN ('ledger.payment_accounts', 'ledger.payments') ORDER BY 1`,
      );
      expect(sealed.rows.map((r) => r.table_name)).toEqual([
        'ledger.payment_accounts',
        'ledger.payments',
      ]);
      for (const row of sealed.rows)
        for (const column of ['credential', 'buyer_sealed', 'redirect', 'return_code'])
          expect(row.audited).not.toContain(column);
    } finally {
      await su.end();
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
        `INSERT INTO service_points (tenant_id, id, branch_id, kind, label) VALUES ($1, $2, $3, 'TABLE', '{"tr":"x"}')`,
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
    // Options: groups, choices and overrides only reach rows of their own tenant.
    expect(
      await attempt(
        t,
        "INSERT INTO product_option_groups (tenant_id, product_id, group_id, position) VALUES ($1, 'tea', 'b-seker', 1)",
        [t],
      ),
    ).toBe(fk);
    expect(
      await attempt(
        t,
        "INSERT INTO menu_choice_overrides (tenant_id, menu_id, group_id, choice_id, available) VALUES ($1, $2, 'b-seker', 'az', false)",
        [t, a.menus.main],
      ),
    ).toBe(fk);
    expect(
      await attempt(
        t,
        "INSERT INTO menu_choice_overrides (tenant_id, menu_id, group_id, choice_id, available) VALUES ($1, $2, 'a-seker', 'az', false)",
        [t, b.menus.main],
      ),
    ).toBe(fk);
    expect(
      await attempt(
        t,
        "INSERT INTO option_choices (tenant_id, group_id, id, name, position) VALUES ($1, 'b-seker', 'cok', '{\"tr\":\"x\"}', 1)",
        [t],
      ),
    ).toBe(fk);
    // Within one tenant, a point's area must belong to the point's own branch.
    const otherBranch = randomUUID();
    expect(
      await attempt(
        t,
        `WITH b AS (INSERT INTO branches (tenant_id, id, brand_id, name, currency, time_zone, locales, default_locale)
           SELECT tenant_id, $2, brand_id, 'İkinci', 'TRY', 'Europe/Istanbul', '{tr}', 'tr' FROM branches WHERE id = $3 RETURNING id)
         INSERT INTO service_points (tenant_id, id, branch_id, area_id, kind, label)
         SELECT $1, $4, b.id, $5, 'TABLE', '{"tr":"x"}' FROM b`,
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

  it('bounds option groups, choices and overrides like OPTION_LIMITS', async () => {
    const t = a.tenantId;
    // attempt commits what succeeds, so every insert gets an id of its own.
    const group = (min: number, max: number) =>
      attempt(
        t,
        'INSERT INTO option_groups (tenant_id, id, name, min_select, max_select) VALUES ($1, $2, \'{"tr":"G"}\', $3, $4)',
        [t, `g${min + 1}-${max + 1}`, min, max],
      );
    for (const [min, max] of [
      [-1, 1],
      [0, 0],
      [2, 1],
      [0, 21],
      [21, 21],
    ] as const)
      expect({ min, max, code: await group(min, max) }).toEqual({ min, max, code: '23514' });
    expect(await group(20, 20)).toBeNull();
    expect(await group(0, 1)).toBeNull();
    expect(
      await attempt(
        t,
        'INSERT INTO option_groups (tenant_id, id, name, min_select, max_select) VALUES ($1, \'Süt\', \'{"tr":"G"}\', 0, 1)',
        [t],
      ),
    ).toBe('23514');
    expect(await attempt(t, 'UPDATE option_choices SET price_delta_minor = -1')).toBe('23514');
    expect(await attempt(t, 'UPDATE option_choices SET position = -1')).toBe('23514');
    expect(await attempt(t, "UPDATE option_choices SET name = '{}'")).toBe('23514');
    expect(
      await attempt(
        t,
        'UPDATE menu_choice_overrides SET price_delta_minor = NULL, available = NULL',
      ),
    ).toBe('23514');
    expect(await attempt(t, 'UPDATE menu_choice_overrides SET price_delta_minor = -1')).toBe(
      '23514',
    );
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
    await withTenant(
      owner,
      a.tenantId,
      () => putSettings(owner, target, { ordering: { notes: true } }),
      { actorId: actor },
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

  it('is written by the database for every insert, update and delete of settings', async () => {
    const t = b.tenantId;
    const scope = b.points['b-2']!.id;
    const actor = randomUUID();
    const run = (sql: string, params: unknown[]) =>
      withTenant(owner, t, () => owner.query(sql, params), { actorId: actor });
    // The writer's version is ignored: the trigger numbers versions from the history.
    await run(
      `INSERT INTO settings (tenant_id, scope_type, scope_id, document, version)
       VALUES ($1, 'POINT', $2, $3, 42)`,
      [t, scope, { ordering: { notes: false } }],
    );
    await run('UPDATE settings SET document = $2, version = 7 WHERE scope_id = $1', [
      scope,
      { ordering: { notes: true } },
    ]);
    await run('DELETE FROM settings WHERE scope_id = $1', [scope]);
    await run(
      `INSERT INTO settings (tenant_id, scope_type, scope_id, document) VALUES ($1, 'POINT', $2, $3)`,
      [t, scope, { ordering: { enabled: false } }],
    );
    const rows = await withTenant(owner, t, async () => {
      const result = await owner.query(
        `SELECT version, old_document, new_document, actor_id FROM settings_history
         WHERE scope_id = $1 ORDER BY version`,
        [scope],
      );
      const current = await owner.query('SELECT version FROM settings WHERE scope_id = $1', [
        scope,
      ]);
      return { history: result.rows, version: current.rows[0]?.version as number };
    });
    const by = { actor_id: actor };
    expect(rows.history).toEqual([
      { version: 1, old_document: null, new_document: { ordering: { notes: false } }, ...by },
      {
        version: 2,
        old_document: { ordering: { notes: false } },
        new_document: { ordering: { notes: true } },
        ...by,
      },
      { version: 3, old_document: { ordering: { notes: true } }, new_document: null, ...by },
      { version: 4, old_document: null, new_document: { ordering: { enabled: false } }, ...by },
    ]);
    expect(rows.version).toBe(4);
  });

  it('takes the actor from the transaction only', async () => {
    const actor = randomUUID();
    const current = () =>
      owner.query<{ actor: string | null }>("SELECT current_setting('qr.actor', true) AS actor");
    const inside = await withTenant(owner, a.tenantId, current, { actorId: actor });
    expect(inside.rows[0]?.actor).toBe(actor);
    const { rows } = await owner.query<{ actor: string | null }>(
      "SELECT current_setting('qr.actor', true) AS actor",
    );
    expect(rows[0]?.actor ?? '').toBe('');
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

  it('cannot close an open visit early, move its activity back or past the database clock', async () => {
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
    expect(await asRuntime(t(), 'UPDATE visits SET point_id = point_id')).toBe('42501');
    const activity = async () =>
      withTenant(owner, t(), async () => {
        const { rows } = await owner.query<{ at: Date; now: Date }>(
          'SELECT last_activity_at AS at, clock_timestamp() AS now FROM visits WHERE id = $1',
          [visit],
        );
        return rows[0]!;
      });
    // A writer's clock ahead of the database is clamped to the database clock.
    const touch = async (sql: string) => {
      const runtime = await connect(db.runtime);
      try {
        await runtime.query('BEGIN');
        await runtime.query("SELECT set_config('qr.tenant', $1, true)", [t()]);
        await runtime.query(sql, [visit]);
        await runtime.query('COMMIT');
      } finally {
        await runtime.end();
      }
    };
    await touch("UPDATE visits SET last_activity_at = now() + interval '1 day' WHERE id = $1");
    const ahead = await activity();
    expect(ahead.at.getTime()).toBeLessThanOrEqual(ahead.now.getTime());
    // And activity never moves back: a stale writer keeps the later value.
    await touch("UPDATE visits SET last_activity_at = now() - interval '1 hour' WHERE id = $1");
    expect((await activity()).at).toEqual(ahead.at);
    expect(
      await asRuntime(
        t(),
        'UPDATE visits SET last_activity_at = statement_timestamp() WHERE id = $1',
        [visit],
      ),
    ).toBeNull();
  });

  it('reads option definitions but cannot write them', async () => {
    for (const table of [
      'option_groups',
      'option_choices',
      'product_option_groups',
      'menu_choice_overrides',
      'line_selections',
    ])
      expect({ table, code: await asRuntime(t(), `SELECT * FROM ${table}`) }).toEqual({
        table,
        code: null,
      });
    for (const sql of [
      'INSERT INTO option_groups (tenant_id, id, name, min_select, max_select) VALUES ($1, \'x\', \'{"tr":"X"}\', 0, 1)',
      "INSERT INTO product_option_groups (tenant_id, product_id, group_id, position) VALUES ($1, 'tea', 'a-seker', 5)",
      "INSERT INTO menu_choice_overrides (tenant_id, menu_id, group_id, choice_id, available) SELECT $1, id, 'a-seker', 'az', false FROM menus",
      'UPDATE option_groups SET min_select = 0 WHERE tenant_id = $1',
      'UPDATE option_choices SET price_delta_minor = 0 WHERE tenant_id = $1',
      'UPDATE menu_choice_overrides SET available = true WHERE tenant_id = $1',
      'DELETE FROM option_choices WHERE tenant_id = $1',
      'DELETE FROM product_option_groups WHERE tenant_id = $1',
      'SELECT id FROM option_choices WHERE tenant_id = $1 FOR SHARE',
    ])
      expect({ sql, code: await asRuntime(t(), sql, [t()]) }).toEqual({ sql, code: '42501' });
    const { rows } = await owner.query(
      `SELECT column_name FROM information_schema.column_privileges
       WHERE grantee = 'qr_runtime' AND table_name = 'line_selections' AND privilege_type = 'INSERT'
       ORDER BY 1`,
    );
    expect(rows.map((r) => r.column_name)).toEqual(
      [
        'choice_id',
        'choice_name',
        'group_id',
        'group_name',
        'line_position',
        'position',
        'price_delta_minor',
        'product_id',
        'round_id',
        'station',
        'tenant_id',
      ].sort(),
    );
  });

  it('cannot write the outbox at all: the database writes round events', async () => {
    const outbox = (type: string, round: string | null, payload: object) =>
      asRuntime(
        t(),
        'INSERT INTO outbox (tenant_id, id, event_type, round_id, payload) VALUES ($1, $2, $3, $4, $5)',
        [t(), randomUUID(), type, round, JSON.stringify(payload)],
      );
    expect(await outbox('STAFF_CALLED', null, {})).toBe('42501');
    expect(await outbox('ROUND_SUBMITTED', randomUUID(), {})).toBe('42501');
    expect(await asRuntime(t(), 'UPDATE outbox SET attempts = 0')).toBe('42501');
    expect(await asRuntime(t(), 'DELETE FROM outbox')).toBe('42501');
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
      'option_groups',
      'option_choices',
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

  it('indexes every foreign key of menu_bindings, settings and the option tables', async () => {
    const { rows } = await owner.query(
      `SELECT indexname FROM pg_indexes
       WHERE tablename IN ('menu_bindings', 'settings', 'option_choices', 'product_option_groups',
                           'menu_choice_overrides', 'line_selections')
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
      'option_choices_product',
      'product_option_groups_group',
      'menu_choice_overrides_choice',
      'line_selections_choice',
      'line_selections_product',
    ])
      expect(names).toContain(expected);
  });
});

describe('row versions', () => {
  // Management-editable tables: the stage D admin API compares `version` with If-Match.
  const VERSIONED = [
    'areas',
    'brands',
    'branches',
    'menu_bindings',
    'menu_choice_overrides',
    'menu_items',
    'menu_sections',
    'menus',
    'option_choices',
    'option_groups',
    'product_option_groups',
    'products',
    'qr_links',
    'service_points',
    'stations',
  ];
  // Operations rows (0009_operations.sql) compared with If-Match by the transition functions.
  // Rounds, tickets and calls take a new version with every update; visits only when they open
  // or close (operations.test.ts).
  const OPERATIONS_VERSIONED = ['rounds', 'service_calls', 'tickets', 'visits'];

  it('exist on every management-editable table, and no role may write them', async () => {
    const { rows } = await owner.query(
      `SELECT table_name::text AS name FROM information_schema.columns
       WHERE table_schema = 'public' AND column_name = 'version' AND data_type = 'integer'
         AND is_nullable = 'NO' ORDER BY 1`,
    );
    // settings keeps its own counter (settings_next_version), settings_history copies it; the
    // migration runner numbers its files.
    expect(rows.map((r) => r.name as string).sort()).toEqual(
      [
        ...VERSIONED,
        ...OPERATIONS_VERSIONED,
        'schema_migrations',
        'settings',
        'settings_history',
      ].sort(),
    );
    const writable = await owner.query(
      `SELECT r.role, t.name FROM unnest($1::text[]) AS t(name),
         unnest(ARRAY['qr_runtime', 'qr_worker', 'qr_directory', 'qr_staff']) AS r(role)
       WHERE has_column_privilege(r.role, t.name, 'version', 'INSERT')
          OR has_column_privilege(r.role, t.name, 'version', 'UPDATE')`,
      [[...VERSIONED, ...OPERATIONS_VERSIONED]],
    );
    expect(writable.rows).toEqual([]);
  });

  it('start at 1 and grow by one with every update, whatever the writer sends', async () => {
    const v = await writeTenant(owner, definition('v'));
    await withTenant(owner, v.tenantId, async () => {
      for (const table of VERSIONED) {
        const read = async () =>
          (
            await owner.query<{ n: number; total: number; top: number }>(
              `SELECT count(*)::int AS n, coalesce(sum(version), 0)::int AS total,
                      coalesce(max(version), 0)::int AS top FROM ${table}`,
            )
          ).rows[0]!;
        const before = await read();
        expect({ table, rows: before.n > 0, top: before.top }).toEqual({
          table,
          rows: true,
          top: 1,
        });
        // A writer that names the column still gets the next version, not its value.
        await owner.query(`UPDATE ${table} SET version = 1000`);
        await owner.query(`UPDATE ${table} SET version = version`);
        const after = await read();
        expect({ table, total: after.total, top: after.top }).toEqual({
          table,
          total: before.total + 2 * before.n,
          top: 3,
        });
      }
      const brand = randomUUID();
      const inserted = await owner.query<{ version: number }>(
        `INSERT INTO brands (tenant_id, id, name, version) VALUES ($1, $2, 'Yeni', 42)
         RETURNING version`,
        [v.tenantId, brand],
      );
      expect(inserted.rows).toEqual([{ version: 1 }]);
    });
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
    // A bound menu is not archived (menus_bound): the point is moved back to the main menu first.
    const archive = () =>
      withTenant(owner, t, () =>
        owner.query('UPDATE menus SET archived_at = now() WHERE id = $1', [second]),
      );
    await expect(archive()).rejects.toMatchObject({ code: '23514', constraint: 'menus_bound' });
    await withTenant(owner, t, () => bindMenu(owner, t, 'POINT', point.id, a.menus.main));
    expect(await bindings(t, point.id)).toEqual([a.menus.main]);
    await archive();
    await expect(
      withTenant(owner, t, () => bindMenu(owner, t, 'POINT', point.id, second)),
    ).rejects.toThrow(/not found or archived/);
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

describe('branch currency', () => {
  const changeTo = async (client: pg.Client, tenant: string, branch: string, currency: string) => {
    try {
      await withTenant(client, tenant, () =>
        client.query('UPDATE branches SET currency = $2 WHERE id = $1', [branch, currency]),
      );
      return null;
    } catch (error) {
      const { code, constraint } = error as { code?: string; constraint?: string };
      return { code, constraint };
    }
  };
  const closeAll = (tenant: string) =>
    withTenant(owner, tenant, () =>
      owner.query(
        'UPDATE visits SET closed_at = greatest(now(), last_activity_at) WHERE closed_at IS NULL',
      ),
    );

  it('cannot change while a visit of the branch is open', async () => {
    const d = await writeTenant(owner, definition('d'));
    const branch = d.points['d-1']!.branchId;
    const refused = { code: '23514', constraint: 'branches_currency_open_visit' };
    expect(await changeTo(owner, d.tenantId, branch, 'EUR')).toEqual(refused);
    // Writing the same currency again is no change.
    expect(await changeTo(owner, d.tenantId, branch, 'TRY')).toBeNull();
    // Other tenants' open visits (a, b) do not count.
    await closeAll(d.tenantId);
    expect(await changeTo(owner, d.tenantId, branch, 'EUR')).toBeNull();
    await withTenant(owner, d.tenantId, () => openVisit(owner, d.tenantId, d.points['d-2']!.id));
    expect(await changeTo(owner, d.tenantId, branch, 'GBP')).toEqual(refused);
  });

  it('serialises a visit being opened with a change of its branch currency', async () => {
    const e = await writeTenant(owner, definition('e'));
    const branch = e.points['e-1']!.branchId;
    const point = e.points['e-1']!.id;
    await closeAll(e.tenantId);
    const [first, second] = [await connect(db.owner), await connect(db.owner)];
    const begin = async (client: pg.Client) => {
      await client.query('BEGIN');
      await client.query("SELECT set_config('qr.tenant', $1, true)", [e.tenantId]);
    };
    /** Resolves once `pid` waits for a lock, without sleeping on the wall clock. */
    const waiting = async (pid: number) => {
      for (let i = 0; i < 100; i++) {
        const { rows } = await owner.query(
          "SELECT 1 FROM pg_stat_activity WHERE pid = $1 AND wait_event_type = 'Lock'",
          [pid],
        );
        if (rows.length) return true;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      return false;
    };
    const pid = async (client: pg.Client) =>
      (await client.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid;
    const blocked = await pid(second);
    try {
      // A change in flight first: the visit waits, then opens under the new currency.
      await begin(first);
      await first.query('UPDATE branches SET currency = $2 WHERE id = $1', [branch, 'EUR']);
      await begin(second);
      const opening = openVisit(second, e.tenantId, point);
      expect(await waiting(blocked)).toBe(true);
      await first.query('COMMIT');
      const visit = await opening;
      await second.query('COMMIT');
      expect(visit).toEqual(expect.any(String));
      // A visit being opened first: the change waits, then sees it and is refused.
      await closeAll(e.tenantId);
      await begin(first);
      await openVisit(first, e.tenantId, point);
      await begin(second);
      const changing = second
        .query('UPDATE branches SET currency = $2 WHERE id = $1', [branch, 'TRY'])
        .then(
          () => null,
          (error: { code?: string; constraint?: string }) => ({
            code: error.code,
            constraint: error.constraint,
          }),
        );
      expect(await waiting(blocked)).toBe(true);
      await first.query('COMMIT');
      expect(await changing).toEqual({
        code: '23514',
        constraint: 'branches_currency_open_visit',
      });
      await second.query('ROLLBACK');
    } finally {
      await first.end();
      await second.end();
    }
    const { rows } = await withTenant(owner, e.tenantId, () =>
      owner.query('SELECT currency FROM branches WHERE id = $1', [branch]),
    );
    expect(rows).toEqual([{ currency: 'EUR' }]);
  });
  it('changes only under READ COMMITTED, where its check sees visits committed meanwhile', async () => {
    const g = await writeTenant(owner, definition('g'));
    const branch = g.points['g-1']!.branchId;
    await closeAll(g.tenantId);
    const other = await connect(db.owner);
    const change = async (isolation: string, currency: string) => {
      try {
        await other.query('BEGIN ISOLATION LEVEL ' + isolation);
        await other.query("SELECT set_config('qr.tenant', $1, true)", [g.tenantId]);
        await other.query('UPDATE branches SET currency = $2 WHERE id = $1', [branch, currency]);
        await other.query('COMMIT');
        return null;
      } catch (error) {
        await other.query('ROLLBACK');
        const { code, constraint } = error as { code?: string; constraint?: string };
        return { code, constraint };
      }
    };
    try {
      // With no visit open the change is fine, but only where the check can be trusted.
      const refused = { code: '23514', constraint: 'branches_currency_read_committed' };
      expect(await change('REPEATABLE READ', 'EUR')).toEqual(refused);
      expect(await change('SERIALIZABLE', 'EUR')).toEqual(refused);
      // Writing the same currency is no change, at any level.
      expect(await change('REPEATABLE READ', 'TRY')).toBeNull();
      expect(await change('READ COMMITTED', 'EUR')).toBeNull();
    } finally {
      await other.end();
    }
  });
});

describe('branch of areas and points', () => {
  it('cannot change after insert; a point changes its area only within its branch', async () => {
    const base = definition('h');
    const [brand] = base.brands;
    const [branch] = brand!.branches;
    const h = await writeTenant(owner, {
      ...base,
      brands: [
        {
          ...brand!,
          branches: [
            branch!,
            {
              ...branch!,
              name: 'Şube 2',
              currency: 'EUR',
              areas: [
                { name: 'Salon', points: [{ alias: 'h-x', label: { tr: 'X 1' }, kind: 'TABLE' }] },
              ],
            },
          ],
        },
      ],
    });
    const [here, garden, there] = [h.points['h-1']!, h.points['h-2']!, h.points['h-x']!];
    const refused = (table: string) => ({ code: '23514', constraint: table + '_branch_fixed' });
    const run = async (sql: string, params: unknown[]) => {
      try {
        await withTenant(owner, h.tenantId, () => owner.query(sql, params));
        return null;
      } catch (error) {
        const { code, constraint } = error as { code?: string; constraint?: string };
        return { code, constraint };
      }
    };
    // Moving a point with its open visit into a EUR branch would bypass the currency guard.
    expect(
      await run('UPDATE service_points SET branch_id = $2, area_id = $3 WHERE id = $1', [
        here.id,
        there.branchId,
        there.areaId,
      ]),
    ).toEqual(refused('service_points'));
    expect(
      await run('UPDATE service_points SET branch_id = $2, area_id = NULL WHERE id = $1', [
        here.id,
        there.branchId,
      ]),
    ).toEqual(refused('service_points'));
    // An empty area cannot move either.
    const empty = randomUUID();
    await run('INSERT INTO areas (tenant_id, id, branch_id, name) VALUES ($1, $2, $3, $4)', [
      h.tenantId,
      empty,
      here.branchId,
      'Teras',
    ]);
    expect(
      await run('UPDATE areas SET branch_id = $2 WHERE id = $1', [empty, there.branchId]),
    ).toEqual(refused('areas'));
    // Another area of the same branch is fine; one of another branch is not (foreign key).
    expect(
      await run('UPDATE service_points SET area_id = $2 WHERE id = $1', [here.id, garden.areaId]),
    ).toBeNull();
    expect(
      await run('UPDATE service_points SET area_id = $2 WHERE id = $1', [here.id, there.areaId]),
    ).toMatchObject({ code: '23503' });
    // Writing the same branch again is no move.
    expect(
      await run('UPDATE service_points SET branch_id = branch_id WHERE id = $1', [here.id]),
    ).toBeNull();
    expect(await run('UPDATE areas SET branch_id = branch_id WHERE id = $1', [empty])).toBeNull();
  });
});

describe('rounds at the database', () => {
  // Its own tenant: a second, unbound menu and a second branch with another currency.
  let c: WrittenTenant;
  let visitId: string;
  let guestId: string;
  const point = () => c.points['c-1']!;
  beforeAll(async () => {
    const base = definition('c');
    const [brand] = base.brands;
    const [branch] = brand!.branches;
    c = await writeTenant(owner, {
      ...base,
      menus: [...base.menus, { ...base.menus[0]!, key: 'other', name: 'Diğer' }],
      brands: [
        {
          ...brand!,
          branches: [
            branch!,
            {
              ...branch!,
              name: 'Şube 2',
              currency: 'EUR',
              areas: [
                { name: 'Salon', points: [{ alias: 'c-x', label: { tr: 'X 1' }, kind: 'TABLE' }] },
              ],
            },
          ],
        },
      ],
    });
    ({ visitId, guestId } = await session(point().id));
  });

  /** An open visit at the point with a live guest session, written by the owner. */
  async function session(pointId: string) {
    return withTenant(owner, c.tenantId, async () => {
      // A busy visit is never closed (close_guard, 0009_operations.sql): its rounds were accepted
      // at commit and their tickets are still live, so they are ended first.
      await owner.query(
        `UPDATE tickets SET state = 'CANCELLED', cancelled_at = now(), cancel_reason = 'test'
         WHERE state IN ('NEW', 'IN_PROGRESS', 'READY') AND visit_id IN (
           SELECT id FROM visits WHERE point_id = $1 AND closed_at IS NULL)`,
        [pointId],
      );
      await owner.query(
        `UPDATE rounds SET state = 'REJECTED', ended_at = now(), end_reason = 'test'
         WHERE state IN ('AWAITING_STAFF', 'AWAITING_ROOM_APPROVAL', 'AWAITING_PAYMENT')
           AND visit_id IN (SELECT id FROM visits WHERE point_id = $1 AND closed_at IS NULL)`,
        [pointId],
      );
      await owner.query(
        `UPDATE visits SET closed_at = greatest(now(), last_activity_at)
         WHERE point_id = $1 AND closed_at IS NULL`,
        [pointId],
      );
      const visit = await openVisit(owner, c.tenantId, pointId);
      const guest = randomUUID();
      await owner.query(
        'INSERT INTO guests (tenant_id, id, visit_id, token_hash) VALUES ($1, $2, $3, $4)',
        [c.tenantId, guest, visit, randomUUID().replaceAll('-', '').padEnd(64, '0')],
      );
      return { visitId: visit, guestId: guest };
    });
  }

  interface Forged {
    readonly [column: string]: unknown;
  }

  /**
   * Inserts a round as qr_runtime, the guest API's role, with `lines` lines of 5000 each, and
   * commits. Returns the SQLSTATE and constraint of the failure, or the stored round.
   */
  async function submit(forged: Forged = {}, lines = 1, selections: Forged[] = []) {
    const id = randomUUID();
    const row: Forged = {
      tenant_id: c.tenantId,
      id,
      visit_id: visitId,
      guest_id: guestId,
      point_id: point().id,
      menu_id: c.menus.main,
      // The guest API always confirms one (rounds_currency_confirmed).
      currency: 'TRY',
      request_key: randomUUID(),
      fingerprint: 'f',
      payment_method: 'PAY_LATER',
      settings_version: '0'.repeat(32),
      settings: {},
      state: 'AWAITING_STAFF',
      total_minor: 5000 * Math.max(lines, 1),
      note: '',
      ...forged,
    };
    const columns = Object.keys(row);
    const runtime = await connect(db.runtime);
    try {
      await runtime.query('BEGIN');
      await runtime.query("SELECT set_config('qr.tenant', $1, true)", [c.tenantId]);
      await runtime.query(
        `INSERT INTO rounds (${columns.join(', ')})
         VALUES (${columns.map((_, i) => '$' + (i + 1)).join(', ')})`,
        Object.values(row),
      );
      for (let i = 0; i < lines; i++)
        await runtime.query(
          `INSERT INTO lines (tenant_id, round_id, position, product_id, name, base_minor,
             unit_minor, tax_rate_bp, station, quantity, note)
           VALUES ($1, $2, $3, 'tea', 'Çay', 5000, 5000, 1000, 'BAR', 1, '')`,
          [c.tenantId, id, i],
        );
      for (const forgedSelection of selections) await insertSelection(runtime, id, forgedSelection);
      await runtime.query('COMMIT');
      return { id };
    } catch (error) {
      const { code, constraint } = error as { code?: string; constraint?: string };
      return { code, constraint };
    } finally {
      await runtime.end();
    }
  }

  /** One line_selections row on line 0 of `roundId`, as qr_runtime. */
  async function insertSelection(runtime: pg.Client, roundId: string, forged: Forged = {}) {
    const row: Forged = {
      tenant_id: c.tenantId,
      round_id: roundId,
      line_position: 0,
      position: 0,
      group_id: 'c-seker',
      choice_id: 'az',
      group_name: 'Şeker',
      choice_name: 'Az şekerli',
      price_delta_minor: 0,
      product_id: 'tea',
      station: 'BAR',
      ...forged,
    };
    const columns = Object.keys(row);
    await runtime.query(
      `INSERT INTO line_selections (${columns.join(', ')})
       VALUES (${columns.map((_, i) => '$' + (i + 1)).join(', ')})`,
      Object.values(row),
    );
  }

  const stored = (id: string) =>
    withTenant(owner, c.tenantId, async () => {
      const round = await owner.query(
        'SELECT branch_id, area_id, point_label, currency FROM rounds WHERE id = $1',
        [id],
      );
      const events = await owner.query(
        'SELECT event_type, payload FROM outbox WHERE round_id = $1 ORDER BY event_type DESC',
        [id],
      );
      return { round: round.rows[0], events: events.rows };
    });

  it('derives place and currency from the point and writes its own ROUND_SUBMITTED event', async () => {
    const result = await submit({}, 2);
    expect(result).toEqual({ id: expect.any(String) });
    const { round, events } = await stored(result.id!);
    expect(round).toEqual({
      branch_id: point().branchId,
      area_id: point().areaId,
      point_label: 'Masa 1',
      currency: 'TRY',
    });
    expect(events).toEqual([
      {
        event_type: 'ROUND_SUBMITTED',
        payload: {
          roundId: result.id,
          visitId,
          pointId: point().id,
          totalMinor: 10000,
          state: 'AWAITING_STAFF',
        },
      },
      // The test tenant asks for no staff approval: accepted at commit (release_round), with
      // its own event (0009_operations.sql).
      {
        event_type: 'ROUND_ACCEPTED',
        payload: {
          roundId: result.id,
          visitId,
          pointId: point().id,
          totalMinor: 10000,
          state: 'ACCEPTED',
          actor: null,
          reason: null,
        },
      },
    ]);
  });

  it('copies the point label in the branch default locale, else its first entry', async () => {
    const relabel = (label: object) =>
      withTenant(owner, c.tenantId, () =>
        owner.query('UPDATE service_points SET label = $1 WHERE id = $2', [
          JSON.stringify(label),
          point().id,
        ]),
      );
    try {
      await relabel({ en: 'Table 1', tr: 'Salon 1' });
      expect((await stored((await submit()).id!)).round.point_label).toBe('Salon 1');
      await relabel({ en: 'Table 1', de: 'Tisch 1' });
      expect((await stored((await submit()).id!)).round.point_label).toBe('Tisch 1');
      // Code unit order, as localize() sorts: '-' comes before 'g', so en-GB precedes eng, while
      // a linguistic collation that ignores punctuation would put eng first.
      await relabel({ eng: 'English 1', 'en-GB': 'British 1' });
      expect((await stored((await submit()).id!)).round.point_label).toBe('British 1');
    } finally {
      await relabel({ tr: 'Masa 1' });
    }
  });

  it('cannot choose branch, area or label: no grant for them', async () => {
    for (const forged of [
      { branch_id: c.points['c-x']!.branchId },
      { point_label: 'VIP' },
      { area_id: null },
    ])
      expect(await submit(forged)).toEqual({ code: '42501', constraint: undefined });
  });

  it('takes a confirmed currency only when it is the branch currency', async () => {
    const confirmed = await submit({ currency: 'TRY' });
    expect(confirmed).toEqual({ id: expect.any(String) });
    expect((await stored(confirmed.id!)).round.currency).toBe('TRY');
    for (const currency of ['EUR', 'USD'])
      expect(await submit({ currency })).toEqual({
        code: '23514',
        constraint: 'rounds_confirmed_currency',
      });
  });

  it('needs the confirmed currency from the guest API; other writers may leave it to the branch', async () => {
    expect(await submit({ currency: null })).toEqual({
      code: '23514',
      constraint: 'rounds_currency_confirmed',
    });
    const id = randomUUID();
    await withTenant(owner, c.tenantId, async () => {
      await owner.query(
        `INSERT INTO rounds (tenant_id, id, visit_id, guest_id, point_id, menu_id, request_key,
           fingerprint, payment_method, settings_version, settings, state, total_minor, note)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'f', 'PAY_LATER', $8, '{}', 'AWAITING_STAFF', 5000, '')`,
        [c.tenantId, id, visitId, guestId, point().id, c.menus.main, randomUUID(), '0'.repeat(32)],
      );
      await owner.query(
        `INSERT INTO lines (tenant_id, round_id, position, product_id, name, base_minor,
           unit_minor, tax_rate_bp, station, quantity, note)
         VALUES ($1, $2, 0, 'tea', 'Çay', 5000, 5000, 1000, 'BAR', 1, '')`,
        [c.tenantId, id],
      );
    });
    expect((await stored(id)).round.currency).toBe('TRY');
  });

  it('holds the visit row while a round is being admitted, so closing it waits', async () => {
    // A second connection with a short lock_timeout either waits (and gives up) or, once the
    // other side committed, is refused: never a round in a visit closed under it.
    // A fresh visit: the earlier rounds of this one are accepted and would keep it open.
    ({ visitId, guestId } = await session(point().id));
    const [inserter, closer] = [await connect(db.runtime), await connect(db.owner)];
    const begin = async (client: pg.Client) => {
      await client.query('BEGIN');
      await client.query("SELECT set_config('qr.tenant', $1, true)", [c.tenantId]);
      await client.query("SET LOCAL lock_timeout = '300ms'");
    };
    const insertRound = () =>
      inserter.query(
        `INSERT INTO rounds (tenant_id, id, visit_id, guest_id, point_id, menu_id, currency,
           request_key, fingerprint, payment_method, settings_version, settings, state,
           total_minor, note)
         VALUES ($1, $2, $3, $4, $5, $6, 'TRY', $7, 'f', 'PAY_LATER', $8, '{}', 'AWAITING_STAFF',
           5000, '')`,
        [
          c.tenantId,
          randomUUID(),
          visitId,
          guestId,
          point().id,
          c.menus.main,
          randomUUID(),
          '0'.repeat(32),
        ],
      );
    const closeVisitNow = () =>
      closer.query(
        'UPDATE visits SET closed_at = greatest(now(), last_activity_at) WHERE id = $1',
        [visitId],
      );
    const failure = (error: { code?: string; constraint?: string }) => ({
      code: error.code,
      constraint: error.constraint,
    });
    try {
      // A round being admitted first: closing the visit has to wait for it.
      await begin(inserter);
      await insertRound();
      await begin(closer);
      expect(await closeVisitNow().then(() => null, failure)).toEqual({
        code: '55P03',
        constraint: undefined,
      });
      await closer.query('ROLLBACK');
      await inserter.query('ROLLBACK');
      // A close in flight first: the round waits for it ...
      await begin(closer);
      await closeVisitNow();
      await begin(inserter);
      expect(await insertRound().then(() => null, failure)).toEqual({
        code: '55P03',
        constraint: undefined,
      });
      await inserter.query('ROLLBACK');
      // ... and once it committed, is refused.
      await closer.query('COMMIT');
      await begin(inserter);
      expect(await insertRound().then(() => null, failure)).toEqual({
        code: '23514',
        constraint: 'rounds_open_visit',
      });
      await inserter.query('ROLLBACK');
    } finally {
      await inserter.end();
      await closer.end();
    }
    ({ visitId, guestId } = await session(point().id));
  });

  it('keeps a request key unique per visit, whichever of its sessions sends it', async () => {
    const key = randomUUID();
    expect(await submit({ request_key: key })).toEqual({ id: expect.any(String) });
    const sibling = randomUUID();
    await withTenant(owner, c.tenantId, () =>
      owner.query(
        'INSERT INTO guests (tenant_id, id, visit_id, token_hash) VALUES ($1, $2, $3, $4)',
        [c.tenantId, sibling, visitId, randomUUID().replaceAll('-', '').padEnd(64, '1')],
      ),
    );
    expect(await submit({ request_key: key, guest_id: sibling })).toEqual({
      code: '23505',
      constraint: 'rounds_request_key_per_visit',
    });
    expect(await submit({ guest_id: sibling })).toEqual({ id: expect.any(String) });
    // The next visit at the point may use the key again.
    ({ visitId, guestId } = await session(point().id));
    expect(await submit({ request_key: key })).toEqual({ id: expect.any(String) });
  });

  it('refuses a closed visit, another point, a dead session or another visit', async () => {
    const other = await session(c.points['c-2']!.id);
    expect(await submit({ point_id: c.points['c-2']!.id })).toEqual({
      code: '23514',
      constraint: 'rounds_open_visit',
    });
    expect(await submit({ visit_id: other.visitId, guest_id: other.guestId })).toEqual({
      code: '23514',
      constraint: 'rounds_open_visit',
    });
    expect(await submit({ guest_id: other.guestId })).toEqual({
      code: '23514',
      constraint: 'rounds_live_guest',
    });
    await withTenant(owner, c.tenantId, () =>
      owner.query(
        `UPDATE guests SET created_at = now() - interval '5 hours',
           expires_at = now() - interval '1 minute' WHERE id = $1`,
        [guestId],
      ),
    );
    expect(await submit()).toEqual({ code: '23514', constraint: 'rounds_live_guest' });
    ({ visitId, guestId } = await session(point().id));
    const closed = { visitId, guestId };
    await withTenant(owner, c.tenantId, () => closeVisit(owner, closed.visitId));
    expect(await submit()).toEqual({ code: '23514', constraint: 'rounds_open_visit' });
    ({ visitId, guestId } = await session(point().id));
    expect(await submit()).toEqual({ id: expect.any(String) });
  });

  it('refuses a menu that is not bound to the point now', async () => {
    expect(await submit({ menu_id: c.menus.other })).toEqual({
      code: '23514',
      constraint: 'rounds_bound_menu',
    });
    await withTenant(owner, c.tenantId, () =>
      bindMenu(owner, c.tenantId, 'POINT', point().id, c.menus.other),
    );
    expect(await submit()).toEqual({ code: '23514', constraint: 'rounds_bound_menu' });
    expect(await submit({ menu_id: c.menus.other })).toEqual({ id: expect.any(String) });
  });

  it('starts in the state its payment method implies, as initialRoundState says', async () => {
    for (const method of PAYMENT_METHODS)
      for (const state of ['AWAITING_PAYMENT', 'AWAITING_ROOM_APPROVAL', 'AWAITING_STAFF']) {
        const result = await submit({ payment_method: method, state, menu_id: c.menus.other });
        if (state === initialRoundState(method)) expect(result).toEqual({ id: expect.any(String) });
        else expect(result).toEqual({ code: '23514', constraint: 'rounds_state_follows_method' });
      }
  });

  it('commits only when the total is the sum of at least one line', async () => {
    const menu = { menu_id: c.menus.other };
    expect(await submit({ ...menu, total_minor: 1 })).toEqual({
      code: '23514',
      constraint: 'rounds_total_matches_lines',
    });
    // Without staff approval the round is released at commit first, and a release needs lines.
    expect(await submit({ ...menu, total_minor: 5000 }, 0)).toEqual({
      code: '23514',
      constraint: 'rounds_released_without_lines',
    });
    expect(
      await submit(
        { ...menu, total_minor: 5000, settings: { ordering: { staffApproval: true } } },
        0,
      ),
    ).toEqual({ code: '23514', constraint: 'rounds_total_matches_lines' });
    expect(await submit({ ...menu, total_minor: 5000 }, 2)).toEqual({
      code: '23514',
      constraint: 'rounds_total_matches_lines',
    });
    // The owner cannot change a committed round behind the lines' back either.
    const { id } = await submit(menu);
    expect(await attempt(c.tenantId, 'UPDATE rounds SET total_minor = 1 WHERE id = $1', [id])).toBe(
      '23514',
    );
    expect(await attempt(c.tenantId, 'DELETE FROM lines WHERE round_id = $1', [id])).toBe('23514');
  });

  it('never lets the runtime change or remove rounds and lines', async () => {
    const { id } = await submit({ menu_id: c.menus.other });
    const runtime = await connect(db.runtime);
    try {
      for (const sql of [
        'UPDATE rounds SET note = note WHERE id = $1',
        'DELETE FROM rounds WHERE id = $1',
        'UPDATE lines SET quantity = quantity WHERE round_id = $1',
        'DELETE FROM lines WHERE round_id = $1',
        'UPDATE line_selections SET choice_name = choice_name WHERE round_id = $1',
        'DELETE FROM line_selections WHERE round_id = $1',
        'INSERT INTO outbox (tenant_id, id, event_type, payload) SELECT tenant_id, id, $1, $2 FROM rounds LIMIT 0',
      ]) {
        await runtime.query('BEGIN');
        await runtime.query("SELECT set_config('qr.tenant', $1, true)", [c.tenantId]);
        const params: unknown[] = sql.includes('$2') ? ['X', '{}'] : [id];
        await expect(runtime.query(sql, params)).rejects.toMatchObject({ code: '42501' });
        await runtime.query('ROLLBACK');
      }
    } finally {
      await runtime.end();
    }
  });

  it('stores line selections in the round transaction, within bounds and the tenant', async () => {
    const menu = { menu_id: c.menus.other };
    expect(await submit(menu, 1, [{}, { position: 1, choice_id: 'az' }])).toEqual({
      code: '23505',
      constraint: 'line_selections_choice_once',
    });
    expect(await submit(menu, 1, [{ position: 20 }])).toMatchObject({ code: '23514' });
    expect(await submit(menu, 1, [{ price_delta_minor: -1 }])).toMatchObject({ code: '23514' });
    expect(await submit(menu, 1, [{ group_name: ' ' }])).toMatchObject({ code: '23514' });
    expect(await submit(menu, 1, [{ station: null }])).toEqual({
      code: '23514',
      constraint: 'line_selections_component',
    });
    expect(await submit(menu, 1, [{ station: 'bar' }])).toMatchObject({ code: '23514' });
    // A line that does not exist is refused by admission (the foreign key backs it up).
    expect(await submit(menu, 1, [{ line_position: 1 }])).toEqual({
      code: '23514',
      constraint: 'line_selections_with_round',
    });
    expect(await submit(menu, 1, [{ group_id: 'a-seker' }])).toMatchObject({ code: '23503' });
    // Another tenant's round is invisible, so the admission trigger refuses before RLS would.
    expect(await submit(menu, 1, [{ tenant_id: a.tenantId }])).toEqual({
      code: '23514',
      constraint: 'line_selections_with_round',
    });
    const { id } = await submit(menu, 1, [{}]);
    expect(id).toEqual(expect.any(String));
    // Nothing is added to a recorded line later, not even a free choice.
    const runtime = await connect(db.runtime);
    try {
      await runtime.query('BEGIN');
      await runtime.query("SELECT set_config('qr.tenant', $1, true)", [c.tenantId]);
      await expect(insertSelection(runtime, id!, { position: 1 })).rejects.toMatchObject({
        code: '23514',
        constraint: 'line_selections_with_round',
      });
      await runtime.query('ROLLBACK');
    } finally {
      await runtime.end();
    }
  });

  it('refuses selections for a line recorded earlier, even after its round was updated', async () => {
    const { id } = await submit({ menu_id: c.menus.other });
    // The owner rewrites the round in a later transaction (its xmin becomes this transaction),
    // then tries to attach a selection to the old line in the same transaction.
    const result = await withTenant(owner, c.tenantId, async () => {
      await owner.query('UPDATE rounds SET note = note WHERE id = $1', [id]);
      return insertSelection(owner, id!).then(
        () => null,
        (error: { code?: string; constraint?: string }) => ({
          code: error.code,
          constraint: error.constraint,
        }),
      );
    }).catch((error: { code?: string; constraint?: string }) => ({
      code: error.code,
      constraint: error.constraint,
    }));
    expect(result).toEqual({ code: '23514', constraint: 'line_selections_with_round' });
    // A recorded line cannot be rewritten either (which would also renew its xmin).
    expect(
      await attempt(c.tenantId, 'UPDATE lines SET note = note WHERE round_id = $1', [id]),
    ).toBe('42501');
  });

  it('refuses a line priced below its base', async () => {
    const runtime = await connect(db.runtime);
    try {
      await runtime.query('BEGIN');
      await runtime.query("SELECT set_config('qr.tenant', $1, true)", [c.tenantId]);
      await expect(
        runtime.query(
          `INSERT INTO lines (tenant_id, round_id, position, product_id, name, base_minor,
             unit_minor, tax_rate_bp, station, quantity, note)
           VALUES ($1, $2, 0, 'tea', 'Çay', 5000, 4999, 1000, 'BAR', 1, '')`,
          [c.tenantId, randomUUID()],
        ),
      ).rejects.toMatchObject({ code: '23514', constraint: 'lines_unit_covers_base' });
      await runtime.query('ROLLBACK');
    } finally {
      await runtime.end();
    }
  });
});

describe('guest API role across tenants', () => {
  it('cannot read or write rounds, lines, visits or sessions of another tenant', async () => {
    // Tenant b has an open visit with a session and a recorded round (written by the owner).
    const theirs = b.points['b-1']!;
    const free = b.points['b-2']!;
    const placed = await withTenant(owner, b.tenantId, async () => {
      const { rows } = await owner.query<{ id: string }>(
        'SELECT id FROM visits WHERE point_id = $1 AND closed_at IS NULL',
        [theirs.id],
      );
      const visit = rows[0]!.id;
      await owner.query(
        `UPDATE visits SET closed_at = greatest(now(), last_activity_at)
         WHERE point_id = $1 AND closed_at IS NULL`,
        [free.id],
      );
      const guest = randomUUID();
      await owner.query(
        'INSERT INTO guests (tenant_id, id, visit_id, token_hash) VALUES ($1, $2, $3, $4)',
        [b.tenantId, guest, visit, randomUUID().replaceAll('-', '').padEnd(64, '2')],
      );
      const round = randomUUID();
      await owner.query(
        `INSERT INTO rounds (tenant_id, id, visit_id, guest_id, point_id, menu_id, request_key,
           fingerprint, payment_method, settings_version, settings, state, total_minor, note)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'f', 'PAY_LATER', $8, '{}', 'AWAITING_STAFF', 5000, '')`,
        [b.tenantId, round, visit, guest, theirs.id, b.menus.main, randomUUID(), '0'.repeat(32)],
      );
      await owner.query(
        `INSERT INTO lines (tenant_id, round_id, position, product_id, name, base_minor,
           unit_minor, tax_rate_bp, station, quantity, note)
         VALUES ($1, $2, 0, 'tea', 'Çay', 5000, 5000, 1000, 'BAR', 1, '')`,
        [b.tenantId, round],
      );
      return { visit, guest, round };
    });
    const count = (table: string) => `SELECT count(*)::int AS n FROM ${table} WHERE tenant_id = $1`;
    const tables = ['rounds', 'lines', 'visits', 'guests'];
    for (const table of tables) {
      const { rows } = await withTenant(owner, b.tenantId, () =>
        owner.query(count(table), [b.tenantId]),
      );
      expect({ table, theirs: rows[0].n > 0 }).toEqual({ table, theirs: true });
    }

    /** One statement as qr_runtime in tenant a's context: its SQLSTATE or the rows it touched. */
    const asA = async (sql: string, params: unknown[]) => {
      const runtime = await connect(db.runtime);
      try {
        await runtime.query('BEGIN');
        await runtime.query("SELECT set_config('qr.tenant', $1, true)", [a.tenantId]);
        const result = await runtime.query(sql, params);
        return { rows: result.rows as unknown[], count: result.rowCount };
      } catch (error) {
        return { code: (error as { code?: string }).code };
      } finally {
        await runtime.end();
      }
    };
    for (const table of tables)
      expect({ table, seen: await asA(count(table), [b.tenantId]) }).toEqual({
        table,
        seen: { rows: [{ n: 0 }], count: 1 },
      });
    expect(
      await asA('UPDATE visits SET last_activity_at = clock_timestamp() WHERE tenant_id = $1', [
        b.tenantId,
      ]),
    ).toEqual({ rows: [], count: 0 });
    expect(
      await asA(
        "INSERT INTO visits (tenant_id, id, point_id, mode, idle_minutes) VALUES ($1, $2, $3, 'AUTO', 30)",
        [b.tenantId, randomUUID(), free.id],
      ),
    ).toEqual({ code: '42501' });
    expect(
      await asA(
        'INSERT INTO guests (tenant_id, id, visit_id, token_hash) VALUES ($1, $2, $3, $4)',
        [b.tenantId, randomUUID(), placed.visit, randomUUID().replaceAll('-', '').padEnd(64, '3')],
      ),
    ).toEqual({ code: '42501' });
    expect(
      await asA(
        `INSERT INTO lines (tenant_id, round_id, position, product_id, name, base_minor,
           unit_minor, tax_rate_bp, station, quantity, note)
         VALUES ($1, $2, 1, 'tea', 'Çay', 5000, 5000, 1000, 'BAR', 1, '')`,
        [b.tenantId, placed.round],
      ),
    ).toEqual({ code: '42501' });
    // Its admission cannot even see the other tenant's visit.
    expect(
      await asA(
        `INSERT INTO rounds (tenant_id, id, visit_id, guest_id, point_id, menu_id, currency,
           request_key, fingerprint, payment_method, settings_version, settings, state,
           total_minor, note)
         VALUES ($1, $2, $3, $4, $5, $6, 'TRY', $7, 'f', 'PAY_LATER', $8, '{}', 'AWAITING_STAFF',
           5000, '')`,
        [
          b.tenantId,
          randomUUID(),
          placed.visit,
          placed.guest,
          theirs.id,
          b.menus.main,
          randomUUID(),
          '0'.repeat(32),
        ],
      ),
    ).toMatchObject({ code: expect.stringMatching(/^(23514|42501)$/) });
  });
});
