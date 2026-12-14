import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withTenant, writeTenant, type TenantDefinition } from '../../src/index.js';
import { guestAt, op, opsTenant, pointOf, type Guest } from './operations-support.js';
import {
  BURGER,
  TEA,
  acceptedRound,
  capture,
  claimOf,
  close,
  money,
  open,
  paymentRow,
  roundVersion,
  service,
  setAccount,
  sql,
  start,
  violations,
  world,
  type World,
} from './payments-support.js';
import { failure, firstOwner, inStaff, login, type Login } from './staff-support.js';

/**
 * Historical currency & in-flight branch currency-change guard (F-1, decision 66 / O-2):
 * - Every round, payment, settlement, refund, and visit keeps its historical currency even after
 *   its branch changes currency.
 * - Changing a branch's currency is refused ONLY while work is in flight (open visits, non-terminal
 *   payments CREATED/PENDING, non-terminal refunds REQUESTED/SENDING/UNKNOWN, active holds); debt
 *   on closed visits and unallocated remainders on finished payments no longer block, and later
 *   manual settlements/refunds on those historical rounds stay in the old currency.
 */

let w: World;

beforeAll(async () => {
  w = await world();
}, 60_000);

afterAll(async () => {
  await close(w);
});

interface Isolated {
  readonly tenantId: string;
  readonly branchId: string;
  readonly owner: Login;
  readonly guest: (pointIndex?: number) => Promise<Guest>;
}

async function isolatedBranch(tag: string): Promise<Isolated> {
  const name = `cur-${tag}-${randomUUID().slice(0, 8)}`;
  const base = opsTenant(name);
  const def: TenantDefinition = {
    ...base,
    settings: { payment: { methods: ['PAY_LATER', 'ROOM_CHARGE', 'ONLINE'], online: true } },
    brands: base.brands.map((brand) => ({
      ...brand,
      branches: brand.branches.map((branch) => ({
        ...branch,
        areas: branch.areas.map((area) => ({
          ...area,
          points: area.points.slice(0, 2).map((point) => ({ ...point, openVisit: false })),
        })),
      })),
    })),
  };
  const written = await writeTenant(w.owner, def);
  const user = await firstOwner(w.owner, written.tenantId);
  const owner = await login(w.staff, user);
  await setAccount(w, owner);
  const branchId = pointOf(written, 0).branchId;
  return {
    tenantId: written.tenantId,
    branchId,
    owner,
    guest: (pointIndex = 0) => guestAt(w.owner, written, pointIndex),
  };
}

async function serveAll(g: Guest, who: Login) {
  const tickets = await sql(w, 'SELECT id FROM tickets WHERE visit_id = $1', [g.visit]);
  for (const { id } of tickets)
    for (;;) {
      const t = (await sql(w, 'SELECT state, version FROM tickets WHERE id = $1', [id]))[0]!;
      if (t.state === 'SERVED' || t.state === 'CANCELLED') break;
      await op(w.staff, who, 'advance_ticket($1, $2)', [id, t.version]);
    }
}

async function closeVisit(g: Guest, who: Login, force = false) {
  const v = (await sql(w, 'SELECT version FROM visits WHERE id = $1', [g.visit]))[0]!;
  await op(w.staff, who, 'close_visit($1, $2, $3, $4)', [g.visit, v.version, 'audit', force]);
}

async function switchCurrencyAsStaff(iso: Isolated, currency: string) {
  return inStaff(w.staff, iso.owner.token, () =>
    w.staff.query('UPDATE branches SET currency = $2 WHERE id = $1', [iso.branchId, currency]),
  );
}

