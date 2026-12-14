import type pg from 'pg';
import type { SimulatorScenario } from '@qr/payments/simulator';
import { guestCall, staffCall, type Tenant } from './payments-support.js';
import type { Paid, Stack } from './payments-stack.js';

/**
 * Reading and nudging the ledger in the integration tests. State is asserted through the
 * contract's read functions (guest_payment, payment_detail, list_findings); the superuser only
 * reads rows the functions do not show (events) and moves time (leases, expiry) past guards.
 */

export type Json = Record<string, unknown>;

export const guestPayment = (s: Stack, p: Paid) =>
  guestCall<Json>(s.runtime, p.guest, 'ledger.guest_payment($1, $2)', [p.guest.hash, p.payment]);

export const detail = (s: Stack, t: Tenant, payment: string) =>
  staffCall<Json>(s.staff, t.staffToken, 'ledger.payment_detail($1)', [payment]);

export async function findings(s: Stack, t: Tenant): Promise<Json[]> {
  const page = await staffCall<{ items: Json[] }>(
    s.staff,
    t.staffToken,
    'ledger.list_findings()',
    [],
  );
  return page.items;
}

export const rows = async <T extends pg.QueryResultRow = Json>(
  s: Stack,
  sql: string,
  params: unknown[] = [],
) => (await s.su.query<T>(sql, params)).rows;

export const events = (s: Stack, account: string) =>
  rows<{ id: string; state: string; invalid_reason: string | null; payment_id: string | null }>(
    s,
    'SELECT id, state, invalid_reason, payment_id FROM ledger.payment_events WHERE account_id = $1 ORDER BY received_at, id',
    [account],
  );

/**
 * Every lease and every back-off runs out now (claimed_until and not_before are free to change:
 * leases are not a guarded column).
 */
export async function expireLeases(s: Stack) {
  for (const table of ['payments', 'refunds', 'payment_events'])
    await s.su.query(
      `UPDATE ledger.${table}
       SET claimed_until = CASE WHEN claimed_until IS NULL THEN NULL ELSE now() - interval '1 second' END,
           not_before = CASE WHEN not_before IS NULL THEN NULL ELSE now() - interval '1 second' END
       WHERE claimed_until IS NOT NULL OR not_before IS NOT NULL`,
    );
}

/** Every back-off runs out now (the items wait no longer); leases stay. */
export async function endBackoff(s: Stack) {
  for (const table of ['payments', 'refunds', 'payment_events'])
    await s.su.query(
      `UPDATE ledger.${table} SET not_before = now() - interval '1 second' WHERE not_before IS NOT NULL`,
    );
}

/** Moves a row's fixed times, past its guard (replication role), as time passing would. */
export async function pastGuard(s: Stack, sql: string, params: unknown[]) {
  await s.su.query('BEGIN');
  try {
    await s.su.query("SET LOCAL session_replication_role = 'replica'");
    await s.su.query(sql, params);
    await s.su.query('COMMIT');
  } catch (error) {
    await s.su.query('ROLLBACK');
    throw error;
  }
}

/** The payment's expiry passed `seconds` ago. */
export const expire = (s: Stack, payment: string, seconds = 1) =>
  pastGuard(
    s,
    `UPDATE ledger.payments SET expires_at = now() - make_interval(secs => $2),
       created_at = least(created_at, now() - make_interval(secs => $2 + 900))
     WHERE id = $1`,
    [payment, seconds],
  );

/** The payment and its simulator session moved `days` back (created, expiry, capture). */
export async function daysAgo(s: Stack, payment: string, session: string, days: number) {
  await pastGuard(
    s,
    `UPDATE ledger.payments SET created_at = created_at - make_interval(days => $2),
       expires_at = expires_at - make_interval(days => $2) WHERE id = $1`,
    [payment, days],
  );
  const shift = days * 24 * 3_600_000;
  const old = s.sim.state.sessions.get(session);
  if (!old) throw new Error('no session');
  s.sim.state.sessions.set(session, {
    ...old,
    createdAt: old.createdAt - shift,
    captured: old.captured ? { ...old.captured, at: old.captured.at - shift } : null,
  });
}

/** The simulator's session behind a PENDING payment, from the redirect the guest sees. */
export async function sessionOf(s: Stack, p: Paid): Promise<string> {
  const seen = await guestPayment(s, p);
  const redirect = seen?.redirect as { kind?: string; url?: string } | undefined;
  const url = redirect?.url ?? '';
  if (!url.startsWith(s.sim.origin + '/pay/')) throw new Error('no simulator redirect');
  return url.slice((s.sim.origin + '/pay/').length);
}

/** The guest's choice on the simulator's page, through its control API. */
export async function complete(
  s: Stack,
  session: string,
  scenario: SimulatorScenario,
  delayMs?: number,
) {
  const response = await s.control(`/control/sessions/${session}/complete`, {
    scenario,
    ...(delayMs === undefined ? {} : { delayMs }),
  });
  if (!response.ok) throw new Error('complete refused: ' + response.status);
}

export async function waitFor<T>(
  what: string,
  fn: () => Promise<T | false | null | undefined>,
  ms = 10_000,
) {
  const until = Date.now() + ms;
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() > until) throw new Error('timed out waiting for ' + what);
    await new Promise((done) => setTimeout(done, 50));
  }
}

/** Waits until `deliveries` notifications of `session` were made and all answered 200. */
export const delivered = (s: Stack, session: string, deliveries = 1) =>
  waitFor('notifications of ' + session, () => {
    const sent = s.sim.notifier.sent.filter((n) => n.reference === session);
    const made = sent.reduce((sum, n) => sum + n.attempts, 0);
    const done = made >= deliveries && sent.every((n) => n.status === 200);
    return Promise.resolve(done ? sent : null);
  });

/** Opens the payment's session through the service and returns the simulator's session id. */
export async function opened(s: Stack, p: Paid, service = s.service()) {
  await service.cycle({ expire: false });
  return sessionOf(s, p);
}

export const cycle = (service: ReturnType<Stack['service']>) => service.cycle({ expire: false });

/**
 * Staff void the round's lines after it was paid (its tickets' first items): the round now owes
 * the guest money back (round_due < 0), which a staff refund may return.
 */
export async function voidRound(s: Stack, t: Tenant, round: string) {
  const tickets = await rows<{ id: string; version: number }>(
    s,
    'SELECT id, version FROM tickets WHERE round_id = $1',
    [round],
  );
  if (!tickets.length) throw new Error('no tickets');
  for (const ticket of tickets)
    await staffCall(s.staff, t.staffToken, "void_ticket_item($1, 1, $2, 'iade testi')", [
      ticket.id,
      ticket.version,
    ]);
}

/** A refund of the payment, as staff ask for it (payments.refund). */
export async function refund(s: Stack, t: Tenant, payment: string, amount: number) {
  const seen = await detail(s, t, payment);
  return staffCall<Json>(s.staff, t.staffToken, 'ledger.request_refund($1, $2, $3, $4)', [
    payment,
    seen.version,
    amount,
    'Test iadesi',
  ]);
}

export const refundState = async (s: Stack, id: string) =>
  (await rows<{ state: string }>(s, 'SELECT state FROM ledger.refunds WHERE id = $1', [id]))[0]
    ?.state;
