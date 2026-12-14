import { createHash, randomUUID } from 'node:crypto';
import { STAFF_ACTIONS, STAFF_ROLES, can, type StaffAction, type StaffRole } from '@qr/domain';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hashQrToken, withTenant, writeTenant, type WrittenTenant } from '../../src/index.js';
import {
  failure,
  firstOwner,
  inStaff,
  login,
  member,
  placeRound,
  select,
  smallTenant,
  type Login,
  type StaffUser,
} from './staff-support.js';
import { connect, migrateScratch, scratchDatabase, type Scratch } from './support.js';

/**
 * What qr_staff may do, table by table: the action that admits reading and writing it (as in
 * @qr/domain) and a column it may update. Every other public table is closed to it.
 */
const WRITES: Readonly<Record<string, { action: StaffAction; column: string }>> = {
  brands: { action: 'structure.write', column: 'name' },
  branches: { action: 'structure.write', column: 'name' },
  areas: { action: 'structure.write', column: 'name' },
  service_points: { action: 'structure.write', column: 'label' },
  qr_links: { action: 'structure.write', column: 'revoked_at' },
  settings: { action: 'settings.write', column: 'document' },
  products: { action: 'menu.write', column: 'name' },
  menus: { action: 'menu.write', column: 'name' },
  menu_sections: { action: 'menu.write', column: 'position' },
  menu_items: { action: 'menu.write', column: 'price_minor' },
  menu_bindings: { action: 'menu.write', column: 'menu_id' },
  option_groups: { action: 'menu.write', column: 'name' },
  option_choices: { action: 'menu.write', column: 'position' },
  product_option_groups: { action: 'menu.write', column: 'position' },
  menu_choice_overrides: { action: 'menu.write', column: 'available' },
};
const READS: Readonly<Record<string, StaffAction>> = {
  ...Object.fromEntries(Object.keys(WRITES).map((table) => [table, 'catalog.read'])),
  tenants: 'catalog.read',
  settings_history: 'catalog.read',
  visits: 'orders.read',
  rounds: 'orders.read',
  lines: 'orders.read',
  line_selections: 'orders.read',
  'identity.audit_log': 'audit.read',
  // Idempotency records (0008): for the roles that create (structure.write and menu.write go
  // together in every role).
  admin_requests: 'structure.write',
};
const DELETES = ['settings', 'menu_bindings', 'product_option_groups', 'menu_choice_overrides'];
/** Runs `fn` in a staff transaction that is always rolled back, so attempts leave no trace. */
async function tryAs<T>(token: string, fn: () => Promise<T>): Promise<T> {
  await staff.query('BEGIN');
  try {
    await staff.query('SELECT * FROM identity.enter_staff($1, NULL)', [token]);
    return await fn();
  } finally {
    await staff.query('ROLLBACK');
  }
}

const tenantColumn = (table: string) => (table === 'tenants' ? 'id' : 'tenant_id');

/** Sets qr.staff by hand, exactly as enter_staff would: token, marker of this transaction, tenant. */
const marker =
  "(pg_backend_pid()::text || '.' || (extract(epoch FROM transaction_timestamp()) * 1000000)::bigint::text)";
const forge = (client: pg.Client, token: string, tenant: string | null = null) =>
  client.query(`SELECT set_config('qr.staff', $1 || '/' || ${marker} || '/' || $2, true)`, [
    token,
    tenant ?? a.tenantId,
  ]);

let db: Scratch, owner: pg.Client, su: pg.Client;
let a: WrittenTenant, b: WrittenTenant;
const users = {} as Record<StaffRole, StaffUser>;
const sessions = {} as Record<StaffRole, Login>;
let staff: pg.Client;

beforeAll(async () => {
  db = await scratchDatabase();
  await migrateScratch(db);
  owner = await connect(db.owner);
  su = await connect(db.superuser);
  staff = await connect(db.staff);
  a = await writeTenant(owner, smallTenant('a'));
  b = await writeTenant(owner, smallTenant('b'));
  for (const t of [a, b]) {
    await placeRound(owner, db.runtime, t);
    await withTenant(owner, t.tenantId, () =>
      owner.query(
        `INSERT INTO admin_requests (tenant_id, key, resource, digest, resource_id)
         VALUES ($1, gen_random_uuid(), 'brands', sha256('x'), 'b')`,
        [t.tenantId],
      ),
    );
  }
  await firstOwner(owner, b.tenantId);
  users.OWNER = await firstOwner(owner, a.tenantId);
  users.MANAGER = await member(su, a.tenantId, 'MANAGER');
  users.STAFF = await member(su, a.tenantId, 'STAFF');
  for (const role of STAFF_ROLES) sessions[role] = await login(staff, users[role]);
});
afterAll(async () => {
  await staff?.end();
  await su?.end();
  await owner?.end();
  await db?.drop();
});

/** Every public and identity table, from the catalogue: a new table must be classified here. */
async function allTables(): Promise<string[]> {
  const { rows } = await su.query<{ name: string }>(
    `SELECT CASE n.nspname WHEN 'public' THEN '' ELSE n.nspname || '.' END || c.relname AS name
     FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname IN ('public', 'identity') AND c.relkind = 'r' ORDER BY 1`,
  );
  return rows.map((r) => r.name);
}

const countAs = async (client: pg.Client, table: string) =>
  (await client.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`)).rows[0]!.n;

/** Rows per tenant as the superuser sees them (it bypasses row-level security). */
async function rowsOf(table: string, tenant: string) {
  const { rows } = await su.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM ${table} WHERE ${tenantColumn(table)} = $1`,
    [tenant],
  );
  return rows[0]!.n;
}

