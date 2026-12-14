import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asGuest, op, type Guest, type Json } from './operations-support.js';
import {
  BURGER,
  TEA,
  acceptedRound,
  capture,
  close,
  freshGuest,
  money,
  paymentRow,
  service,
  sql,
  start,
  tableMate,
  violations,
  world,
  type World,
} from './payments-support.js';
import { failure } from './staff-support.js';

/**
 * What the screens of G3 show comes from the database, by the code the writes use (docs/tahsilat.md
 * "G1 sözleşmesi", G3 additions): the guest's choices and their available amounts, the `exact`
 * start that never pays another amount than the one shown, a payment's refund bound and its
 * findings, the filters of the staff lists and the business day of a branch.
 */

let w: World;
beforeAll(async () => {
  w = await world();
}, 60_000);
afterAll(async () => {
  try {
    if (w) expect(await violations(w)).toEqual([]);
  } finally {
    await close(w);
  }
});

const staffCall = (call: string, params: unknown[] = [], who = w.as.owner) =>
  op(w.staff, who, call, params);
const bill = (g: Guest) => asGuest<Json>(w.runtime, g, 'ledger.guest_bill($1)', [g.hash]);
const exactStart = (g: Guest, scope: string, amount: number, key = randomUUID()) =>
  asGuest<Json>(w.runtime, g, 'ledger.guest_start_payment($1, $2, $3, NULL, $4, exact => true)', [
    g.hash,
    key,
    scope,
    amount,
  ]);

describe('the guest bill', () => {
  it('offers per choice what guest_start_payment accepts now, holds of others deducted', async () => {
    const a = await freshGuest(w);
    const b = await tableMate(w, a);
    const aRound = await acceptedRound(w, a, [TEA, BURGER]);
    const bRound = await acceptedRound(w, b, [TEA]);
    const aPayable = (await money(w, aRound)).payable;
    const bPayable = (await money(w, bRound)).payable;
    const before = await bill(a);
    expect(before).toMatchObject({
      ownPayableMinor: aPayable,
      ownAvailableMinor: aPayable,
      tablePayableMinor: aPayable + bPayable,
      tableAvailableMinor: aPayable + bPayable,
      customMaxMinor: aPayable + bPayable,
      customMinMinor: before.minAmountMinor,
    });
    expect(before.own).toEqual([expect.objectContaining({ roundId: aRound, refundedMinor: 0 })]);
    // b pays its own rounds: held, so the table's available amount drops for a; a's own does not.
    const bPay = await exactStart(b, 'OWN', bPayable);
    const during = await bill(a);
    expect(during).toMatchObject({
      ownAvailableMinor: aPayable,
      tablePayableMinor: aPayable + bPayable,
      tableAvailableMinor: aPayable,
      customMaxMinor: aPayable,
      heldMinor: bPayable,
    });
    expect(await bill(b)).toMatchObject({ ownAvailableMinor: 0 });
    // What the bill offers is accepted exactly, and the other guest's round stays untouched.
    const aPay = await exactStart(a, 'TABLE', during.tableAvailableMinor);
    expect(aPay).toMatchObject({ state: 'CREATED', amountMinor: aPayable });
    const holds = await sql(w, 'SELECT round_id FROM ledger.payment_holds WHERE payment_id = $1', [
      aPay.id,
    ]);
    expect(holds.map((h) => h.round_id)).toEqual([aRound]);
    expect((await money(w, bRound)).held).toBe(bPayable);
    expect(await paymentRow(w, bPay.id)).toMatchObject({ amount_minor: String(bPayable) });
  });

  it('caps the custom minimum at what is left, and lists the refunds of own payments', async () => {
    const g = await freshGuest(w);
    const round = await acceptedRound(w, g, [TEA]);
    const payable = (await money(w, round)).payable;
    const p = await start(w, g, 'TABLE', { amount: payable - 50 });
    const left = await bill(g);
    expect(left).toMatchObject({ tableAvailableMinor: 50, customMaxMinor: 50, customMinMinor: 50 });
    expect(left.payments).toEqual([expect.objectContaining({ id: p.id, refundedMinor: 0 })]);
  });
});

