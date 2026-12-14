import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withTenant, writeTenant, type WrittenTenant } from '../../src/index.js';
import {
  BURGER,
  TEA,
  asGuest,
  guestAt,
  op,
  opsTenant,
  place,
  pointOf,
  type Guest,
} from './operations-support.js';
import { firstOwner, inStaff, login, type Login } from './staff-support.js';
import { connect, migrateScratch, scratchDatabase, type Scratch } from './support.js';

/**
 * The read models (0010_operations_api.sql) stay within their tenant's and branch's rows when
 * another tenant is large: every table they read is reached through an index that starts with
 * the tenant, never by a sequential scan. Measured on the functions themselves, as the staff API
 * calls them: the scan counters of the large tables (pg_stat_user_tables) before and after.
 */
const LARGE = [
  'rounds',
  'lines',
  'tickets',
  'ticket_items',
  'visits',
  'service_calls',
  'branch_feed',
];

let db: Scratch;
let owner: pg.Client, su: pg.Client, runtime: pg.Client, staff: pg.Client;
let a: WrittenTenant, noise: WrittenTenant;
let who: Login;
let g: Guest;

/** Copies of a template row of tenant A into the noise tenant, `n` times, with `changes` (SQL). */
async function copies(table: string, template: string, n: number, changes: string) {
  await su.query(
    `INSERT INTO ${table}
     SELECT (jsonb_populate_record(NULL::${table}, to_jsonb(x) || ${changes})).*
     FROM ${table} AS x CROSS JOIN generate_series(1, $3) AS g
     WHERE x.tenant_id = $1 AND x.id = $2`,
    [a.tenantId, template, n, noise.tenantId, pointOf(noise, 0).branchId],
  );
}

beforeAll(async () => {
  db = await scratchDatabase();
  await migrateScratch(db);
  owner = await connect(db.owner);
  su = await connect(db.superuser);
  runtime = await connect(db.runtime);
  staff = await connect(db.staff);
  a = await writeTenant(owner, opsTenant('a'));
  noise = await writeTenant(owner, opsTenant('n'));
  who = await login(staff, await firstOwner(owner, a.tenantId));

  // A little of everything in tenant A.
  g = await guestAt(owner, a, 0);
  const waiting = await place(runtime, g);
  const round = await place(runtime, g, { lines: [TEA, BURGER] });
  await op(staff, who, 'accept_round($1, 1)', [round]);
  await asGuest(runtime, g, "guest_create_call($1, 'WAITER')", [g.hash]);
  const ticket = (
    await withTenant(owner, a.tenantId, () =>
      owner.query<{ id: string }>('SELECT id FROM tickets WHERE round_id = $1 LIMIT 1', [round]),
    )
  ).rows[0]!.id;
  const call = (
    await withTenant(owner, a.tenantId, () =>
      owner.query<{ id: string }>('SELECT id FROM service_calls LIMIT 1'),
    )
  ).rows[0]!.id;

  // The other tenant: tens of thousands of rows in one branch, written as copies with the
  // triggers and foreign keys off (a superuser's bulk load), so only CHECK constraints hold.
  await su.query("SET session_replication_role = 'replica'");
  const tenantBranch = `jsonb_build_object('tenant_id', $4::uuid, 'branch_id', $5::uuid)`;
  await copies(
    'visits',
    g.visit,
    20_000,
    `${tenantBranch} || jsonb_build_object('id', gen_random_uuid(), 'point_id', gen_random_uuid())`,
  );
  await copies(
    'rounds',
    waiting,
    20_000,
    `${tenantBranch} || jsonb_build_object('id', gen_random_uuid(), 'visit_id', gen_random_uuid(),
       'request_key', gen_random_uuid(), 'number', g)`,
  );
  await su.query(
    `INSERT INTO lines SELECT (jsonb_populate_record(NULL::lines, to_jsonb(l)
       || jsonb_build_object('tenant_id', r.tenant_id, 'round_id', r.id))).*
     FROM rounds AS r CROSS JOIN lines AS l
     WHERE r.tenant_id = $1 AND l.tenant_id = $2 AND l.round_id = $3`,
    [noise.tenantId, a.tenantId, waiting],
  );
  await copies(
    'tickets',
    ticket,
    40_000,
    `${tenantBranch} || jsonb_build_object('id', gen_random_uuid(), 'round_id', gen_random_uuid(),
       'visit_id', gen_random_uuid())`,
  );
  await su.query(
    `INSERT INTO ticket_items (tenant_id, ticket_id, item_no, round_id, line_position, quantity)
     SELECT t.tenant_id, t.id, 1, t.round_id, 0, 1 FROM tickets AS t WHERE t.tenant_id = $1`,
    [noise.tenantId],
  );
  await copies(
    'service_calls',
    call,
    20_000,
    `${tenantBranch} || jsonb_build_object('id', gen_random_uuid(), 'visit_id', gen_random_uuid(),
       'guest_id', NULL)`,
  );
  await su.query(
    `INSERT INTO branch_feed (tenant_id, branch_id, seq, kind, entity_id)
     SELECT $1, $2, 1000 + g, 'ROUND', 'n' || g FROM generate_series(1, 40000) AS g`,
    [noise.tenantId, pointOf(noise, 0).branchId],
  );
  await su.query("SET session_replication_role = 'origin'");
  await su.query(`ANALYZE ${LARGE.join(', ')}`);
}, 180_000);
afterAll(async () => {
  for (const client of [staff, runtime, su, owner]) await client?.end();
  await db?.drop();
});