/**
 * A statement's outcome inside the caller's transaction: rows affected, or the SQLSTATE it
 * failed with. A savepoint keeps one refusal from aborting the statements after it.
 */
async function outcome(client: pg.Client, sql: string, params: unknown[] = []) {
  await client.query('SAVEPOINT attempt');
  try {
    const result = await client.query(sql, params);
    await client.query('RELEASE SAVEPOINT attempt');
    return { rows: result.rowCount ?? 0 };
  } catch (error) {
    await client.query('ROLLBACK TO SAVEPOINT attempt');
    return { code: (error as { code?: string }).code ?? 'unknown' };
  }
}

/** Write attempts on every writable table: updates and deletes of `tenant`'s rows, an insert into `tenant`. */
async function writes(client: pg.Client, tenant: string) {
  const results: Record<string, unknown> = {};
  for (const [table, { column }] of Object.entries(WRITES)) {
    results[table + ':update'] = await outcome(
      client,
      `UPDATE ${table} SET ${column} = ${column} WHERE tenant_id = $1`,
      [tenant],
    );
    if (DELETES.includes(table))
      results[table + ':delete'] = await outcome(
        client,
        `DELETE FROM ${table} WHERE tenant_id = $1`,
        [tenant],
      );
  }
  results['brands:insert'] = await outcome(
    client,
    "INSERT INTO brands (tenant_id, id, name) VALUES ($1, $2, 'Sahte')",
    [tenant, randomUUID()],
  );
  results['products:insert'] = await outcome(
    client,
    `INSERT INTO products (tenant_id, id, name, tax_rate_bp, station) VALUES ($1, $2, '{"tr":"X"}', 1000, 'BAR')`,
    [tenant, 'x-' + randomUUID().slice(0, 8)],
  );
  results['settings:insert'] = await outcome(
    client,
    `INSERT INTO settings (tenant_id, scope_type, scope_id, document) VALUES ($1, 'POINT', $2, '{}')`,
    [tenant, Object.values(tenant === a.tenantId ? a.points : b.points)[1]!.id],
  );
  return results;
}

/** The attempts that changed something or failed other than by refusal; empty when none did. */
const written = (results: Record<string, unknown>) =>
  Object.entries(results).filter(([, r]) => {
    const { rows, code } = r as { rows?: number; code?: string };
    return !(rows === 0 || code === '42501');
  });

describe('the staff policy table', () => {
  it('covers every public and identity table, and everything not listed is closed to qr_staff', async () => {
    const closed = (await allTables()).filter((t) => !(t in READS));
    expect(closed.sort()).toEqual(
      [
        // Operations (0009_operations.sql): staff reach them only through the definer
        // functions of 0010_operations_api.sql, which ask the live session themselves.
        'branch_feed',
        'branch_feed_heads',
        'branch_stock_outs',
        'line_voids',
        'round_settlements',
        'service_calls',
        'station_routes',
        'stations',
        'ticket_items',
        'tickets',
        'guests',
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
        'outbox',
        'schema_migrations',
      ].sort(),
    );
    const { rows } = await su.query(
      `SELECT t AS name, has_table_privilege('qr_staff', t, 'SELECT') AS reads,
              has_any_column_privilege('qr_staff', t, 'SELECT') AS columns
       FROM unnest($1::text[]) AS t ORDER BY 1`,
      [closed],
    );
    expect(rows).toEqual(closed.sort().map((name) => ({ name, reads: false, columns: false })));
  });

  it('matches can() for every role and action', async () => {
    const { rows } = await su.query<{ role: StaffRole; action: StaffAction; allowed: boolean }>(
      `SELECT r AS role, x AS action, identity.permits(r, x) AS allowed
       FROM unnest($1::text[]) AS r, unnest($2::text[]) AS x`,
      [STAFF_ROLES, STAFF_ACTIONS],
    );
    expect(rows).toHaveLength(STAFF_ROLES.length * STAFF_ACTIONS.length);
    for (const { role, action, allowed } of rows)
      expect({ role, action, allowed }).toEqual({ role, action, allowed: can(role, action) });
    expect(
      (
        await su.query(
          "SELECT identity.permits(NULL, 'catalog.read') AS x, identity.permits('OWNER', 'unknown') AS y",
        )
      ).rows,
    ).toEqual([{ x: false, y: false }]);
  });

  it('grants writes column by column and never `version`, timestamps or token hashes beyond insert', async () => {
    const { rows } = await su.query(
      `SELECT DISTINCT table_name AS t, column_name AS c, privilege_type AS p
       FROM information_schema.column_privileges
       WHERE grantee = 'qr_staff' AND privilege_type IN ('INSERT', 'UPDATE')
         AND column_name IN ('version', 'created_at', 'updated_at', 'tenant_id', 'id', 'token_hash')
       ORDER BY 1, 2, 3`,
    );
    for (const row of rows) {
      // tenants.updated_at: only to lock the row, the policy refuses any real update (below).
      if (row.t === 'tenants') {
        expect(row).toEqual({ t: 'tenants', c: 'updated_at', p: 'UPDATE' });
        continue;
      }
      // Ids and the tenant are chosen once, at insert; qr_links.token_hash likewise.
      expect(row).toMatchObject({ p: 'INSERT' });
      expect(['tenant_id', 'id', 'token_hash']).toContain(row.c);
    }
    // tenants: no real update (only row locks), no table-level writes anywhere.
    const tableLevel = await su.query(
      `SELECT table_name, privilege_type FROM information_schema.table_privileges
       WHERE grantee = 'qr_staff' AND privilege_type NOT IN ('SELECT', 'DELETE') ORDER BY 1, 2`,
    );
    expect(tableLevel.rows).toEqual([]);
    const deletes = await su.query(
      `SELECT table_name AS t FROM information_schema.table_privileges
       WHERE grantee = 'qr_staff' AND privilege_type = 'DELETE' ORDER BY 1`,
    );
    expect(deletes.rows.map((r) => r.t)).toEqual([...DELETES].sort());
    // No guest write path at all.
    const guest = await su.query(
      `SELECT t FROM unnest(ARRAY['visits', 'guests', 'rounds', 'lines', 'line_selections', 'outbox']) AS t
       WHERE has_table_privilege('qr_staff', t, 'INSERT, UPDATE, DELETE')
          OR has_any_column_privilege('qr_staff', t, 'INSERT, UPDATE')`,
    );
    expect(guest.rows).toEqual([]);
    // And the runtime nothing on the identity tables.
    const runtime = await su.query(
      `SELECT t FROM unnest(ARRAY['identity.staff_users', 'identity.memberships', 'identity.staff_sessions', 'identity.auth_events', 'identity.audit_log', 'identity.identity_keys']) AS t
       WHERE has_any_column_privilege('qr_runtime', t, 'SELECT, INSERT, UPDATE')
          OR has_any_column_privilege('qr_worker', t, 'SELECT, INSERT, UPDATE')`,
    );
    expect(runtime.rows).toEqual([]);
  });
});