describe('an exact start', () => {
  it('is refused when the scope no longer has exactly the amount shown', async () => {
    const g = await freshGuest(w);
    const first = await acceptedRound(w, g, [TEA]);
    const shown = (await bill(g)).ownAvailableMinor as number;
    // A round accepted after the sheet opened: the shown amount is no longer everything.
    const second = await acceptedRound(w, g, [BURGER]);
    expect(shown).toBe((await money(w, first)).payable);
    expect(await failure(exactStart(g, 'OWN', shown))).toEqual({
      code: '23514',
      constraint: 'payments_amount_changed',
    });
    expect(await failure(exactStart(g, 'OWN', shown + 1_000_000))).toEqual({
      code: '23514',
      constraint: 'payments_amount_changed',
    });
    // Without its amount an exact start is malformed.
    expect(
      await failure(
        asGuest(w.runtime, g, 'ledger.guest_start_payment($1, $2, $3, exact => true)', [
          g.hash,
          randomUUID(),
          'OWN',
        ]),
      ),
    ).toEqual({ code: '22023', constraint: 'payments_scope' });
    const now = (await bill(g)).ownAvailableMinor as number;
    expect(now).toBe(shown + (await money(w, second)).payable);
    const key = randomUUID();
    const paid = await exactStart(g, 'OWN', now, key);
    expect(paid).toMatchObject({ amountMinor: now });
    // The same key and request is the same payment; the same key without `exact` is another one.
    expect((await exactStart(g, 'OWN', now, key)).id).toBe(paid.id);
    expect(await failure(start(w, g, 'OWN', { amount: now, key }))).toEqual({
      code: '23514',
      constraint: 'payments_request_key_reused',
    });
  });
});

