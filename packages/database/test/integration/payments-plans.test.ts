import { randomBytes } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withTenant, writeTenant, type WrittenTenant } from '../../src/index.js';
import { asGuest, op, pointOf, type Guest, type Json } from './operations-support.js';
import {
  BURGER,
  TEA,
  acceptedRound,
  capture,
  claimOf,
  close,
  freshGuest,
  open,
  payTenant,
  paymentRow,
  start,
  world,
  type World,
} from './payments-support.js';
import { inStaff } from './staff-support.js';

/**
 * The payment functions stay within their tenant's rows, and the service's claims within the
 * rows they look for, when another tenant is large: every ledger table (and the collections) is
 * reached through an index, never by a sequential scan. Measured as operations-plans.test.ts
 * measures the read models: the scan counters before and after each call, as each role makes it.
 */
const LARGE = [
  'ledger.payments',
  'ledger.payment_holds',
  'ledger.refunds',
  'ledger.refund_allocations',
  'ledger.payment_events',
  'ledger.reconciliation_findings',
  'public.round_settlements',
];
const N = 20_000;

let w: World;
let noise: WrittenTenant;
let g: Guest;
let paid: Json;
let pending: Json;

beforeAll(async () => {
  w = await world();
  noise = await writeTenant(w.owner, payTenant('n'));
  // A little of everything in tenant a.
  g = await freshGuest(w);
  await acceptedRound(w, g, [TEA, BURGER]);
  const p = await start(w, g, 'TABLE', { amount: 5000 });
  await open(w, p.id, 'sim-plan');
  await capture(w, p.id, 5000);
  paid = await paymentRow(w, p.id);
  pending = await start(w, g, 'TABLE', { amount: 5000 });

  // The other tenant: tens of thousands of finished payments, holds, refunds, events, findings
  // and collections, written with triggers and foreign keys off (a superuser's bulk load).
  const su = w.su;
  const branch = pointOf(noise, 0).branchId;
  await su.query("SET session_replication_role = 'replica'");
  const account = (
    await su.query<{ id: string }>(
      `INSERT INTO ledger.payment_accounts (tenant_id, provider, mode, credential, key_version,
         credential_version, fingerprint)
       VALUES ($1, 'SIMULATOR', 'TEST', $2, 1, 1, 'fp-noise-1') RETURNING id`,
      [noise.tenantId, randomBytes(16)],
    )
  ).rows[0]!.id;
  await su.query(
    `INSERT INTO ledger.payments (tenant_id, id, branch_id, visit_id, account_id, scope,
       amount_minor, currency, state, request_key, fingerprint, order_code, return_code,
       provider_ref, created_at, business_day, expires_at, opened_at, redirect, ended_at,
       captured_at, captured_day, captured_minor, captured_currency)
     SELECT $1, gen_random_uuid(), $2, gen_random_uuid(), $3, 'TABLE', 1000, 'TRY', 'CAPTURED',
       gen_random_uuid(), md5(g::text), upper(substr(md5(g::text), 1, 20)),
       rtrim(translate(encode(sha256(convert_to('n' || g, 'UTF8')), 'base64'), '+/', '-_'), '='),
       'n-' || g, now() - make_interval(mins => g), current_date - (g % 30),
       now() + interval '1 day', now(), '{}', now(), now(), current_date - (g % 30), 1000, 'TRY'
     FROM generate_series(1, $4::int) AS g`,
    [noise.tenantId, branch, account, N],
  );
  await su.query(
    `INSERT INTO ledger.payment_holds (tenant_id, payment_id, visit_id, round_id, position,
       amount_minor, released_at)
     SELECT p.tenant_id, p.id, p.visit_id, gen_random_uuid(), 0, 1000, now()
     FROM ledger.payments AS p WHERE p.tenant_id = $1`,
    [noise.tenantId],
  );
  await su.query(
    `INSERT INTO round_settlements (tenant_id, round_id, visit_id, method, amount_minor, source,
       payment_id, recorded_at, business_day)
     SELECT p.tenant_id, gen_random_uuid(), p.visit_id, 'ONLINE', 1000, 'PROVIDER', p.id,
       p.captured_at, p.captured_day
     FROM ledger.payments AS p WHERE p.tenant_id = $1`,
    [noise.tenantId],
  );
  await su.query(
    `INSERT INTO ledger.refunds (tenant_id, branch_id, visit_id, payment_id, source, method,
       amount_minor, currency, state, reason_code, reason, requested_by, business_day, sent_at,
       completed_at, completed_day, created_at)
     SELECT p.tenant_id, p.branch_id, p.visit_id, p.id, 'PROVIDER', 'ONLINE', 100, 'TRY',
       'SUCCEEDED', 'STAFF', 'x', gen_random_uuid(), p.business_day, now(), now(),
       p.business_day, p.created_at
     FROM ledger.payments AS p WHERE p.tenant_id = $1`,
    [noise.tenantId],
  );
  await su.query(
    `INSERT INTO ledger.refund_allocations (tenant_id, refund_id, visit_id, round_id, amount_minor)
     SELECT f.tenant_id, f.id, f.visit_id, gen_random_uuid(), 100 FROM ledger.refunds AS f
     WHERE f.tenant_id = $1`,
    [noise.tenantId],
  );
  await su.query(
    `INSERT INTO ledger.payment_events (tenant_id, account_id, digest, body_sealed,
       body_key_version, received_at, body_purged_at, state, processed_at)
     SELECT $1, $2, sha256(convert_to('e' || g, 'UTF8')), NULL, 1, now(), now(), 'PROCESSED',
       now()
     FROM generate_series(1, $3::int) AS g`,
    [noise.tenantId, account, N],
  );
  await su.query(
    `INSERT INTO ledger.reconciliation_findings (tenant_id, account_id, kind, dedupe_key,
       created_at, branch_id, business_day)
     SELECT $1, $2, 'MISSING_LOCAL', 'n' || g, now() - make_interval(mins => g), $4,
       current_date - (g % 30)
     FROM generate_series(1, $3::int) AS g`,
    [noise.tenantId, account, N, branch],
  );
  await su.query("SET session_replication_role = 'origin'");
  await su.query(`ANALYZE ${LARGE.join(', ')}`);
}, 180_000);
afterAll(async () => {
  await close(w);
});