describe('forged staff context', () => {
  const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest();

  /** Opens a fresh qr_staff connection, runs `setup` in a transaction, then reads and writes everything. */
  async function probe(setup: (client: pg.Client) => Promise<unknown>) {
    const client = await connect(db.staff);
    try {
      await client.query('BEGIN');
      await setup(client);
      const seen: Record<string, number> = {};
      for (const table of Object.keys(READS)) seen[table] = await countAs(client, table);
      const attempts = await writes(client, a.tenantId);
      await client.query('ROLLBACK');
      return { seen, written: written(attempts) };
    } finally {
      await client.end();
    }
  }
  const blind = () => ({
    seen: Object.fromEntries(Object.keys(READS).map((t) => [t, 0])),
    written: [],
  });

  // forge() spells out what identity.context_marker() computes: an attacker on the connection can.
  const scenarios: [string, (client: pg.Client) => Promise<unknown>][] = [
    ['no context at all', async () => {}],
    [
      'every tenant and actor setting',
      (c) =>
        c.query(
          `SELECT set_config('qr.tenant', $1, true), set_config('qr.actor', $2, true),
                  set_config('qr.tenant', $1, false), set_config('qr.correlation', 'x', true),
                  set_config('qr.session', $3, true), set_config('qr.staff_tenant', $1, true),
                  set_config('qr.role', 'OWNER', true)`,
          [a.tenantId, users.OWNER.id, sessions.OWNER.sessionId],
        ),
    ],
    [
      'the stored hash of a live token, hex, with the right marker',
      (c) => forge(c, sha256(sessions.OWNER.token).toString('hex')),
    ],
    [
      'the stored hash of a live token, base64url, with the right marker',
      (c) => forge(c, sha256(sessions.OWNER.token).toString('base64url')),
    ],
    [
      'the stored hash passed to identity.enter_staff',
      (c) =>
        c.query('SELECT * FROM identity.enter_staff($1, NULL)', [
          sha256(sessions.OWNER.token).toString('base64url'),
        ]),
    ],
    [
      'a live token with the marker of another transaction',
      (c) =>
        c.query(
          `SELECT set_config('qr.staff', $1 || '/' || pg_backend_pid() || '.1/' || $2, true)`,
          [sessions.OWNER.token, a.tenantId],
        ),
    ],

    [
      'a live token without a marker',
      (c) => c.query(`SELECT set_config('qr.staff', $1, true)`, [sessions.OWNER.token]),
    ],
  ];

  it.each(scenarios)('sees and writes nothing with %s', async (_, setup) => {
    expect(await probe(setup)).toMatchObject(blind());
  });

  it('sees nothing of a tenant pinned by hand that its user is no member of', async () => {
    const seen = await probe((c) => forge(c, sessions.OWNER.token, b.tenantId));
    // Only the name of the user's own tenant (for choosing one), nothing of B or of A's data.
    expect(seen).toMatchObject({ ...blind(), seen: { ...blind().seen, tenants: 1 } });
    const client = await connect(db.staff);
    try {
      await client.query('BEGIN');
      await forge(client, sessions.OWNER.token, b.tenantId);
      expect((await client.query('SELECT id FROM tenants')).rows).toEqual([{ id: a.tenantId }]);
      expect((await client.query('SELECT identity.staff_tenant() AS t')).rows).toEqual([
        { t: null },
      ]);
      await client.query('ROLLBACK');
    } finally {
      await client.end();
    }
  });

  it('sees and writes nothing with an expired, revoked or disabled session, by identity.enter_staff or by setting', async () => {
    const victim = await member(su, a.tenantId, 'OWNER');
    const [expired, revoked, disabled] = [
      await login(staff, victim),
      await login(staff, victim),
      await login(staff, victim),
    ];
    await su.query(
      `UPDATE identity.staff_sessions SET created_at = created_at - interval '31 days' WHERE id = $1`,
      [expired.sessionId],
    );
    await su.query('UPDATE identity.staff_sessions SET revoked_at = now() WHERE id = $1', [
      revoked.sessionId,
    ]);
    for (const dead of [expired, revoked]) {
      expect(
        await probe((c) => c.query('SELECT * FROM identity.enter_staff($1, NULL)', [dead.token])),
      ).toMatchObject(blind());
      expect(await probe((c) => forge(c, dead.token))).toMatchObject(blind());
    }
    // Sanity: the third session works until its user is disabled.
    expect(
      (
        await probe((c) =>
          c.query('SELECT * FROM identity.enter_staff($1, NULL)', [disabled.token]),
        )
      ).seen.brands,
    ).toBeGreaterThan(0);
    await owner.query('SELECT identity.disable_staff_user($1)', [victim.id]);
    expect(
      await probe((c) => c.query('SELECT * FROM identity.enter_staff($1, NULL)', [disabled.token])),
    ).toMatchObject(blind());
    await su.query('UPDATE identity.staff_sessions SET revoked_at = NULL WHERE id = $1', [
      disabled.sessionId,
    ]);
    expect(await probe((c) => forge(c, disabled.token))).toMatchObject(blind());
  });

  it('is the same as identity.enter_staff when the raw token itself is set: the token is the credential', async () => {
    const direct = await probe((c) => forge(c, sessions.MANAGER.token));
    const entered = await probe((c) =>
      c.query('SELECT * FROM identity.enter_staff($1, NULL)', [sessions.MANAGER.token]),
    );
    expect(direct.seen).toEqual(entered.seen);
    expect(entered.seen.brands).toBeGreaterThan(0);
  });
});