describe('a payment’s detail', () => {
  async function paidAndVoided() {
    const g = await freshGuest(w);
    const round = await acceptedRound(w, g, [TEA, BURGER]);
    const p = await start(w, g, 'TABLE');
    await capture(w, p.id, 25000);
    const ticket = (
      await sql(
        w,
        "SELECT t.id, t.version FROM tickets t JOIN stations s ON s.id = t.station_id WHERE t.round_id = $1 AND s.name <> 'Bar'",
        [round],
      )
    )[0]!;
    await staffCall("void_ticket_item($1, 1, $2, 'soğuk')", [ticket.id, ticket.version]);
    return { g, round, p: await paymentRow(w, p.id) };
  }

  it('shows the refund bound request_refund enforces, part by part, and why it is blocked', async () => {
    const { g, round, p } = await paidAndVoided();
    const detail = await staffCall('ledger.payment_detail($1)', [p.id]);
    expect(detail).toMatchObject({
      refundableMinor: 20000,
      refundParts: [{ roundId: round, amountMinor: 20000 }],
      refundBlocked: null,
      inProgress: false,
      findings: [],
    });
    expect(detail.pointLabel).toEqual(
      (await sql(w, 'SELECT label FROM service_points WHERE id = $1', [g.point]))[0]!.label,
    );
    // The visit's refund debt, as the manual refund shows it.
    const visit = await staffCall('visit_detail($1)', [g.visit]);
    expect(visit.refundDebtMinor).toBe(20000);
    expect(visit.rounds.find((r: Json) => r.id === round)).toMatchObject({
      refundDebtMinor: 20000,
    });
    const ask = (amount: number) =>
      staffCall("ledger.request_refund($1, $2, $3, 'x')", [p.id, p.version, amount]);
    expect(await failure(ask(detail.refundableMinor + 1))).toEqual({
      code: '23514',
      constraint: 'refunds_amount',
    });
    await ask(5000);
    expect(await staffCall('ledger.payment_detail($1)', [p.id])).toMatchObject({
      refundableMinor: 15000,
      refundBlocked: 'REFUND_IN_PROGRESS',
    });
  });

  it('is not refundable before capture, and carries its findings beyond the first page', async () => {
    const g = await freshGuest(w);
    await acceptedRound(w, g, [TEA]);
    const p = await start(w, g, 'TABLE');
    expect(await staffCall('ledger.payment_detail($1)', [p.id])).toMatchObject({
      inProgress: true,
      refundableMinor: 0,
      refundParts: [],
      refundBlocked: 'NOT_CAPTURED',
    });
    const record = (payment: string | null, dedupe: string) =>
      service(w, "ledger.record_finding($1, 'STATE_MISMATCH', $2, $3, NULL, NULL, current_date)", [
        w.accounts.a,
        dedupe,
        payment,
      ]);
    expect(await record(p.id, 'g3:' + randomUUID())).toBe(true);
    for (let i = 0; i < 3; i++) await record(null, 'g3-noise:' + randomUUID());
    const detail = await staffCall('ledger.payment_detail($1)', [p.id]);
    expect(detail.findings).toEqual([
      expect.objectContaining({ kind: 'STATE_MISMATCH', paymentId: p.id, branchId: g.branch }),
    ]);
    // The list's filters: by payment, by branch (the payment's), by day; the cursor still works.
    const first = await staffCall('ledger.list_findings(NULL, NULL, 1)');
    expect(first.items[0].paymentId).toBeNull();
    const byPayment = await staffCall('ledger.list_findings(NULL, NULL, 1, $1)', [p.id]);
    expect(byPayment.items.map((f: Json) => f.paymentId)).toEqual([p.id]);
    const byBranch = await staffCall('ledger.list_findings(NULL, NULL, 100, NULL, $1)', [g.branch]);
    expect(byBranch.items.every((f: Json) => f.branchId === g.branch)).toBe(true);
    expect(byBranch.items.some((f: Json) => f.paymentId === p.id)).toBe(true);
    const otherDay = await staffCall(
      'ledger.list_findings(NULL, NULL, 100, NULL, $1, current_date - 3)',
      [g.branch],
    );
    expect(otherDay.items).toEqual([]);
  });

  it('dates a finding by its refund or payment, and lists the account’s own apart (Y-1)', async () => {
    const { g, p } = await paidAndVoided();
    const refund = await staffCall("ledger.request_refund($1, $2, 5000, 'x')", [p.id, p.version]);
    const dayOf = async (table: 'payments' | 'refunds', id: string) =>
      (
        await sql(w, `SELECT business_day::text AS day FROM ledger.${table} WHERE id = $1`, [id])
      )[0]!.day as string;
    const paymentDay = await dayOf('payments', p.id as string);
    const refundDay = await dayOf('refunds', refund.id as string);
    const record = (
      kind: string,
      payment: string | null,
      refundId: string | null,
      day: string | null,
    ) =>
      service(w, 'ledger.record_finding($1, $2, $3, $4, $5, NULL, $6::date)', [
        w.accounts.a,
        kind,
        `y1:${randomUUID()}`,
        payment,
        refundId,
        day,
      ]);
    // As the payments service writes them: no day. Payment-bound: the payment's day; a day the
    // writer gives is not taken for it. Refund-bound: the refund's day.
    expect(await record('STATE_MISMATCH', p.id, null, null)).toBe(true);
    expect(await record('AMOUNT_MISMATCH', p.id, null, '2001-01-01')).toBe(true);
    expect(await record('REFUND_UNRESOLVED', p.id, refund.id, null)).toBe(true);
    // About the account alone: no branch and the writer's day (none from the service).
    expect(await record('MISSING_LOCAL', null, null, null)).toBe(true);
    const rows = await sql(
      w,
      `SELECT kind, branch_id, business_day::text AS day FROM ledger.reconciliation_findings
       WHERE dedupe_key LIKE 'y1:%' AND account_id = $1 ORDER BY created_at, id`,
      [w.accounts.a],
    );
    expect(rows).toEqual([
      { kind: 'STATE_MISMATCH', branch_id: g.branch, day: paymentDay },
      { kind: 'AMOUNT_MISMATCH', branch_id: g.branch, day: paymentDay },
      { kind: 'REFUND_UNRESOLVED', branch_id: g.branch, day: refundDay },
      { kind: 'MISSING_LOCAL', branch_id: null, day: null },
    ]);
    // The day-end screen's branch list of that day has the three, with the refund's state.
    const ofDay = await staffCall('ledger.list_findings(NULL, NULL, 100, NULL, $1, $2::date)', [
      g.branch,
      paymentDay,
    ]);
    // (Only this payment's: the branch is shared with the other tests of this file.)
    const mine = ofDay.items.filter((f: Json) => f.paymentId === p.id);
    expect(mine.map((f: Json) => f.kind).sort()).toEqual([
      'AMOUNT_MISMATCH',
      'REFUND_UNRESOLVED',
      'STATE_MISMATCH',
    ]);
    expect(mine.find((f: Json) => f.kind === 'REFUND_UNRESOLVED')).toMatchObject({
      refundId: refund.id,
      refundState: 'REQUESTED',
    });
    // The account section: only findings without a branch, any day; never with other filters.
    const accountLevel = await staffCall(
      'ledger.list_findings(NULL, NULL, 100, account_level => true)',
    );
    expect(accountLevel.items.length).toBeGreaterThan(0);
    expect(accountLevel.items.every((f: Json) => f.branchId === null)).toBe(true);
    expect(accountLevel.items.some((f: Json) => f.kind === 'MISSING_LOCAL')).toBe(true);
    const refused: [string, unknown[]][] = [
      ['ledger.list_findings(NULL, NULL, 10, NULL, $1, account_level => true)', [g.branch]],
      ['ledger.list_findings(NULL, NULL, 10, $1, account_level => true)', [p.id]],
      [
        'ledger.list_findings(NULL, NULL, 10, day => $1::date, account_level => true)',
        [paymentDay],
      ],
      ['ledger.list_findings(account_level => NULL)', []],
    ];
    for (const [call, params] of refused)
      expect(await failure(staffCall(call, params))).toEqual({
        code: '22023',
        constraint: 'payments_page',
      });
    // Another tenant sees none of them.
    const other = await staffCall(
      'ledger.list_findings(NULL, NULL, 100, account_level => true)',
      [],
      w.as.otherOwner,
    );
    expect(other.items.some((f: Json) => f.accountId === w.accounts.a)).toBe(false);
  });

  it('puts a finding without a day on its branch’s business day of created_at (05:00 rule)', async () => {
    const g = await freshGuest(w);
    const [{ zone }] = (await sql(w, 'SELECT time_zone AS zone FROM branches WHERE id = $1', [
      g.branch,
    ])) as [{ zone: string }];
    const day = '2020-03-10';
    // 04:30 local belongs to the day before, 05:30 to the day itself (branch time zone).
    const insert = async (local: string) => {
      await w.su.query('BEGIN');
      try {
        await w.su.query('SET LOCAL session_replication_role = replica');
        const { rows } = await w.su.query<{ id: string }>(
          `INSERT INTO ledger.reconciliation_findings
             (tenant_id, account_id, kind, branch_id, dedupe_key, created_at)
           VALUES ($1, $2, 'STATE_MISMATCH', $3, $4, ($5::timestamp) AT TIME ZONE $6)
           RETURNING id`,
          [g.tenant, w.accounts.a, g.branch, `y1-zone:${randomUUID()}`, local, zone],
        );
        await w.su.query('COMMIT');
        return rows[0]!.id;
      } catch (error) {
        await w.su.query('ROLLBACK');
        throw error;
      }
    };
    const early = await insert(`${day} 04:30`);
    const late = await insert(`${day} 05:30`);
    const list = (d: string) =>
      staffCall('ledger.list_findings(NULL, NULL, 100, NULL, $1, $2::date)', [g.branch, d]).then(
        (r: Json) => r.items.map((f: Json) => f.id),
      );
    expect(await list('2020-03-09')).toEqual([early]);
    expect(await list(day)).toEqual([late]);
    // Without a branch there is no time zone: a day filter matches findings with a day only.
    const tenantOfDay = await staffCall(
      'ledger.list_findings(NULL, NULL, 100, NULL, NULL, $1::date)',
      [day],
    );
    expect(tenantOfDay.items.map((f: Json) => f.id)).not.toContain(late);
  });
});

