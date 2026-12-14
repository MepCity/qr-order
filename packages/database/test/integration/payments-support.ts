import { randomBytes, randomUUID } from 'node:crypto';
import type pg from 'pg';
import {
  withTenant,
  writeTenant,
  type TenantDefinition,
  type WrittenTenant,
} from '../../src/index.js';
import {
  BURGER,
  POINTS,
  TEA,
  asGuest,
  guestAt,
  op,
  opsTenant,
  place,
  pointOf,
  type Guest,
  type Json,
  type LineSpec,
} from './operations-support.js';
import { firstOwner, login, member, type Login } from './staff-support.js';
import { connect, migrateScratch, scratchDatabase, type Scratch } from './support.js';

/**
 * Payment fixtures (0011/0012_payments): the operations tenant with online payment turned on and
 * a simulator account, the roles of stage G on their own connections, and the calls the guest
 * API, the admin API, the payments service and the hooks endpoint make. Nothing here talks to a
 * provider: the tests play the payments service themselves.
 */

/** The operations tenant with online payment on at the tenant level. */
export const payTenant = (name: string, online = true): TenantDefinition => {
  const base = opsTenant(name);
  return {
    ...base,
    settings: { payment: { methods: ['PAY_LATER', 'ROOM_CHARGE', 'ONLINE'], online } },
  };
};

export interface World {
  readonly db: Scratch;
  readonly owner: pg.Client;
  readonly su: pg.Client;
  readonly runtime: pg.Client;
  readonly staff: pg.Client;
  readonly payments: pg.Client;
  readonly hooks: pg.Client;
  readonly worker: pg.Client;
  readonly a: WrittenTenant;
  readonly b: WrittenTenant;
  readonly as: { owner: Login; manager: Login; staff: Login; otherOwner: Login };
  readonly accounts: { a: string; b: string };
  /** Extra connections opened with `more`, closed by `close`. */
  readonly extra: pg.Client[];
  nextPoint: number;
}

/**
 * A fresh scratch database with tenants a and b, both with a simulator account. The simulator is
 * switched on for the platform first, as qr_platform (decision 58: off by default), the way the
 * lab's sample data does it (packages/sample-data, seedSampleData).
 */
export async function world(): Promise<World> {
  const db = await scratchDatabase();
  await migrateScratch(db);
  const owner = await connect(db.owner);
  await owner.query("SELECT ledger.set_platform_switch('payments.simulatorEnabled', true)");
  const su = await connect(db.superuser);
  const staff = await connect(db.staff);
  const a = await writeTenant(owner, payTenant('a'));
  const b = await writeTenant(owner, payTenant('b'));
  const users = {
    owner: await firstOwner(owner, a.tenantId),
    manager: await member(su, a.tenantId, 'MANAGER'),
    staff: await member(su, a.tenantId, 'STAFF'),
    otherOwner: await firstOwner(owner, b.tenantId),
  };
  const as = {
    owner: await login(staff, users.owner),
    manager: await login(staff, users.manager),
    staff: await login(staff, users.staff),
    otherOwner: await login(staff, users.otherOwner),
  };
  const w: World = {
    db,
    owner,
    su,
    staff,
    runtime: await connect(db.runtime),
    payments: await connect(db.payments),
    hooks: await connect(db.hooks),
    worker: await connect(db.worker),
    a,
    b,
    as,
    accounts: { a: '', b: '' },
    extra: [],
    nextPoint: 0,
  };
  const accounts = {
    a: (await setAccount(w, as.owner)).id as string,
    b: (await setAccount(w, as.otherOwner)).id as string,
  };
  return { ...w, accounts };
}

export async function close(w: World | undefined) {
  if (!w) return;
  for (const client of [
    ...w.extra,
    w.worker,
    w.hooks,
    w.payments,
    w.runtime,
    w.staff,
    w.su,
    w.owner,
  ])
    await client.end().catch(() => undefined);
  await w.db.drop();
}

/** `n` more connections of one role, closed with the world. */
export async function more(w: World, url: string, n: number): Promise<pg.Client[]> {
  const clients = await Promise.all(Array.from({ length: n }, () => connect(url)));
  w.extra.push(...clients);
  return clients;
}