describe('tenant isolation', () => {
  it('has rows of both tenants in every staff-readable table, so the matrix below means something', async () => {
    for (const table of Object.keys(READS))
      for (const t of [a, b])
        expect({ table, some: (await rowsOf(table, t.tenantId)) > 0 }).toEqual({
          table,
          some: true,
        });
  });

  it('shows the staff of tenant A exactly the rows of A, whatever settings name tenant B', async () => {
    for (const role of STAFF_ROLES) {
      const seen = await inStaff(staff, sessions[role].token, async () => {
        await staff.query(
          "SELECT set_config('qr.tenant', $1, true), set_config('qr.actor', $2, true)",
          [b.tenantId, users.OWNER.id],
        );
        const result: Record<string, { all: number; foreign: number }> = {};
        for (const table of Object.keys(READS)) {
          const { rows } = await staff.query(
            `SELECT count(*)::int AS all, count(*) FILTER (WHERE ${tenantColumn(table)} <> $1)::int AS foreign FROM ${table}`,
            [a.tenantId],
          );
          result[table] = rows[0];
        }
        return result;
      });
      for (const [table, action] of Object.entries(READS)) {
        const expected = can(role, action) ? await rowsOf(table, a.tenantId) : 0;
        expect({ role, table, ...seen[table] }).toEqual({ role, table, all: expected, foreign: 0 });
      }
    }
  });

  it('lets no role of A change, delete or insert a row of B', async () => {
    for (const role of STAFF_ROLES) {
      const results = await tryAs(sessions[role].token, () => writes(staff, b.tenantId));
      expect({ role, written: written(results) }).toEqual({ role, written: [] });
    }
    // Even the owner of A, naming B in every way it can.
    const forged = await tryAs(sessions.OWNER.token, async () => {
      await staff.query("SELECT set_config('qr.tenant', $1, true)", [b.tenantId]);
      return outcome(staff, 'INSERT INTO brands (tenant_id, id, name) VALUES ($1, $2, $3)', [
        b.tenantId,
        randomUUID(),
        'x',
      ]);
    });
    expect(forged).toEqual({ code: '42501' });
  });

  it('shows a member of A and B only the selected tenant, and follows a switch', async () => {
    const both = await member(su, a.tenantId, 'MANAGER');
    await member(su, b.tenantId, 'STAFF', both);
    const s = await login(staff, both);
    const view = () =>
      inStaff(staff, s.token, async () =>
        (await staff.query('SELECT DISTINCT tenant_id FROM brands')).rows.map((r) => r.tenant_id),
      );
    expect(await view()).toEqual([]);
    await select(staff, s.token, a.tenantId);
    expect(await view()).toEqual([a.tenantId]);
    expect(
      (
        await inStaff(staff, s.token, () =>
          outcome(staff, 'UPDATE brands SET name = name WHERE tenant_id = $1', [a.tenantId]),
        )
      ).rows,
    ).toBeGreaterThan(0);
    await select(staff, s.token, b.tenantId);
    expect(await view()).toEqual([b.tenantId]);
    // STAFF in B: reads, never writes.
    expect(
      await inStaff(staff, s.token, () => outcome(staff, 'UPDATE brands SET name = name', [])),
    ).toEqual({ rows: 0 });
  });
});