describe('F-1 / O-2 (decision 66): historical currency & in-flight branch currency-change guard', () => {
  it('allows branch currency change on a closed unpaid TRY visit and keeps manual settlement in TRY', async () => {
    const iso = await isolatedBranch('closed-unpaid');
    const g = await iso.guest();
    const round = await acceptedRound(w, g, [TEA], iso.owner);
    await serveAll(g, iso.owner);
    // Open visit still blocks with branches_currency_open_visit.
    expect(await failure(switchCurrencyAsStaff(iso, 'EUR'))).toEqual({
      code: '23514',
      constraint: 'branches_currency_open_visit',
    });
    await closeVisit(g, iso.owner);
    expect(await money(w, round)).toMatchObject({ payable: 5000, due: 5000 });

    // Closed unpaid TRY visit no longer blocks: switch TRY -> EUR succeeds.
    await switchCurrencyAsStaff(iso, 'EUR');
    const [branchRow] = await sql(w, 'SELECT currency FROM branches WHERE id = $1', [iso.branchId]);
    expect(branchRow!.currency).toBe('EUR');

    // Recording a manual settlement on the old closed round stays TRY (never EUR).
    const settled = await op(
      w.staff,
      iso.owner,
      "record_manual_settlement($1, $2, 'CASH', 5000, 'late-try', false)",
      [round, await roundVersion(w, round)],
    );
    expect(settled.currency).toBe('TRY');
    const detail = await op(w.staff, iso.owner, 'visit_detail($1)', [g.visit]);
    expect(detail.currency).toBe('TRY');
    const day = (
      await sql(w, 'SELECT business_day::text AS d FROM round_settlements WHERE round_id = $1', [
        round,
      ])
    )[0]!.d as string;
    const report = await op(w.staff, iso.owner, 'ledger.day_report($1, $2::date)', [
      iso.branchId,
      day,
    ]);
    expect(report.settlements).toEqual([
      {
        source: 'MANUAL',
        method: 'CASH',
        currency: 'TRY',
        afterClose: true,
        count: 1,
        amountMinor: 5000,
      },
    ]);
    expect(await violations(w)).toEqual([]);
  });

  it('allows branch currency change on a closed visit with refund debt and keeps manual refund in TRY', async () => {
    const iso = await isolatedBranch('refund-debt');
    const g = await iso.guest();
    const round = await acceptedRound(w, g, [TEA, BURGER], iso.owner);
    const p = await start(w, g, 'TABLE');
    await capture(w, p.id, 25000);
    const ticket = (
      await sql(
        w,
        "SELECT t.id, t.version FROM tickets t JOIN stations s ON s.id = t.station_id WHERE t.round_id = $1 AND s.name <> 'Bar'",
        [round],
      )
    )[0]!;
    await op(w.staff, iso.owner, "void_ticket_item($1, 1, $2, 'soğuk')", [
      ticket.id,
      ticket.version,
    ]);
    await serveAll(g, iso.owner);
    await closeVisit(g, iso.owner);
    expect(await money(w, round)).toMatchObject({ due: -20000, payable: 0 });

    // Closed visit with refund debt no longer blocks currency change.
    await switchCurrencyAsStaff(iso, 'EUR');
    const manual = await op(
      w.staff,
      iso.owner,
      "ledger.record_manual_refund($1, $2, 'CASH', 20000, 'late-refund')",
      [round, await roundVersion(w, round)],
    );
    expect(manual.currency).toBe('TRY');
    expect(await violations(w)).toEqual([]);
  });

  it('refuses branch currency change while a payment, refund or hold is in flight, but allows finished unallocated remainders', async () => {
    // 1. In-flight payment (past grace bound so visit could close, still PENDING).
    const isoPay = await isolatedBranch('open-pay');
    const g1 = await isoPay.guest();
    await acceptedRound(w, g1, [TEA], isoPay.owner);
    const p1 = await start(w, g1, 'TABLE');
    await open(w, p1.id);
    await w.su.query('BEGIN');
    try {
      await w.su.query("SET LOCAL session_replication_role = 'replica'");
      await w.su.query(
        "UPDATE ledger.payments SET created_at = now() - interval '25 minutes', expires_at = now() - interval '10 minutes' WHERE id = $1",
        [p1.id],
      );
      await w.su.query('COMMIT');
    } catch (error) {
      await w.su.query('ROLLBACK');
      throw error;
    }
    await serveAll(g1, isoPay.owner);
    await closeVisit(g1, isoPay.owner);
    // Refused via qr_staff and via superuser (even without qr.tenant).
    expect(await failure(switchCurrencyAsStaff(isoPay, 'EUR'))).toEqual({
      code: '23514',
      constraint: 'branches_currency_unsettled',
    });
    expect(
      await failure(
        sql(w, "UPDATE branches SET currency = 'EUR' WHERE id = $1", [isoPay.branchId]),
      ),
    ).toEqual({
      code: '23514',
      constraint: 'branches_currency_unsettled',
    });

    // 2. In-flight refund (REQUESTED and UNKNOWN).
    const isoRef = await isolatedBranch('open-ref');
    const g2 = await isoRef.guest();
    const r2 = await acceptedRound(w, g2, [TEA, BURGER], isoRef.owner);
    const p2 = await start(w, g2, 'TABLE');
    await capture(w, p2.id, 25000);
    const ticket = (
      await sql(
        w,
        "SELECT t.id, t.version FROM tickets t JOIN stations s ON s.id = t.station_id WHERE t.round_id = $1 AND s.name <> 'Bar'",
        [r2],
      )
    )[0]!;
    await op(w.staff, isoRef.owner, "void_ticket_item($1, 1, $2, 'soğuk')", [
      ticket.id,
      ticket.version,
    ]);
    const pay2 = await paymentRow(w, p2.id);
    const ref2 = await op(w.staff, isoRef.owner, "ledger.request_refund($1, $2, 20000, 'iade')", [
      pay2.id,
      pay2.version,
    ]);
    await closeVisit(g2, isoRef.owner, true);
    expect(await failure(switchCurrencyAsStaff(isoRef, 'EUR'))).toEqual({
      code: '23514',
      constraint: 'branches_currency_unsettled',
    });
    // Also fails when refund becomes UNKNOWN.
    await w.payments.query('SELECT * FROM ledger.claim_refunds(100, 5)');
    await service(w, "ledger.complete_refund($1, 'UNKNOWN', NULL, $2)", [
      ref2.id,
      await claimOf(w, 'refunds', ref2.id),
    ]);
    expect(await failure(switchCurrencyAsStaff(isoRef, 'EUR'))).toEqual({
      code: '23514',
      constraint: 'branches_currency_unsettled',
    });

    // 3. Unrefunded unallocated capture remainder (auto-refund failed its last attempt):
    // no payment, refund, or hold is in flight, so decision 66 allows currency change.
    const isoUnalloc = await isolatedBranch('unalloc');
    const g3 = await isoUnalloc.guest();
    await acceptedRound(w, g3, [TEA], isoUnalloc.owner);
    const p3 = await start(w, g3, 'TABLE');
    await capture(w, p3.id, 8000); // 5000 settled, 3000 unallocated -> auto-refund REQUESTED
    await serveAll(g3, isoUnalloc.owner);
    await closeVisit(g3, isoUnalloc.owner);
    // While auto-refund is still REQUESTED, currency change is refused.
    expect(await failure(switchCurrencyAsStaff(isoUnalloc, 'EUR'))).toEqual({
      code: '23514',
      constraint: 'branches_currency_unsettled',
    });
    // Exhaust all 5 auto-refund attempts so no refund is in flight.
    for (let attempt = 1; attempt <= 5; attempt++) {
      const openRef = (
        await sql(
          w,
          "SELECT id FROM ledger.refunds WHERE payment_id = $1 AND state = 'REQUESTED'",
          [p3.id],
        )
      )[0]!;
      await w.su.query(
        "UPDATE ledger.refunds SET not_before = now() - interval '1 second' WHERE id = $1",
        [openRef.id],
      );
      await w.payments.query('SELECT * FROM ledger.claim_refunds(100, 5)');
      await service(w, "ledger.complete_refund($1, 'FAILED', NULL, $2)", [
        openRef.id,
        await claimOf(w, 'refunds', openRef.id),
      ]);
    }
    await switchCurrencyAsStaff(isoUnalloc, 'EUR');
    const [unallocBranch] = await sql(w, 'SELECT currency FROM branches WHERE id = $1', [
      isoUnalloc.branchId,
    ]);
    expect(unallocBranch!.currency).toBe('EUR');
  });

  it('allows currency change with only closed settled history and keeps historical currency on manual/auto refunds and visit detail', async () => {
    const iso = await isolatedBranch('history');
    const g = await iso.guest(0);
    const round = await acceptedRound(w, g, [TEA, BURGER], iso.owner);
    // Also create an EXPIRED TRY payment on a second visit to test late capture after switch.
    const gLate = await iso.guest(1);
    const lateRound = await acceptedRound(w, gLate, [TEA], iso.owner);
    const pLate = await start(w, gLate, 'TABLE');
    await service(w, "ledger.record_outcome($1, 'EXPIRED')", [pLate.id]);
    await op(w.staff, iso.owner, "record_manual_settlement($1, $2, 'CASH', 5000, NULL, false)", [
      lateRound,
      await roundVersion(w, lateRound),
    ]);
    await serveAll(gLate, iso.owner);
    await closeVisit(gLate, iso.owner);

    const p = await start(w, g, 'TABLE');
    await capture(w, p.id, 25000);
    await serveAll(g, iso.owner);
    await closeVisit(g, iso.owner);

    // Closed & settled history: switch TRY -> EUR is allowed.
    await switchCurrencyAsStaff(iso, 'EUR');
    const branchRow = (
      await sql(w, 'SELECT currency FROM branches WHERE id = $1', [iso.branchId])
    )[0]!;
    expect(branchRow.currency).toBe('EUR');

    // Visit detail keeps historical TRY currency even though branch is now EUR.
    const detail = await op(w.staff, iso.owner, 'visit_detail($1)', [g.visit]);
    expect(detail.currency).toBe('TRY');

    // Late capture on the historical EXPIRED TRY payment opens an auto-refund in TRY, not EUR.
    await capture(w, pLate.id, 5000, { currency: 'TRY' });
    const [lateAutoRef] = await sql(
      w,
      'SELECT currency, amount_minor FROM ledger.refunds WHERE payment_id = $1',
      [pLate.id],
    );
    expect(lateAutoRef).toEqual({ currency: 'TRY', amount_minor: '5000' });

    // Even if a historical TRY round under an EUR branch owes a manual refund,
    // ledger.record_manual_refund writes TRY (rounds.currency), never EUR (branches.currency).
    await withTenant(w.su, iso.tenantId, () =>
      w.su.query(
        `INSERT INTO public.line_voids
           (tenant_id, round_id, line_position, amount_minor, reason)
         VALUES ($1, $2, 1, 20000, 'historical-audit')`,
        [iso.tenantId, round],
      ),
    );
    expect(await money(w, round)).toMatchObject({ due: -20000 });
    const manual = await op(
      w.staff,
      iso.owner,
      "ledger.record_manual_refund($1, $2, 'CASH', 20000, 'audit')",
      [round, await roundVersion(w, round)],
    );
    expect(manual.currency).toBe('TRY');
    expect(manual.amountMinor).toBe(20000);
    const outboxRow = (
      await sql(w, 'SELECT payload FROM public.outbox WHERE dedupe_key = $1', [
        `REFUND_SUCCEEDED:${manual.id}`,
      ])
    )[0]!;
    expect(outboxRow.payload.currency).toBe('TRY');
    expect(await violations(w)).toEqual([]);
  });
});