async function scans() {
  await w.su.query('SELECT pg_stat_clear_snapshot()');
  const { rows } = await w.su.query<{ table: string; seq: string }>(
    `SELECT schemaname || '.' || relname AS table, seq_scan::text AS seq FROM pg_stat_user_tables
     WHERE schemaname || '.' || relname = ANY ($1)`,
    [LARGE],
  );
  return Object.fromEntries(rows.map((r) => [r.table, Number(r.seq)]));
}

/** The scans of the large tables while `run` makes one call on `client`. */
async function measure(client: pg.Client, run: () => Promise<unknown>) {
  const before = await scans();
  const result = await run();
  expect(result).not.toBeNull();
  // Statistics reach the shared counters when the backend reports them.
  await client.query('SELECT pg_stat_force_next_flush()');
  await client.query('SELECT 1');
  const after = await scans();
  return Object.fromEntries(
    LARGE.map((table) => [table, (after[table] ?? 0) - (before[table] ?? 0)]),
  );
}
const none = Object.fromEntries(LARGE.map((table) => [table, 0]));

describe('payment functions on a large neighbour', () => {
  it('the control: a call without index scans is seen scanning', async () => {
    const seen = await measure(w.staff, () =>
      inStaff(w.staff, w.as.owner.token, async () => {
        await w.staff.query('SET LOCAL enable_indexscan = off');
        await w.staff.query('SET LOCAL enable_bitmapscan = off');
        return (await w.staff.query('SELECT ledger.list_payments($1) AS r', [g.branch])).rows[0].r;
      }),
    );
    expect(seen['ledger.payments']).toBeGreaterThan(0);
  });

  it('staff reads scan no large table sequentially', async () => {
    const calls: [string, unknown[]][] = [
      ['ledger.list_payments($1)', [g.branch]],
      ['ledger.list_payments($1, current_date)', [g.branch]],
      ["ledger.list_payments($1, NULL, NULL, NULL, 50, ARRAY['CAPTURED'])", [g.branch]],
      ["ledger.list_payments($1, NULL, NULL, NULL, 50, ARRAY['CREATED', 'PENDING'])", [g.branch]],
      ['ledger.list_payments($1, NULL, NULL, NULL, 50, NULL, $2)', [g.branch, g.visit]],
      ['ledger.payment_detail($1)', [paid.id]],
      ['ledger.list_refunds($1)', [g.branch]],
      ['ledger.day_report($1, $2::date)', [g.branch, paid.captured_day]],
      ['ledger.day_report($1)', [g.branch]],
      ['ledger.list_findings()', []],
      ['ledger.list_findings(NULL, NULL, 50, $1)', [paid.id]],
      ['ledger.list_findings(NULL, NULL, 50, NULL, $1)', [g.branch]],
      ['ledger.list_findings(NULL, NULL, 50, NULL, $1, current_date)', [g.branch]],
      ['ledger.list_findings(NULL, NULL, 50, account_level => true)', []],
      ['ledger.list_payment_accounts()', []],
      ['visit_detail($1)', [g.visit]],
    ];
    const seen: Record<string, Record<string, number>> = {};
    for (const [call, params] of calls)
      seen[call] = await measure(w.staff, () => op(w.staff, w.as.owner, call, params));
    expect(seen).toEqual(Object.fromEntries(calls.map(([call]) => [call, none])));
  }, 60_000);

  it('guest calls scan no large table sequentially', async () => {
    const calls: [string, unknown[]][] = [
      ['ledger.guest_bill($1)', [g.hash]],
      ['ledger.guest_payment($1, $2)', [g.hash, paid.id]],
      ['ledger.guest_payment_by_return($1, $2)', [g.hash, paid.return_code]],
      ['guest_rounds($1)', [g.hash]],
      ['guest_rounds_token($1)', [g.hash]],
    ];
    const seen: Record<string, Record<string, number>> = {};
    for (const [call, params] of calls)
      seen[call] = await measure(w.runtime, () => asGuest(w.runtime, g, call, params));
    // The return page without a session: no tenant context at all, found by its code alone.
    const noSession = 'ledger.payment_by_return($1)';
    seen[noSession] = await measure(
      w.runtime,
      async () => (await w.runtime.query(`SELECT ${noSession} AS r`, [paid.return_code])).rows[0].r,
    );
    expect(seen).toEqual(
      Object.fromEntries([...calls.map(([call]) => call), noSession].map((call) => [call, none])),
    );
  }, 60_000);

  it('the service, the hooks and the cleanup job scan no large table sequentially', async () => {
    const svc = (call: string, params: unknown[]) => async () =>
      (await w.payments.query(`SELECT ${call} AS r`, params)).rows[0].r ?? 'none';
    const seen: Record<string, Record<string, number>> = {};
    let pendingClaim: string | null = null;
    const runs: [string, pg.Client, () => Promise<unknown>][] = [
      ['claim_payments', w.payments, svc('(SELECT count(*) FROM ledger.claim_payments(10))', [])],
      ['claim_refunds', w.payments, svc('(SELECT count(*) FROM ledger.claim_refunds(10))', [])],
      ['claim_events', w.payments, svc('(SELECT count(*) FROM ledger.claim_events(10))', [])],
      [
        'find_payment',
        w.payments,
        svc('(SELECT count(*) FROM ledger.find_payment($1, $2))', [
          paid.account_id,
          paid.order_code,
        ]),
      ],
      [
        'reconcile_window',
        w.payments,
        svc("(SELECT count(*) FROM ledger.reconcile_window($1, now() - interval '1 day', now()))", [
          paid.account_id,
        ]),
      ],
      [
        'claim_reconciliation',
        w.payments,
        svc('(SELECT count(*) FROM ledger.claim_reconciliation(10))', []),
      ],
      [
        'record_outcome',
        w.payments,
        // Claimed above (ASK): the holder's write names its claim (decision 61).
        async () =>
          svc("ledger.record_outcome($1, 'CAPTURED', 5000, 'TRY', claim => $2)", [
            pending.id,
            pendingClaim,
          ])(),
      ],
      [
        'hook_record',
        w.hooks,
        async () =>
          (
            await w.hooks.query('SELECT ledger.hook_record($1, $2, $3, 1) AS r', [
              paid.account_id,
              randomBytes(32),
              randomBytes(8),
            ])
          ).rows[0].r,
      ],
      [
        'visit_busy',
        w.worker,
        async () =>
          (await w.worker.query('SELECT visit_busy($1, $2) AS r', [w.a.tenantId, g.visit])).rows[0]
            .r,
      ],
      [
        'purge_payment_data',
        w.worker,
        async () => (await w.worker.query('SELECT ledger.purge_payment_data(10) AS r')).rows[0].r,
      ],
    ];
    for (const [name, client, run] of runs) {
      if (name === 'record_outcome') pendingClaim = await claimOf(w, 'payments', pending.id);
      seen[name] = await measure(client, run);
    }
    expect(seen).toEqual(Object.fromEntries(runs.map(([name]) => [name, none])));
    // The capture went through: the books of tenant a are unchanged by the noise.
    const rows = await withTenant(w.owner, w.a.tenantId, () =>
      w.owner.query('SELECT count(*)::int AS n FROM round_settlements WHERE visit_id = $1', [
        g.visit,
      ]),
    );
    expect(rows.rows[0].n).toBe(2);
  }, 60_000);
});