describe('the staff lists', () => {
  it('filter payments by visit, carry the feed position and the business day', async () => {
    const g = await freshGuest(w);
    await acceptedRound(w, g, [TEA, BURGER]);
    const mine = [await start(w, g, 'TABLE', { amount: 5000 })];
    mine.push(await start(w, g, 'TABLE', { amount: 5000 }));
    const elsewhere = await freshGuest(w);
    await acceptedRound(w, elsewhere, [TEA]);
    await start(w, elsewhere, 'TABLE');
    const today = (
      await sql(w, 'SELECT business_day(now(), time_zone)::text AS d FROM branches WHERE id = $1', [
        g.branch,
      ])
    )[0]!.d as string;
    const head = (
      await sql(
        w,
        'SELECT coalesce((SELECT seq FROM branch_feed_heads WHERE branch_id = $1), 0) AS s',
        [g.branch],
      )
    )[0]!.s;
    const page = await staffCall('ledger.list_payments($1, NULL, NULL, NULL, 1, NULL, $2)', [
      g.branch,
      g.visit,
    ]);
    expect(page).toMatchObject({
      seq: Number(head),
      currentBusinessDay: today,
      day: null,
      items: [{ id: mine[1]!.id, visitId: g.visit, inProgress: true }],
    });
    const rest = await staffCall('ledger.list_payments($1, NULL, $2, $3, 1, NULL, $4)', [
      g.branch,
      page.next.createdAt,
      page.next.id,
      g.visit,
    ]);
    expect(rest.items.map((p: Json) => p.id)).toEqual([mine[0]!.id]);
    expect(rest.next).toBeNull();
    // Without a visit and a day: today.
    expect(await staffCall('ledger.list_payments($1)', [g.branch])).toMatchObject({
      day: today,
      currentBusinessDay: today,
    });
    expect(
      (await staffCall('ledger.list_payments($1, current_date - 400)', [g.branch])).items,
    ).toEqual([]);
    // The day-end report of today when no day is named.
    expect(await staffCall('ledger.day_report($1)', [g.branch])).toMatchObject({
      businessDay: today,
      currentBusinessDay: today,
    });
    // Another tenant's branch: nothing.
    expect(await op(w.staff, w.as.otherOwner, 'ledger.list_payments($1)', [g.branch])).toBeNull();
  });
});