describe('roles', () => {
  it('write exactly where can() says, table by table', async () => {
    for (const role of STAFF_ROLES) {
      const results = await tryAs(sessions[role].token, () => writes(staff, a.tenantId));
      for (const [table, { action }] of Object.entries(WRITES)) {
        const allowed = can(role, action);
        const update = results[table + ':update'] as { rows?: number };
        expect({ role, table, wrote: (update.rows ?? 0) > 0 }).toEqual({
          role,
          table,
          wrote: allowed,
        });
      }
      for (const [key, action] of [
        ['brands:insert', 'structure.write'],
        ['products:insert', 'menu.write'],
        ['settings:insert', 'settings.write'],
      ] as const)
        expect({ role, key, result: results[key] }).toEqual({
          role,
          key,
          result: can(role, action) ? { rows: 1 } : { code: '42501' },
        });
    }
  });

  it('let only an owner manage identity.memberships, never their own', async () => {
    const target = await member(su, a.tenantId, 'STAFF');
    const call = (role: StaffRole, sql: string, params: unknown[]) =>
      inStaff(staff, sessions[role].token, () => staff.query(sql, params));
    for (const role of ['MANAGER', 'STAFF'] as const) {
      expect(
        await failure(
          call(role, 'SELECT identity.set_member_role($1, $2)', [target.id, 'MANAGER']),
        ),
      ).toEqual({ code: '42501' });
      expect(await failure(call(role, 'SELECT identity.revoke_member($1)', [target.id]))).toEqual({
        code: '42501',
      });
      expect(
        await failure(
          call(role, 'SELECT identity.set_member_role($1, $2)', [users[role].id, 'OWNER']),
        ),
      ).toEqual({ code: '42501' });
    }
    expect(
      await failure(
        call('OWNER', 'SELECT identity.set_member_role($1, $2)', [users.OWNER.id, 'MANAGER']),
      ),
    ).toEqual({
      code: '42501',
      constraint: 'memberships_not_self',
    });
    expect(
      await failure(call('OWNER', 'SELECT identity.revoke_member($1)', [users.OWNER.id])),
    ).toEqual({
      code: '42501',
      constraint: 'memberships_not_self',
    });
    expect(
      (await call('OWNER', 'SELECT identity.set_member_role($1, $2) AS ok', [target.id, 'MANAGER']))
        .rows,
    ).toEqual([{ ok: true }]);
    expect(
      (await call('OWNER', 'SELECT identity.revoke_member($1) AS ok', [target.id])).rows,
    ).toEqual([{ ok: true }]);
    // A revoked membership is final.
    expect(
      await failure(
        su.query('UPDATE identity.memberships SET revoked_at = NULL WHERE user_id = $1', [
          target.id,
        ]),
      ),
    ).toEqual({
      code: '23514',
      constraint: 'memberships_revoked_final',
    });
  });

  it('refuse in the database itself a manager making an owner, whatever path the write takes', async () => {
    const target = await member(su, a.tenantId, 'STAFF');
    // The superuser bypasses grants and policies, not the triggers, and acts in the manager's context.
    await su.query('BEGIN');
    try {
      await su.query('SELECT * FROM identity.enter_staff($1, NULL)', [sessions.MANAGER.token]);
      expect(
        await failure(
          su.query("UPDATE identity.memberships SET role = 'OWNER' WHERE user_id = $1", [
            target.id,
          ]),
        ),
      ).toEqual({
        code: '42501',
        constraint: 'memberships_owner_by_owner',
      });
    } finally {
      await su.query('ROLLBACK');
    }
    await su.query('BEGIN');
    try {
      await su.query('SELECT * FROM identity.enter_staff($1, NULL)', [sessions.MANAGER.token]);
      expect(
        await failure(
          su.query("UPDATE identity.memberships SET role = 'STAFF' WHERE user_id = $1", [
            users.MANAGER.id,
          ]),
        ),
      ).toEqual({
        code: '42501',
        constraint: 'memberships_not_self',
      });
    } finally {
      await su.query('ROLLBACK');
    }
  });
});