describe('F-2: reconcile_window uses captured amount/currency and accepts DUPLICATE_PROVIDER_REF', () => {
  it('returns captured_minor and captured_currency for captured payments', async () => {
    const iso = await isolatedBranch('reconcile');
    const g = await iso.guest();
    await acceptedRound(w, g, [TEA], iso.owner);
    const p = await start(w, g, 'TABLE');
    await open(w, p.id, 'sim-cap-diff');
    // Requested 5000 TRY, provider captured 4500 EUR.
    await capture(w, p.id, 4500, { currency: 'EUR' });

    const [acct] = await sql<{ id: string }>(
      w,
      'SELECT id FROM ledger.payment_accounts WHERE tenant_id = $1 AND disabled_at IS NULL',
      [iso.tenantId],
    );
    const now = new Date();
    const from = new Date(now.getTime() - 3_600_000);
    const to = new Date(now.getTime() + 3_600_000);
    const rows = (
      await w.payments.query<{
        kind: string;
        id: string;
        amount_minor: string;
        currency: string;
      }>('SELECT kind, id, amount_minor, currency FROM ledger.reconcile_window($1, $2, $3)', [
        acct!.id,
        from,
        to,
      ])
    ).rows;
    const payRow = rows.find((r) => r.kind === 'PAYMENT' && r.id === p.id);
    expect(payRow).toMatchObject({ amount_minor: '4500', currency: 'EUR' });

    // DUPLICATE_PROVIDER_REF is accepted by record_finding and deduplicated.
    const first = await service<boolean>(
      w,
      "ledger.record_finding($1, 'DUPLICATE_PROVIDER_REF', $2, $3, NULL, 'ref1', NULL, $4::jsonb)",
      [acct!.id, `DUPLICATE_PROVIDER_REF:payment:${p.id}`, p.id, JSON.stringify({ count: 2 })],
    );
    const second = await service<boolean>(
      w,
      "ledger.record_finding($1, 'DUPLICATE_PROVIDER_REF', $2, $3, NULL, 'ref1', NULL, $4::jsonb)",
      [acct!.id, `DUPLICATE_PROVIDER_REF:payment:${p.id}`, p.id, JSON.stringify({ count: 2 })],
    );
    expect(first).toBe(true);
    expect(second).toBe(false);
  });

  it('Y-1: claim_reconciliation records an idempotent account-level RECONCILIATION_GAP finding when jumping past unreconciled days', async () => {
    const iso = await isolatedBranch('reconcile-gap');
    const [acct] = await sql<{ id: string }>(
      w,
      'SELECT id FROM ledger.payment_accounts WHERE tenant_id = $1 AND disabled_at IS NULL',
      [iso.tenantId],
    );
    const accountId = acct!.id;
    const [dates] = await sql<{
      today: string;
      gapFrom: string;
      gapTo: string;
      floorDay: string;
    }>(
      w,
      `SELECT ((now() AT TIME ZONE 'UTC')::date)::text AS today,
              (((now() AT TIME ZONE 'UTC')::date) - 11)::text AS "gapFrom",
              (((now() AT TIME ZONE 'UTC')::date) - 8)::text AS "gapTo",
              (((now() AT TIME ZONE 'UTC')::date) - 7)::text AS "floorDay"`,
    );
    const { today, gapFrom, gapTo, floorDay } = dates!;
    expect(today).toBeTruthy();

    // Seed reconciliation_state 12 days behind UTC today so today - 7 skips 4 days (today-11..today-8).
    await w.su.query(
      `INSERT INTO ledger.reconciliation_state (tenant_id, account_id, reconciled_through)
       VALUES ($1, $2, ((now() AT TIME ZONE 'UTC')::date) - 12)
       ON CONFLICT (tenant_id, account_id) DO UPDATE
       SET reconciled_through = EXCLUDED.reconciled_through, claimed_until = NULL, claim_token = NULL`,
      [iso.tenantId, accountId],
    );

    const claimed1 = (
      await w.payments.query<{ account_id: string; day: string }>(
        'SELECT account_id, day::text AS day FROM ledger.claim_reconciliation(100, 300)',
      )
    ).rows.find((r) => r.account_id === accountId);
    expect(claimed1).toEqual({ account_id: accountId, day: floorDay });

    const gapFindings1 = await sql<{
      kind: string;
      branch_id: string | null;
      payment_id: string | null;
      refund_id: string | null;
      business_day: string;
      details: Record<string, unknown>;
    }>(
      w,
      `SELECT kind, branch_id, payment_id, refund_id, business_day::text AS business_day, details
       FROM ledger.reconciliation_findings
       WHERE account_id = $1 AND kind = 'RECONCILIATION_GAP'`,
      [accountId],
    );
    expect(gapFindings1).toEqual([
      {
        kind: 'RECONCILIATION_GAP',
        branch_id: null,
        payment_id: null,
        refund_id: null,
        business_day: gapFrom,
        details: {
          at: `${gapFrom}..${gapTo}`,
          count: 4,
          reason: 'CATCH_UP_WINDOW',
        },
      },
    ]);

    // Re-claiming the same gap after lease expiry is idempotent (no duplicate finding).
    await w.su.query(
      "UPDATE ledger.reconciliation_state SET claimed_until = now() - interval '1 second' WHERE account_id = $1",
      [accountId],
    );
    const claimed2 = (
      await w.payments.query<{ account_id: string; day: string }>(
        'SELECT account_id, day::text AS day FROM ledger.claim_reconciliation(100, 300)',
      )
    ).rows.find((r) => r.account_id === accountId);
    expect(claimed2).toEqual({ account_id: accountId, day: floorDay });

    const gapFindings2 = await sql(
      w,
      "SELECT id FROM ledger.reconciliation_findings WHERE account_id = $1 AND kind = 'RECONCILIATION_GAP'",
      [accountId],
    );
    expect(gapFindings2).toHaveLength(1);
  });
});