export const fingerprint = () => 'fp-' + randomBytes(6).toString('hex');

let credentialVersion = 0;
/** A credential version higher than any written before (ledger.set_payment_account). */
export const nextCredentialVersion = () => ++credentialVersion;

/** The tenant's simulator account, as the admin API sets it (a fake sealed credential). */
export const setAccount = (w: World, who: Login, provider = 'SIMULATOR', mode = 'TEST') =>
  op(w.staff, who, 'ledger.set_payment_account($1, $2, $3, 1, $4, $5)', [
    provider,
    mode,
    randomBytes(48),
    fingerprint(),
    nextCredentialVersion(),
  ]);

/**
 * A guest session at the next unused point of tenant a (or `t`). Once every point was used (a
 * long run of several seeds), the points are used again: the old visit there is closed first,
 * past its guard (replication role), so that the guest gets a visit of its own.
 */
export async function freshGuest(w: World, t: WrittenTenant = w.a): Promise<Guest> {
  const index = w.nextPoint++;
  if (index >= POINTS) {
    await w.su.query('BEGIN');
    try {
      await w.su.query("SET LOCAL session_replication_role = 'replica'");
      await w.su.query(
        'UPDATE visits SET closed_at = now() WHERE point_id = $1 AND closed_at IS NULL',
        [pointOf(t, index % POINTS).id],
      );
      await w.su.query('COMMIT');
    } catch (error) {
      await w.su.query('ROLLBACK');
      throw error;
    }
  }
  return guestAt(w.owner, t, index % POINTS);
}

/** Another guest at the same table: a new session of `g`'s visit. */
export async function tableMate(w: World, g: Guest): Promise<Guest> {
  const id = randomUUID();
  const hash = randomBytes(32).toString('hex');
  await withTenant(w.owner, g.tenant, () =>
    w.owner.query(
      'INSERT INTO guests (tenant_id, id, visit_id, token_hash) VALUES ($1, $2, $3, $4)',
      [g.tenant, id, g.visit, hash],
    ),
  );
  return { ...g, id, hash };
}

/** Rows as qr_owner sees them in `tenant`. */
export const own = async <T extends pg.QueryResultRow = Json>(
  w: World,
  tenant: string,
  sql: string,
  params: unknown[] = [],
) => (await withTenant(w.owner, tenant, () => w.owner.query<T>(sql, params))).rows;

/** Rows as the superuser sees them (every tenant, ledger tables included). */
export const sql = async <T extends pg.QueryResultRow = Json>(
  w: World,
  text: string,
  params: unknown[] = [],
) => (await w.su.query<T>(text, params)).rows;

export const roundRow = async (w: World, id: string) =>
  (await sql(w, 'SELECT * FROM rounds WHERE id = $1', [id]))[0]!;

export const roundVersion = async (w: World, id: string) =>
  (await roundRow(w, id)).version as number;

export const paymentRow = async (w: World, id: string) =>
  (await sql(w, 'SELECT * FROM ledger.payments WHERE id = $1', [id]))[0]!;

/** An accepted round of `g` (PAY_LATER, accepted by `who`, by default tenant a's owner). */
export async function acceptedRound(
  w: World,
  g: Guest,
  lines: readonly LineSpec[] = [TEA, BURGER],
  who: Login = w.as.owner,
) {
  const round = await place(w.runtime, g, { lines });
  await op(w.staff, who, 'accept_round($1, $2)', [round, await roundVersion(w, round)]);
  return round;
}

/** A round waiting for its online prepayment. */
export const prepaidRound = (w: World, g: Guest, lines: readonly LineSpec[] = [TEA, BURGER]) =>
  place(w.runtime, g, { method: 'ONLINE', lines });

export interface StartOptions {
  readonly round?: string | null;
  readonly amount?: number | null;
  readonly key?: string;
  readonly runtime?: pg.Client;
}