describe('last owner', () => {
  async function ownedTenant(name: string) {
    const t = await writeTenant(owner, smallTenant(name));
    const first = await firstOwner(owner, t.tenantId);
    return { t, first };
  }
  const owners = async (tenant: string) =>
    (
      await su.query(
        `SELECT m.user_id FROM identity.memberships m JOIN identity.staff_users u ON u.id = m.user_id
         WHERE m.tenant_id = $1 AND m.role = 'OWNER' AND m.revoked_at IS NULL AND u.disabled_at IS NULL`,
        [tenant],
      )
    ).rows.map((r) => r.user_id as string);

  it('cannot be demoted, revoked, deleted or disabled, by any writer', async () => {
    const { t, first } = await ownedTenant('lo1');
    const last = { code: '23514', constraint: 'memberships_last_owner' };
    expect(
      await failure(
        su.query("UPDATE identity.memberships SET role = 'MANAGER' WHERE user_id = $1", [first.id]),
      ),
    ).toEqual(last);
    expect(
      await failure(
        su.query('UPDATE identity.memberships SET revoked_at = now() WHERE user_id = $1', [
          first.id,
        ]),
      ),
    ).toEqual(last);
    expect(
      await failure(su.query('DELETE FROM identity.memberships WHERE user_id = $1', [first.id])),
    ).toEqual(last);
    expect(
      await failure(owner.query('SELECT identity.disable_staff_user($1)', [first.id])),
    ).toEqual(last);
    // With a second owner, one may go; then the other is the last.
    const second = await member(su, t.tenantId, 'OWNER');
    expect(
      (await owner.query('SELECT identity.disable_staff_user($1) AS ok', [second.id])).rows,
    ).toEqual([{ ok: true }]);
    expect(
      await failure(
        su.query("UPDATE identity.memberships SET role = 'STAFF' WHERE user_id = $1", [first.id]),
      ),
    ).toEqual(last);
    // A disabled owner does not count.
    const third = await member(su, t.tenantId, 'OWNER');
    const s = await login(staff, third);
    expect(
      (
        await inStaff(staff, s.token, () =>
          staff.query("SELECT identity.set_member_role($1, 'MANAGER') AS ok", [first.id]),
        )
      ).rows,
    ).toEqual([{ ok: true }]);
    expect(await owners(t.tenantId)).toEqual([third.id]);
    // Only under READ COMMITTED, where every check after the tenant lock sees what committed
    // meanwhile: any other isolation level refuses every membership change.
    for (const [user, role] of [
      [first.id, 'STAFF'],
      [third.id, 'MANAGER'],
    ] as const) {
      await su.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
      try {
        expect(
          await failure(
            su.query('UPDATE identity.memberships SET role = $2 WHERE user_id = $1', [user, role]),
          ),
        ).toEqual({ code: '23514', constraint: 'memberships_owner_read_committed' });
      } finally {
        await su.query('ROLLBACK');
      }
    }
  });

  it('survives two owners demoting each other at the same time: exactly one stays (D6)', async () => {
    const { t, first } = await ownedTenant('lo2');
    const second = await member(su, t.tenantId, 'OWNER');
    const [s1, s2] = [await login(staff, first), await login(staff, second)];
    const c1 = await connect(db.staff);
    const c2 = await connect(db.staff);
    try {
      await c1.query('BEGIN');
      await c1.query('SELECT * FROM identity.enter_staff($1, NULL)', [s1.token]);
      await c2.query('BEGIN');
      await c2.query('SELECT * FROM identity.enter_staff($1, NULL)', [s2.token]);
      // First demotes second and holds the tenant lock until it commits.
      expect(
        (await c1.query("SELECT identity.set_member_role($1, 'MANAGER') AS ok", [second.id])).rows,
      ).toEqual([{ ok: true }]);
      const pid2 = (await c2.query('SELECT pg_backend_pid() AS pid')).rows[0].pid as number;
      const blocked = c2
        .query("SELECT identity.set_member_role($1, 'MANAGER') AS ok", [first.id])
        .then(
          () => null,
          (error: { code?: string; constraint?: string }) => ({
            code: error.code,
            constraint: error.constraint,
          }),
        );
      // Wait until the second transaction is really queued on a lock, then let the first commit.
      for (let i = 0; ; i++) {
        const { rows } = await su.query(
          'SELECT wait_event_type FROM pg_stat_activity WHERE pid = $1',
          [pid2],
        );
        if (rows[0]?.wait_event_type === 'Lock') break;
        if (i > 200) throw new Error('second demotion never waited for the tenant lock');
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      await c1.query('COMMIT');
      // After the lock, the second owner is a manager: it changes nobody any more.
      expect(await blocked).toEqual({ code: '42501', constraint: 'memberships_owner_by_owner' });
      await c2.query('ROLLBACK');
    } finally {
      await c1.end();
      await c2.end();
    }
    expect(await owners(t.tenantId)).toEqual([first.id]);
  });

  /** Waits until backend `pid` is queued on a lock. */
  async function waitsOnLock(pid: number) {
    for (let i = 0; ; i++) {
      const { rows } = await su.query(
        'SELECT wait_event_type FROM pg_stat_activity WHERE pid = $1',
        [pid],
      );
      if (rows[0]?.wait_event_type === 'Lock') return;
      if (i > 200) throw new Error('backend ' + pid + ' never waited for a lock');
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }

  it('refuses an owner granting OWNER while another owner demotes them (D6)', async () => {
    const { t, first } = await ownedTenant('lo4');
    const second = await member(su, t.tenantId, 'OWNER');
    const hopeful = await member(su, t.tenantId, 'STAFF');
    const [s1, s2] = [await login(staff, first), await login(staff, second)];
    const c1 = await connect(db.staff);
    const c2 = await connect(db.staff);
    try {
      await c1.query('BEGIN');
      await c1.query('SELECT * FROM identity.enter_staff($1, NULL)', [s1.token]);
      await c2.query('BEGIN');
      await c2.query('SELECT * FROM identity.enter_staff($1, NULL)', [s2.token]);
      // The second owner demotes the first and holds the tenant lock.
      expect(
        (await c2.query("SELECT identity.set_member_role($1, 'MANAGER') AS ok", [first.id])).rows,
      ).toEqual([{ ok: true }]);
      const pid1 = (await c1.query('SELECT pg_backend_pid() AS pid')).rows[0].pid as number;
      // Meanwhile the first, still an owner in its own snapshot, tries to make someone an owner.
      const grant = c1
        .query("SELECT identity.set_member_role($1, 'OWNER') AS ok", [hopeful.id])
        .then(
          () => null,
          (error: { code?: string; constraint?: string }) => ({
            code: error.code,
            constraint: error.constraint,
          }),
        );
      await waitsOnLock(pid1);
      await c2.query('COMMIT');
      expect(await grant).toEqual({ code: '42501', constraint: 'memberships_owner_by_owner' });
      await c1.query('ROLLBACK');
    } finally {
      await c1.end();
      await c2.end();
    }
    expect(await owners(t.tenantId)).toEqual([second.id]);
  });

  it('survives an owner being disabled while the other is demoted', async () => {
    const { t, first } = await ownedTenant('lo3');
    const second = await member(su, t.tenantId, 'OWNER');
    const s1 = await login(staff, first);
    const c1 = await connect(db.staff);
    const c2 = await connect(db.owner);
    try {
      await c1.query('BEGIN');
      await c1.query('SELECT * FROM identity.enter_staff($1, NULL)', [s1.token]);
      expect(
        (await c1.query("SELECT identity.set_member_role($1, 'STAFF') AS ok", [second.id])).rows,
      ).toEqual([{ ok: true }]);
      const pid2 = (await c2.query('SELECT pg_backend_pid() AS pid')).rows[0].pid as number;
      const blocked = c2.query('SELECT identity.disable_staff_user($1)', [first.id]).then(
        () => null,
        (error: { code?: string; constraint?: string }) => ({
          code: error.code,
          constraint: error.constraint,
        }),
      );
      for (let i = 0; ; i++) {
        const { rows } = await su.query(
          'SELECT wait_event_type FROM pg_stat_activity WHERE pid = $1',
          [pid2],
        );
        if (rows[0]?.wait_event_type === 'Lock') break;
        if (i > 200) throw new Error('disable never waited for the tenant lock');
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      await c1.query('COMMIT');
      expect(await blocked).toEqual({ code: '23514', constraint: 'memberships_last_owner' });
    } finally {
      await c1.end();
      await c2.end();
    }
    expect(await owners(t.tenantId)).toEqual([first.id]);
  });
});

describe('pinned tenant', () => {
  it('keeps a transaction in the tenant it entered with while another request switches (D1)', async () => {
    const both = await member(su, a.tenantId, 'MANAGER');
    await member(su, b.tenantId, 'MANAGER', both);
    const s = await login(staff, both);
    await select(staff, s.token, a.tenantId);
    const c1 = await connect(db.staff);
    const c2 = await connect(db.staff);
    const brands = async (c: pg.Client) =>
      (await c.query('SELECT DISTINCT tenant_id FROM brands')).rows.map((r) => r.tenant_id);
    try {
      await c1.query('BEGIN');
      const entered = await c1.query('SELECT tenant_id FROM identity.enter_staff($1, NULL)', [
        s.token,
      ]);
      expect(entered.rows).toEqual([{ tenant_id: a.tenantId }]);
      expect(await brands(c1)).toEqual([a.tenantId]);
      // Another request of the same session selects B and commits.
      await c2.query('BEGIN');
      await c2.query('SELECT * FROM identity.enter_staff($1, NULL)', [s.token]);
      await c2.query('SELECT * FROM identity.switch_staff_tenant($1)', [b.tenantId]);
      await c2.query('COMMIT');
      // The first transaction still reads and writes A only.
      expect(await brands(c1)).toEqual([a.tenantId]);
      expect(
        (await c1.query('SELECT identity.staff_tenant() AS t, current_tenant() AS c')).rows,
      ).toEqual([{ t: a.tenantId, c: a.tenantId }]);
      const moved = await c1.query('UPDATE brands SET name = name WHERE tenant_id = $1', [
        b.tenantId,
      ]);
      expect(moved.rowCount).toBe(0);
      await c1.query('COMMIT');
      // The next transaction follows the session.
      expect(await inStaff(staff, s.token, () => brands(staff))).toEqual([b.tenantId]);
    } finally {
      await c1.end();
      await c2.end();
    }
  });
});

describe('query plans', () => {
  it('evaluate the tenant and role functions once per statement (InitPlan), not per row', async () => {
    const plan = await inStaff(staff, sessions.OWNER.token, async () => {
      // Enough rows that a per-row evaluation would show.
      const { rows } = await staff.query(
        'EXPLAIN (ANALYZE, VERBOSE, FORMAT JSON) SELECT * FROM menu_items',
      );
      return rows[0]['QUERY PLAN'][0].Plan;
    });
    interface Node {
      'Node Type': string;
      'Parent Relationship'?: string;
      'Subplan Name'?: string;
      'Actual Loops': number;
      'Actual Rows': number;
      Filter?: string;
      Output?: string[];
      Plans?: Node[];
    }
    const nodes: Node[] = [];
    const walk = (node: Node) => {
      nodes.push(node);
      for (const child of node.Plans ?? []) walk(child);
    };
    walk(plan as Node);
    const init = nodes.filter((n) => n['Parent Relationship'] === 'InitPlan');
    const called = init.flatMap((n) => n.Output ?? []).join(' ');
    expect(called).toContain('identity.staff_tenant()');
    expect(called).toContain('identity.staff_allows(');
    for (const node of init) expect(node['Actual Loops']).toBe(1);
    const scan = nodes.find(
      (n) => n['Node Type'] === 'Seq Scan' || n['Node Type'].includes('Index'),
    );
    expect(scan?.['Actual Rows']).toBeGreaterThan(0);
    const filters = nodes.map((n) => n.Filter ?? '').join(' ');
    expect(filters).not.toMatch(
      /current_tenant\(|staff_tenant\(|staff_allows\(|staff_role\(|staff_context\(/,
    );
  });
});

// Keep the QR link helper honest: staff never see token hashes.
describe('qr links', () => {
  it('are readable by staff without their token hash', async () => {
    const result = await inStaff(staff, sessions.STAFF.token, async () => ({
      ids: (await staff.query('SELECT id, point_id, revoked_at FROM qr_links')).rowCount,
      hash: await outcome(staff, 'SELECT token_hash FROM qr_links'),
      lookup: await outcome(staff, 'SELECT * FROM resolve_qr_link($1)', [hashQrToken('x')]),
    }));
    expect(result).toEqual({
      ids: await rowsOf('qr_links', a.tenantId),
      hash: { code: '42501' },
      lookup: { code: '42501' },
    });
  });
});

describe('audit trail', () => {
  const trail = async (correlation: string) =>
    (
      await su.query(
        `SELECT tenant_id, actor_id, session_id, action, entity, entity_id, before, after
         FROM identity.audit_log WHERE correlation_id = $1 ORDER BY id`,
        [correlation],
      )
    ).rows;

  it('records each staff change exactly once, with its actor, session and only the changed fields', async () => {
    const correlation = randomUUID();
    const brand = randomUUID();
    const s = sessions.MANAGER;
    await inStaff(
      staff,
      s.token,
      async () => {
        await staff.query(
          "INSERT INTO brands (tenant_id, id, name, theme) VALUES ($1, $2, 'Yeni', 'default')",
          [a.tenantId, brand],
        );
        await staff.query("UPDATE brands SET name = 'Yeni ad' WHERE id = $1", [brand]);
        await staff.query('UPDATE brands SET archived_at = now() WHERE id = $1', [brand]);
      },
      correlation,
    );
    const rows = await trail(correlation);
    const who = {
      tenant_id: a.tenantId,
      actor_id: users.MANAGER.id,
      session_id: s.sessionId,
      entity: 'brands',
      entity_id: brand,
    };
    expect(rows).toHaveLength(3);
    expect(rows[0]).toMatchObject({
      ...who,
      action: 'INSERT',
      before: null,
      after: expect.objectContaining({ id: brand, name: 'Yeni' }),
    });
    expect(rows[0].after).not.toHaveProperty('tenant_id');
    expect(rows[1]).toEqual({
      ...who,
      action: 'UPDATE',
      before: { name: 'Yeni', version: expect.any(Number) },
      after: { name: 'Yeni ad', version: expect.any(Number) },
    });
    expect(Object.keys(rows[2].after).sort()).toEqual(['archived_at', 'version']);
  });

  it('never records a QR link token hash, and records a staff revocation once', async () => {
    const correlation = randomUUID();
    const point = Object.values(a.points)[0]!;
    await inStaff(
      staff,
      sessions.OWNER.token,
      () => staff.query('UPDATE qr_links SET revoked_at = now() WHERE id = $1', [point.linkId]),
      correlation,
    );
    const rows = await trail(correlation);
    expect(rows).toEqual([
      expect.objectContaining({
        action: 'UPDATE',
        entity: 'qr_links',
        entity_id: point.linkId,
        actor_id: users.OWNER.id,
      }),
    ]);
    // Inserts by the owner tooling (fixtures) carry the full row, but never the hash.
    const inserts = await su.query(
      "SELECT after FROM identity.audit_log WHERE entity = 'qr_links' AND action = 'INSERT'",
    );
    expect(inserts.rows.length).toBeGreaterThan(0);
    for (const { after } of inserts.rows) expect(after).not.toHaveProperty('token_hash');
    expect(JSON.stringify(inserts.rows)).not.toContain(hashQrToken(point.token).toString('hex'));
  });

  it('names the staff member, not a forged actor, in the settings history and the trail', async () => {
    const correlation = randomUUID();
    const forged = randomUUID();
    const point = Object.values(a.points)[1]!;
    await inStaff(
      staff,
      sessions.OWNER.token,
      async () => {
        await staff.query("SELECT set_config('qr.actor', $1, true)", [forged]);
        await staff.query(
          `INSERT INTO settings (tenant_id, scope_type, scope_id, document) VALUES ($1, 'POINT', $2, '{"ordering": {"notes": false}}')
           ON CONFLICT (tenant_id, scope_type, scope_id) DO UPDATE SET document = EXCLUDED.document`,
          [a.tenantId, point.id],
        );
      },
      correlation,
    );
    const history = await su.query(
      `SELECT actor_id FROM settings_history WHERE scope_id = $1 ORDER BY version DESC LIMIT 1`,
      [point.id],
    );
    expect(history.rows).toEqual([{ actor_id: users.OWNER.id }]);
    expect((await trail(correlation)).map((r) => r.actor_id)).toEqual([users.OWNER.id]);
  });

  it('records membership changes, and is readable only by the owner of the tenant', async () => {
    const target = await member(su, a.tenantId, 'STAFF');
    const correlation = randomUUID();
    await inStaff(
      staff,
      sessions.OWNER.token,
      () => staff.query("SELECT identity.set_member_role($1, 'MANAGER')", [target.id]),
      correlation,
    );
    expect(await trail(correlation)).toEqual([
      expect.objectContaining({
        entity: 'memberships',
        entity_id: target.id,
        actor_id: users.OWNER.id,
        before: { role: 'STAFF' },
        after: { role: 'MANAGER' },
      }),
    ]);
    const visible = async (role: StaffRole) =>
      tryAs(
        sessions[role].token,
        async () => (await staff.query('SELECT DISTINCT tenant_id FROM identity.audit_log')).rows,
      );
    expect(await visible('OWNER')).toEqual([{ tenant_id: a.tenantId }]);
    expect(await visible('MANAGER')).toEqual([]);
    expect(await visible('STAFF')).toEqual([]);
  });

  it('writes nothing for a refused change', async () => {
    const correlation = randomUUID();
    await tryAs(sessions.STAFF.token, () => outcome(staff, "UPDATE brands SET name = 'x'"));
    await staff.query('BEGIN');
    await staff.query('SELECT * FROM identity.enter_staff($1, $2)', [
      sessions.STAFF.token,
      correlation,
    ]);
    expect(await outcome(staff, "UPDATE brands SET name = 'x'")).toEqual({ rows: 0 });
    await staff.query('COMMIT');
    expect(await trail(correlation)).toEqual([]);
  });
});

describe('tenant rows', () => {
  it('can be locked by writers but never changed by staff', async () => {
    const result = await tryAs(sessions.OWNER.token, async () => ({
      lock: await outcome(staff, 'SELECT id FROM tenants FOR NO KEY UPDATE'),
      update: await outcome(staff, 'UPDATE tenants SET updated_at = now()'),
      name: await outcome(staff, "UPDATE tenants SET name = 'x'"),
    }));
    expect(result).toEqual({
      lock: { rows: 1 },
      update: { code: '42501' },
      name: { code: '42501' },
    });
  });
});