async function scans() {
  await su.query('SELECT pg_stat_clear_snapshot()');
  const { rows } = await su.query<{ table: string; seq: string }>(
    `SELECT relname AS table, seq_scan::text AS seq FROM pg_stat_user_tables
     WHERE schemaname = 'public' AND relname = ANY ($1) ORDER BY relname`,
    [LARGE],
  );
  return Object.fromEntries(rows.map((r) => [r.table, Number(r.seq)]));
}

describe('read models on a large neighbour', () => {
  it('scan no large table sequentially', async () => {
    const branch = g.branch;
    const calls: [string, unknown[]][] = [
      ['station_board($1)', [branch]],
      ['pass_board($1)', [branch]],
      ['inbox($1)', [branch]],
      ['open_visits($1)', [branch]],
      ['visit_detail($1)', [g.visit]],
      ['feed_read($1, 0, 500)', [branch]],
      ['list_stations($1)', [branch]],
    ];
    const measure = async (call: string, params: unknown[], indexes = true) => {
      const before = await scans();
      const result = await inStaff(staff, who.token, async () => {
        if (!indexes) {
          await staff.query('SET LOCAL enable_indexscan = off');
          await staff.query('SET LOCAL enable_bitmapscan = off');
        }
        const { rows } = await staff.query(`SELECT ${call} AS r`, params);
        return rows[0].r as unknown;
      });
      expect(result).not.toBeNull();
      // Statistics reach the shared counters when the backend reports them.
      await staff.query('SELECT pg_stat_force_next_flush()');
      await staff.query('SELECT 1');
      const after = await scans();
      return Object.fromEntries(
        LARGE.map((table) => [table, (after[table] ?? 0) - (before[table] ?? 0)]),
      );
    };
    // The control: without index scans the same call is seen scanning, so the counters work.
    expect((await measure('station_board($1)', [branch], false)).tickets).toBeGreaterThan(0);
    const seen: Record<string, Record<string, number>> = {};
    for (const [call, params] of calls) seen[call] = await measure(call, params);
    const none = Object.fromEntries(LARGE.map((table) => [table, 0]));
    expect(seen).toEqual(Object.fromEntries(calls.map(([call]) => [call, none])));
  }, 60_000);
});