/** guest_start_payment as the guest API calls it. */
export const start = (
  w: World,
  g: Guest,
  scope: string,
  { round = null, amount = null, key = randomUUID(), runtime = w.runtime }: StartOptions = {},
) =>
  asGuest(runtime, g, 'ledger.guest_start_payment($1, $2, $3, $4, $5)', [
    g.hash,
    key,
    scope,
    round,
    amount,
  ]);

/** One payments-service call, in its own transaction. */
/**
 * The token of the service's claim on a payment, refund or event (NULL when nobody holds it):
 * every service write names it (ledger.claim_ok, decision 61).
 */
export async function claimOf(
  w: World,
  table: 'payments' | 'refunds' | 'payment_events',
  id: string,
): Promise<string | null> {
  const { rows } = await w.su.query<{ t: string | null }>(
    `SELECT claim_token AS t FROM ledger.${table} WHERE id = $1`,
    [id],
  );
  return rows[0]?.t ?? null;
}

export async function service<T = Json>(
  w: World,
  call: string,
  params: unknown[] = [],
  client: pg.Client = w.payments,
): Promise<T> {
  const { rows } = await client.query<{ r: T }>(`SELECT ${call} AS r`, params);
  return rows[0]!.r;
}

/** The service records a verified capture of the payment's own amount and currency. */
export const capture = (
  w: World,
  payment: string,
  amount: number,
  options: { currency?: string; at?: Date | null; client?: pg.Client; claim?: string } = {},
) =>
  service(
    w,
    "ledger.record_outcome($1, 'CAPTURED', $2, $3, NULL, $4, claim => $5)",
    [payment, amount, options.currency ?? 'TRY', options.at ?? null, options.claim ?? null],
    options.client,
  );

/** The service opens the provider session of a created payment. */
export async function open(
  w: World,
  payment: string,
  ref = 'ref-' + randomUUID(),
  claim: string | null = null,
) {
  return service(w, 'ledger.mark_session_opened($1, $2, $3, $4)', [
    payment,
    ref,
    { url: 'https://sim.invalid/pay/' + payment },
    claim,
  ]);
}

/**
 * What the database knows of one round's money, by the shared definitions, read in the round's
 * tenant (the ledger's row policies show a session without a tenant nothing).
 */
export async function money(w: World, round: string) {
  const tenant = (await sql(w, 'SELECT tenant_id FROM rounds WHERE id = $1', [round]))[0]!
    .tenant_id as string;
  const { rows } = await withTenant(w.su, tenant, () =>
    w.su.query<{ due: string; payable: string; held: string; settled: string; refunded: string }>(
      `SELECT round_due(r.id) AS due, round_payable(r.id) AS payable,
              ledger.round_held(r.tenant_id, r.id) AS held,
              (SELECT coalesce(sum(s.amount_minor), 0) FROM round_settlements s
               WHERE s.round_id = r.id) AS settled,
              ledger.round_refunded(r.tenant_id, r.id) AS refunded
       FROM rounds r WHERE r.id = $1`,
      [round],
    ),
  );
  const row = rows[0]!;
  return {
    due: Number(row.due),
    payable: Number(row.payable),
    held: Number(row.held),
    settled: Number(row.settled),
    refunded: Number(row.refunded),
  };
}

/** `SELECT <call> AS r` as the superuser inside `tenant` (ledger functions see that tenant). */
export async function inTenant<T = Json>(
  w: World,
  tenant: string,
  call: string,
  params: unknown[] = [],
): Promise<T> {
  const { rows } = await withTenant(w.su, tenant, () =>
    w.su.query<{ r: T }>(`SELECT ${call} AS r`, params),
  );
  return rows[0]!.r;
}

/**
 * The invariants of docs/tahsilat.md over every row of the database; an empty list when all
 * hold. Read as the superuser (no row policy), in one snapshot, from the tables themselves: the
 * ledger's definer functions would show a session without a tenant nothing.
 */