describe('F-3: day_report groups every money figure by currency without mixing', () => {
  it('keeps 50 EUR capture and its pending refund separated from TRY on a TRY branch', async () => {
    const iso = await isolatedBranch('day-eur');
    const g1 = await iso.guest(0);
    await acceptedRound(w, g1, [TEA, BURGER], iso.owner); // 25000 TRY
    const pTry = await start(w, g1, 'TABLE', { amount: 10000 });
    await capture(w, pTry.id, 10000, { currency: 'TRY' }); // 100 TRY captured, 150 TRY payable left

    const g2 = await iso.guest(1);
    await acceptedRound(w, g2, [TEA], iso.owner); // 5000 TRY
    const pEur = await start(w, g2, 'TABLE');
    await capture(w, pEur.id, 5000, { currency: 'EUR' }); // 50 EUR captured -> unallocated + EUR REQUESTED refund

    const day = (
      await sql(w, 'SELECT business_day::text AS d FROM ledger.payments WHERE id = $1', [pTry.id])
    )[0]!.d as string;
    const report = await op(w.staff, iso.owner, 'ledger.day_report($1, $2::date)', [
      iso.branchId,
      day,
    ]);

    expect(report.captures).toEqual([
      expect.objectContaining({
        currency: 'EUR',
        count: 1,
        amountMinor: 5000,
        requestedCount: 0,
        requestedMinor: 0,
        unallocatedMinor: 5000,
        otherCurrencyCount: 1,
      }),
      expect.objectContaining({
        currency: 'TRY',
        count: 1,
        amountMinor: 10000,
        requestedCount: 1,
        requestedMinor: 10000,
        unallocatedMinor: 0,
        otherCurrencyCount: 0,
      }),
    ]);
    expect(report.settlements).toEqual([
      {
        source: 'PROVIDER',
        method: 'ONLINE',
        currency: 'TRY',
        afterClose: false,
        count: 1,
        amountMinor: 10000,
      },
    ]);
    expect(report.payable).toEqual([{ currency: 'TRY', amountMinor: 20000 }]);
    expect(report.pendingRefunds).toEqual([
      { currency: 'EUR', state: 'REQUESTED', count: 1, amountMinor: 5000 },
    ]);

    // Move the EUR auto-refund to FAILED (not attempt 5 -> failedRefunds) and also create a TRY
    // UNKNOWN refund to verify state + currency separation.
    const eurRef = (
      await sql(w, 'SELECT id FROM ledger.refunds WHERE payment_id = $1', [pEur.id])
    )[0]!;
    await w.payments.query('SELECT * FROM ledger.claim_refunds(100, 5)');
    await service(w, "ledger.complete_refund($1, 'FAILED', NULL, $2)", [
      eurRef.id,
      await claimOf(w, 'refunds', eurRef.id),
    ]);

    const r1 = (await sql(w, 'SELECT id FROM rounds WHERE visit_id = $1', [g1.visit]))[0]!;
    const ticket = (
      await sql(
        w,
        "SELECT t.id, t.version FROM tickets t JOIN stations s ON s.id = t.station_id WHERE t.round_id = $1 AND s.name <> 'Bar'",
        [r1.id],
      )
    )[0]!;
    await op(w.staff, iso.owner, "void_ticket_item($1, 1, $2, 'iade')", [
      ticket.id,
      ticket.version,
    ]);
    const payTryRow = await paymentRow(w, pTry.id);
    const tryRef = await op(w.staff, iso.owner, "ledger.request_refund($1, $2, 5000, 'iade')", [
      payTryRow.id,
      payTryRow.version,
    ]);
    await w.payments.query('SELECT * FROM ledger.claim_refunds(100, 5)');
    await service(w, "ledger.complete_refund($1, 'UNKNOWN', NULL, $2)", [
      tryRef.id,
      await claimOf(w, 'refunds', tryRef.id),
    ]);

    const after = await op(w.staff, iso.owner, 'ledger.day_report($1, $2::date)', [
      iso.branchId,
      day,
    ]);
    expect(after.failedRefunds).toEqual([
      { source: 'PROVIDER', method: 'ONLINE', currency: 'EUR', count: 1, amountMinor: 5000 },
    ]);
    expect(after.pendingRefunds).toEqual([
      { currency: 'EUR', state: 'REQUESTED', count: 1, amountMinor: 5000 },
      { currency: 'TRY', state: 'UNKNOWN', count: 1, amountMinor: 5000 },
    ]);
    expect(await violations(w)).toEqual([]);
  });

  it('preserves historical TRY figures in day_report after branch currency switches to EUR', async () => {
    const iso = await isolatedBranch('day-hist');
    const g = await iso.guest(0);
    await acceptedRound(w, g, [TEA], iso.owner);
    const p = await start(w, g, 'TABLE');
    const day = (
      await sql(w, 'SELECT business_day::text AS d FROM ledger.payments WHERE id = $1', [p.id])
    )[0]!.d as string;
    await capture(w, p.id, 5000, { currency: 'TRY' });
    await serveAll(g, iso.owner);
    await closeVisit(g, iso.owner);

    await switchCurrencyAsStaff(iso, 'EUR');
    const report = await op(w.staff, iso.owner, 'ledger.day_report($1, $2::date)', [
      iso.branchId,
      day,
    ]);
    expect(report.settlements).toEqual([
      {
        source: 'PROVIDER',
        method: 'ONLINE',
        currency: 'TRY',
        afterClose: false,
        count: 1,
        amountMinor: 5000,
      },
    ]);
    expect(report.captures).toEqual([
      expect.objectContaining({ currency: 'TRY', count: 1, amountMinor: 5000 }),
    ]);
  });
});