export async function violations(w: World): Promise<string[]> {
  const checks: Record<string, string> = {
    // What the provider captured is the payment's shares plus what it left unallocated
    // (decision 55); shares only in the payment's own currency, never above what it asked.
    capturedSplit: `SELECT p.id FROM ledger.payments p
      WHERE p.state = 'CAPTURED' AND p.captured_minor <> p.unallocated_minor
        + (SELECT coalesce(sum(s.amount_minor), 0) FROM round_settlements s
           WHERE (s.tenant_id, s.payment_id) = (p.tenant_id, p.id))`,
    sharesBeyondRequest: `SELECT p.id FROM ledger.payments p
      WHERE (SELECT coalesce(sum(s.amount_minor), 0) FROM round_settlements s
             WHERE (s.tenant_id, s.payment_id) = (p.tenant_id, p.id))
        > CASE WHEN p.captured_currency = p.currency THEN p.amount_minor ELSE 0 END`,
    // A provider share goes only to a round the payment held (its original scope), and never
    // more than it held of that round.
    sharesOutsideScope: `SELECT s.id FROM round_settlements s
      WHERE s.source = 'PROVIDER' AND s.amount_minor > coalesce((SELECT sum(h.amount_minor)
        FROM ledger.payment_holds h
        WHERE (h.tenant_id, h.payment_id, h.round_id) = (s.tenant_id, s.payment_id, s.round_id)), 0)`,
    // A short prepayment, or one in another currency, settles nothing (decision 55).
    shortPrepaymentSettled: `SELECT p.id FROM ledger.payments p
      WHERE p.prepaid AND p.state = 'CAPTURED'
        AND (p.captured_minor < p.amount_minor OR p.captured_currency <> p.currency)
        AND EXISTS (SELECT 1 FROM round_settlements s
                    WHERE (s.tenant_id, s.payment_id) = (p.tenant_id, p.id))`,
    // Every amount or currency difference has its finding.
    mismatchWithoutFinding: `SELECT p.id FROM ledger.payments p
      WHERE p.state = 'CAPTURED'
        AND (p.captured_minor <> p.amount_minor OR p.captured_currency <> p.currency)
        AND NOT EXISTS (SELECT 1 FROM ledger.reconciliation_findings f
          WHERE f.payment_id = p.id AND f.kind IN ('AMOUNT_MISMATCH', 'CURRENCY_MISMATCH'))`,
    // Refunds go back in the currency the provider captured; manual refunds keep their round's
    // historical currency.
    refundCurrency: `SELECT f.id FROM ledger.refunds f
      JOIN ledger.payments p ON (p.tenant_id, p.id) = (f.tenant_id, f.payment_id)
      WHERE f.source = 'PROVIDER' AND f.currency <> p.captured_currency`,
    manualRefundCurrency: `SELECT f.id FROM ledger.refunds f
      JOIN ledger.refund_allocations a ON (a.tenant_id, a.refund_id) = (f.tenant_id, f.id)
      JOIN rounds r ON (r.tenant_id, r.id) = (a.tenant_id, a.round_id)
      WHERE f.source = 'MANUAL' AND f.currency <> r.currency`,
    // Only a captured payment has shares.
    sharesOfUncaptured: `SELECT p.id FROM ledger.payments p
      WHERE p.state <> 'CAPTURED' AND EXISTS (SELECT 1 FROM round_settlements s
        WHERE (s.tenant_id, s.payment_id) = (p.tenant_id, p.id))`,
    // Refunds of a payment that did not fail never exceed it, nor its unallocated part.
    refundsAboveCapture: `SELECT p.id FROM ledger.payments p
      JOIN ledger.refunds f ON (f.tenant_id, f.payment_id) = (p.tenant_id, p.id)
      WHERE f.state <> 'FAILED'
      GROUP BY p.id, p.state, p.captured_minor, p.unallocated_minor
      HAVING p.state <> 'CAPTURED' OR sum(f.amount_minor) > p.captured_minor
          OR sum(f.unallocated_minor) > p.unallocated_minor`,
    // A refund's allocations and unallocated part make up its amount (manual refunds included).
    refundSplit: `SELECT f.id FROM ledger.refunds f
      WHERE f.amount_minor <> f.unallocated_minor + (SELECT coalesce(sum(a.amount_minor), 0)
        FROM ledger.refund_allocations a WHERE (a.tenant_id, a.refund_id) = (f.tenant_id, f.id))`,
    // A payment that ended holds nothing.
    holdsOfEnded: `SELECT h.payment_id FROM ledger.payment_holds h
      JOIN ledger.payments p ON (p.tenant_id, p.id) = (h.tenant_id, h.payment_id)
      WHERE h.released_at IS NULL AND p.state NOT IN ('CREATED', 'PENDING')`,
    // A payment under way holds exactly its amount.
    holdsOfOpen: `SELECT p.id FROM ledger.payments p
      WHERE p.state IN ('CREATED', 'PENDING') AND p.amount_minor <> (SELECT
        coalesce(sum(h.amount_minor), 0) FROM ledger.payment_holds h
        WHERE (h.tenant_id, h.payment_id) = (p.tenant_id, p.id) AND h.released_at IS NULL)`,
    // What a round keeps (collections less refunds that did not fail) never exceeds its value
    // (its total once lines were voided after collection: the excess is then a refund debt,
    // docs/tahsilat.md "Borç tanımları"), nor falls below nothing.
    roundOverpaid: `SELECT x.id FROM (
        SELECT r.id, r.total_minor, round_value(r.id) AS value,
               EXISTS (SELECT 1 FROM line_voids v WHERE v.round_id = r.id) AS voided,
               (SELECT coalesce(sum(s.amount_minor), 0) FROM round_settlements s
                WHERE s.round_id = r.id) - (SELECT coalesce(sum(a.amount_minor), 0) FROM ledger.refund_allocations a
                  JOIN ledger.refunds f ON (f.tenant_id, f.id) = (a.tenant_id, a.refund_id)
                  WHERE a.round_id = r.id AND f.state <> 'FAILED') AS net
        FROM rounds r WHERE r.payment_method <> 'ROOM_CHARGE') AS x
      WHERE x.net < 0 OR x.net > CASE WHEN x.voided THEN x.total_minor ELSE x.value END`,
    // A prepaid round leaves AWAITING_PAYMENT for ACCEPTED only fully collected.
    acceptedUnpaid: `SELECT r.id FROM rounds r
      WHERE r.payment_method = 'ONLINE' AND r.accepted_at IS NOT NULL AND r.total_minor >
        (SELECT coalesce(sum(s.amount_minor), 0) FROM round_settlements s WHERE s.round_id = r.id)`,
    // A prepaid round whose payment ended without paying it (unpaid, short, another currency),
    // with no payment within its bound holding it, is rejected.
    prepaidLeftWaiting: `SELECT r.id FROM rounds r
      WHERE r.state = 'AWAITING_PAYMENT'
        AND EXISTS (SELECT 1 FROM ledger.payments p WHERE p.scope_round_id = r.id AND p.prepaid
                    AND p.state NOT IN ('CREATED', 'PENDING'))
        AND NOT EXISTS (SELECT 1 FROM ledger.payment_holds h
             JOIN ledger.payments p ON (p.tenant_id, p.id) = (h.tenant_id, h.payment_id)
             WHERE h.round_id = r.id AND h.released_at IS NULL
               AND p.expires_at + interval '5 minutes' > now())`,
    // A prepaid round is never released to the kitchen while its payment's outcome is open
    // (the guest's withdrawal releases nothing).
    releasedWhileOpen: `SELECT r.id FROM rounds r
      WHERE r.payment_method = 'ONLINE'
        AND r.state NOT IN ('AWAITING_PAYMENT', 'REJECTED', 'WITHDRAWN')
        AND r.accepted_by IS NULL
        AND (SELECT coalesce(sum(s.amount_minor), 0) FROM round_settlements s
             WHERE s.round_id = r.id) < r.total_minor`,
    // Every provider share names a captured payment of the same visit.
    foreignShares: `SELECT s.id FROM round_settlements s
      LEFT JOIN ledger.payments p ON (p.tenant_id, p.id) = (s.tenant_id, s.payment_id)
      WHERE s.source = 'PROVIDER' AND (p.id IS NULL OR p.visit_id <> s.visit_id)`,
    // One refund under way per payment, at most.
    openRefunds: `SELECT f.payment_id FROM ledger.refunds f
      WHERE f.state IN ('REQUESTED', 'SENDING', 'UNKNOWN') AND f.payment_id IS NOT NULL
      GROUP BY f.payment_id HAVING count(*) > 1`,
  };
  // The day-end report agrees with the ledger, per branch and business day: its provider
  // collections are what the payments captured that day put on rounds (captured less
  // unallocated), and what the day's rounds may still be paid and owe back is round_payable and
  // round_due of those rounds. ledger_day_orders is what ledger.day_report reads.
  const days = `SELECT DISTINCT p.tenant_id, p.branch_id, p.captured_day::text AS day
      FROM ledger.payments p WHERE p.captured_day IS NOT NULL
    UNION SELECT DISTINCT r.tenant_id, r.branch_id, r.business_day::text FROM rounds r`;
  const report = `WITH o AS (SELECT ledger_day_orders($1, $2, $3::date) AS o)
    SELECT
      coalesce((SELECT jsonb_object_agg(x.currency, x.total) FROM (
        SELECT e ->> 'currency' AS currency, sum((e ->> 'amountMinor')::bigint) AS total
        FROM jsonb_array_elements(o -> 'settlements') AS e WHERE e ->> 'source' = 'PROVIDER'
        GROUP BY e ->> 'currency') AS x), '{}'::jsonb)
        = coalesce((SELECT jsonb_object_agg(x.currency, x.total) FROM (
          SELECT p.currency, sum(p.captured_minor - p.unallocated_minor)::bigint AS total
          FROM ledger.payments p
          WHERE (p.tenant_id, p.branch_id, p.captured_day) = ($1, $2, $3::date)
            AND p.captured_minor > p.unallocated_minor
          GROUP BY p.currency) AS x), '{}'::jsonb)
      AND coalesce((SELECT jsonb_object_agg(e ->> 'currency', (e ->> 'amountMinor')::bigint)
        FROM jsonb_array_elements(o -> 'payable') AS e), '{}'::jsonb)
        = coalesce((SELECT jsonb_object_agg(x.currency, x.total) FROM (
          SELECT r.currency, sum(round_payable(r.id))::bigint AS total
          FROM rounds r WHERE (r.tenant_id, r.branch_id, r.business_day) = ($1, $2, $3::date)
          GROUP BY r.currency HAVING sum(round_payable(r.id)) > 0) AS x), '{}'::jsonb)
      AND coalesce((SELECT jsonb_object_agg(e ->> 'currency', (e ->> 'amountMinor')::bigint)
        FROM jsonb_array_elements(o -> 'refundDebt') AS e), '{}'::jsonb)
        = coalesce((SELECT jsonb_object_agg(x.currency, x.total) FROM (
          SELECT r.currency, sum(greatest(-round_due(r.id), 0))::bigint AS total
          FROM rounds r WHERE (r.tenant_id, r.branch_id, r.business_day) = ($1, $2, $3::date)
          GROUP BY r.currency HAVING sum(greatest(-round_due(r.id), 0)) > 0) AS x), '{}'::jsonb)
      AS ok FROM o`;
  const found: string[] = [];
  await w.su.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
  try {
    for (const [name, query] of Object.entries(checks)) {
      const { rows } = await w.su.query<{ id: string }>(query.replace('SELECT', 'SELECT DISTINCT'));
      for (const row of rows) found.push(name + ' ' + Object.values(row)[0]);
    }
    for (const d of (await w.su.query<{ tenant_id: string; branch_id: string; day: string }>(days))
      .rows) {
      await w.su.query("SELECT set_config('qr.tenant', $1, true)", [d.tenant_id]);
      const ok = (await w.su.query<{ ok: boolean }>(report, [d.tenant_id, d.branch_id, d.day]))
        .rows[0]!.ok;
      if (!ok) found.push(`dayReport ${d.branch_id} ${d.day}`);
    }
  } finally {
    await w.su.query('COMMIT');
  }
  return found;
}

export { BURGER, TEA };
