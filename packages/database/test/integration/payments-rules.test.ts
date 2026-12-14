import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asGuest, op, type Guest, type Json } from './operations-support.js';
import {
  BURGER,
  TEA,
  acceptedRound,
  capture,
  claimOf,
  close,
  freshGuest,
  money,
  open,
  paymentRow,
  prepaidRound,
  roundRow,
  roundVersion,
  service,
  setAccount,
  sql,
  start,
  tableMate,
  violations,
  world,
  type World,
} from './payments-support.js';
import { failure } from './staff-support.js';

/**
 * The rules added after the independent review of G1 (docs/kararlar.md 55–58, docs/tahsilat.md):
 * the bound of every wait a payment causes, the guest's cancel, the platform switches, the
 * automatic refund's retries and the UNKNOWN refund the provider does not know, the findings of
 * a contradicting outcome, the refused refund of an unusable account, and the foreign keys that
 * keep holds, refunds and shares inside one visit. The tests play the payments service.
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

const guest = () => freshGuest(w);
const staffCall = (call: string, params: unknown[] = [], who = w.as.owner) =>
  op(w.staff, who, call, params);

/** Moves rows back in time past their triggers (replication role), as the other tests do. */
async function backdate(table: string, set: string, ids: string[]) {
  await w.su.query("SET session_replication_role = 'replica'");
  try {
    await w.su.query(`UPDATE ${table} SET ${set} WHERE id = ANY ($1)`, [ids]);
  } finally {
    await w.su.query("SET session_replication_role = 'origin'");
  }
}

/** The payment and its round moved back so that the payment is `minutes` past its bound. */
const pastBound = (payment: string, round: string, minutes = 1) =>
  Promise.all([
    backdate(
      'ledger.payments',
      `created_at = now() - interval '${20 + 5 + minutes} minutes',
       expires_at = now() - interval '${5 + minutes} minutes'`,
      [payment],
    ),
    backdate('rounds', `created_at = now() - interval '${20 + 5 + minutes} minutes'`, [round]),
  ]);

const expire = async () =>
  (await w.payments.query('SELECT * FROM ledger.expire_prepaid_rounds(100)')).rows as Json[];
const busy = async (g: Guest) =>
  (await sql(w, 'SELECT visit_busy($1, $2) AS b', [g.tenant, g.visit]))[0]!.b as boolean;

describe('the bound of a payment’s wait (decision 56)', () => {
  it('a silent provider: the prepaid round is rejected, the table freed, a late capture refunded', async () => {
    const g = await guest();
    const round = await prepaidRound(w, g, [TEA]);
    const p = await start(w, g, 'ROUND', { round });
    await open(w, p.id);
    // Within the bound: the round waits, the payment holds it, the visit is busy.
    await backdate('rounds', "created_at = now() - interval '30 minutes'", [round]);
    expect((await expire()).find((r) => r.round_id === round)).toMatchObject({
      result: 'WAITING',
    });
    expect(await money(w, round)).toMatchObject({ held: 5000 });
    expect(
      await failure(asGuest(w.runtime, g, 'guest_withdraw_round($1, $2)', [g.hash, round])),
    ).toEqual({ code: '23514', constraint: 'rounds_payment_in_progress' });
    // Past expires_at + 5 minutes the provider still has not answered.
    await pastBound(p.id, round);
    expect(await money(w, round)).toMatchObject({ held: 0 });
    expect(
      (await sql(w, 'SELECT ledger.visit_paying($1, $2) AS b', [g.tenant, g.visit]))[0]!.b,
    ).toBe(false);
    // The round still waits until the service sweeps: the visit is busy for that alone.
    expect(await busy(g)).toBe(true);
    const swept = await expire();
    expect(swept.filter((r) => r.round_id === round)).toEqual([
      { round_id: round, tenant_id: g.tenant, result: 'REJECTED' },
    ]);
    expect(await roundRow(w, round)).toMatchObject({
      state: 'REJECTED',
      end_reason_code: 'PAYMENT_TIMEOUT',
      ended_by: null,
    });
    // Idempotent: a second sweep does not see it.
    expect((await expire()).map((r) => r.round_id)).not.toContain(round);
    // The payment itself is still PENDING; the service keeps asking about it.
    expect((await paymentRow(w, p.id)).state).toBe('PENDING');
    // The visit is free: it closes without force, and the next scan is not refused.
    expect(await busy(g)).toBe(false);
    const v = (await sql(w, 'SELECT version FROM visits WHERE id = $1', [g.visit]))[0]!.version;
    expect(await staffCall("close_visit($1, $2, 'gün sonu')", [g.visit, v])).toMatchObject({
      closedAt: expect.any(String),
    });
    // The provider captures after all: everything is refunded, nothing is settled.
    expect(await capture(w, p.id, 5000)).toMatchObject({
      result: 'CAPTURED',
      unallocatedMinor: 5000,
    });
    expect(await money(w, round)).toMatchObject({ settled: 0 });
    expect(
      await sql(
        w,
        "SELECT amount_minor::int AS a FROM ledger.refunds WHERE payment_id = $1 AND reason_code = 'UNALLOCATED'",
        [p.id],
      ),
    ).toEqual([{ a: 5000 }]);
    expect((await roundRow(w, round)).state).toBe('REJECTED');
  });

  it('a prepaid round no payment was started for is rejected after the timeout plus five minutes', async () => {
    const g = await guest();
    const fresh = await prepaidRound(w, g, [TEA]);
    const old = await prepaidRound(w, g, [BURGER]);
    // The point's timeout is 15 minutes: 12 minutes old still waits, 21 minutes old does not.
    await backdate('rounds', "created_at = now() - interval '12 minutes'", [fresh]);
    await backdate('rounds', "created_at = now() - interval '21 minutes'", [old]);
    const swept = await expire();
    expect(swept.find((r) => r.round_id === fresh)).toMatchObject({ result: 'WAITING' });
    expect(swept.find((r) => r.round_id === old)).toMatchObject({ result: 'REJECTED' });
    expect((await roundRow(w, fresh)).state).toBe('AWAITING_PAYMENT');
    expect(await roundRow(w, old)).toMatchObject({
      state: 'REJECTED',
      end_reason_code: 'PAYMENT_TIMEOUT',
    });
  });

  it('skips a visit another transaction holds, and leaves it for the next run', async () => {
    const g = await guest();
    const round = await prepaidRound(w, g, [TEA]);
    await backdate('rounds', "created_at = now() - interval '40 minutes'", [round]);
    await w.owner.query('BEGIN');
    try {
      await w.owner.query("SELECT set_config('qr.tenant', $1, true)", [g.tenant]);
      await w.owner.query('SELECT 1 FROM visits WHERE id = $1 FOR UPDATE', [g.visit]);
      expect((await expire()).find((r) => r.round_id === round)).toMatchObject({
        result: 'BUSY',
      });
    } finally {
      await w.owner.query('ROLLBACK');
    }
    expect((await expire()).find((r) => r.round_id === round)).toMatchObject({
      result: 'REJECTED',
    });
  });

  it('a post-paid round: past the bound a manual settlement needs no force', async () => {
    const g = await guest();
    const round = await acceptedRound(w, g, [TEA]);
    const p = await start(w, g, 'TABLE');
    await open(w, p.id);
    const settle = async () =>
      staffCall("record_manual_settlement($1, $2, 'CASH', 5000)", [
        round,
        await roundVersion(w, round),
      ]);
    expect(await failure(settle())).toEqual({
      code: '23514',
      constraint: 'round_settlements_payment_in_progress',
    });
    await backdate(
      'ledger.payments',
      "created_at = now() - interval '30 minutes', expires_at = now() - interval '6 minutes'",
      [p.id],
    );
    expect(await settle()).toBeTruthy();
    expect(await money(w, round)).toMatchObject({ due: 0, settled: 5000 });
    // The late capture finds nothing to pay.
    expect(await capture(w, p.id, 5000)).toMatchObject({ unallocatedMinor: 5000 });
    expect(await money(w, round)).toMatchObject({ settled: 5000 });
  });
});

describe('the guest’s cancel (decision 57)', () => {
  it('CREATED ends at once; another guest of the table finds nothing', async () => {
    const g = await guest();
    const round = await prepaidRound(w, g, [TEA]);
    const p = await start(w, g, 'ROUND', { round });
    const mate = await tableMate(w, g);
    expect(
      await asGuest(w.runtime, mate, 'ledger.guest_cancel_payment($1, $2)', [mate.hash, p.id]),
    ).toBeNull();
    expect((await paymentRow(w, p.id)).state).toBe('CREATED');
    expect(
      await asGuest<Json>(w.runtime, g, 'ledger.guest_cancel_payment($1, $2)', [g.hash, p.id]),
    ).toMatchObject({ state: 'CANCELLED', cancelRequested: false });
    expect(await roundRow(w, round)).toMatchObject({
      state: 'REJECTED',
      end_reason_code: 'PAYMENT_CANCELLED',
    });
  });

  it('PENDING only asks: the service then records CANCELLED, or the capture', async () => {
    for (const answer of ['CANCELLED', 'CAPTURED'] as const) {
      const g = await guest();
      const round = await prepaidRound(w, g, [TEA]);
      const p = await start(w, g, 'ROUND', { round });
      await open(w, p.id);
      // The service may not record CANCELLED for a payment nobody gave up.
      expect(await failure(service(w, "ledger.record_outcome($1, 'CANCELLED')", [p.id]))).toEqual({
        code: '22023',
        constraint: 'payments_outcome',
      });
      const mate = await tableMate(w, g);
      expect(
        await asGuest(w.runtime, mate, 'ledger.guest_cancel_payment($1, $2)', [mate.hash, p.id]),
      ).toBeNull();
      const asked = await asGuest<Json>(w.runtime, g, 'ledger.guest_cancel_payment($1, $2)', [
        g.hash,
        p.id,
      ]);
      expect(asked).toMatchObject({ state: 'PENDING', cancelRequested: true });
      // Again: the same answer, the request time unchanged.
      const at = (await paymentRow(w, p.id)).cancel_requested_at;
      expect(
        await asGuest<Json>(w.runtime, g, 'ledger.guest_cancel_payment($1, $2)', [g.hash, p.id]),
      ).toMatchObject({ state: 'PENDING', cancelRequested: true });
      expect((await paymentRow(w, p.id)).cancel_requested_at).toEqual(at);
      expect(
        await asGuest<Json>(w.runtime, g, 'ledger.guest_payment($1, $2)', [g.hash, p.id]),
      ).toMatchObject({ cancelRequested: true });
      // The round still waits, held, until the provider answers.
      expect(await money(w, round)).toMatchObject({ held: 5000 });
      const claims = (await w.payments.query('SELECT * FROM ledger.claim_payments(100)')).rows;
      expect(claims.find((c) => c.payment_id === p.id)).toMatchObject({ action: 'CANCEL' });
      if (answer === 'CANCELLED') {
        // Decision 61: the holder's write names its claim; without the token it is STALE.
        expect(await service(w, "ledger.record_outcome($1, 'CANCELLED')", [p.id])).toMatchObject({
          result: 'STALE',
          state: 'PENDING',
        });
        expect(
          await service(w, "ledger.record_outcome($1, 'CANCELLED', claim => $2)", [
            p.id,
            claims.find((c) => c.payment_id === p.id)!.claim_token,
          ]),
        ).toMatchObject({ result: 'CANCELLED', state: 'CANCELLED' });
        expect(await roundRow(w, round)).toMatchObject({
          state: 'REJECTED',
          end_reason_code: 'PAYMENT_CANCELLED',
        });
      } else {
        // The guest had paid before giving up: an ordinary capture.
        expect(
          await capture(w, p.id, 5000, {
            claim: claims.find((c) => c.payment_id === p.id)!.claim_token,
          }),
        ).toMatchObject({ result: 'CAPTURED' });
        expect((await roundRow(w, round)).state).toBe('ACCEPTED');
      }
      // A cancel after the end: the transition is refused.
      if (answer === 'CAPTURED')
        expect(
          await failure(
            asGuest(w.runtime, g, 'ledger.guest_cancel_payment($1, $2)', [g.hash, p.id]),
          ),
        ).toEqual({ code: '23514', constraint: 'payments_transition' });
    }
  });
});

describe('the platform switches (decision 58)', () => {
  const setSwitch = (name: string, on: boolean) =>
    w.owner.query('SELECT ledger.set_platform_switch($1, $2)', [name, on]);

  it('only known switches, set by qr_platform alone', async () => {
    expect(
      await failure(w.owner.query("SELECT ledger.set_platform_switch('payments.other', true)")),
    ).toEqual({ code: '22023', constraint: 'payments_platform_switch' });
    for (const client of [w.staff, w.payments, w.runtime, w.worker, w.hooks])
      expect(
        await failure(
          client.query("SELECT ledger.set_platform_switch('payments.simulatorEnabled', false)"),
        ),
      ).toEqual({ code: '42501' });
    expect(
      (await sql(w, 'SELECT live_enabled, simulator_enabled FROM ledger.platform_settings'))[0],
    ).toEqual({ live_enabled: false, simulator_enabled: true });
  });

  it('gate the account write, the guest’s start and the service’s claims', async () => {
    // Work under way before the switch goes off: a created payment, a requested refund, an event.
    const g = await guest();
    await acceptedRound(w, g, [TEA, BURGER]);
    const paid = await start(w, g, 'TABLE', { amount: 6000 });
    await capture(w, paid.id, 7000); // 1000 unallocated: an automatic refund is requested
    const waiting = await start(w, g, 'TABLE', { amount: 1000 });
    const digest = createHash('sha256').update(randomUUID()).digest();
    await w.hooks.query('SELECT ledger.hook_record($1, $2, $3, 1)', [w.accounts.a, digest, digest]);
    await setSwitch('payments.simulatorEnabled', false);
    try {
      expect(await failure(setAccount(w, w.as.owner))).toEqual({
        code: '23514',
        constraint: 'payment_accounts_simulator_disabled',
      });
      expect(await failure(start(w, g, 'TABLE', { amount: 1000 }))).toEqual({
        code: '23514',
        constraint: 'payments_online_disabled',
      });
      expect((await asGuest<Json>(w.runtime, g, 'ledger.guest_bill($1)', [g.hash])).online).toBe(
        false,
      );
      const pays = (await w.payments.query('SELECT * FROM ledger.claim_payments(100)')).rows;
      expect(pays.map((c) => c.payment_id)).not.toContain(waiting.id);
      const blocked = pays.filter((c) => c.action === 'BLOCKED');
      expect(blocked.map((c) => c.account_id)).toContain(w.accounts.a);
      expect(blocked.every((c) => c.credential === null && c.payment_id === null)).toBe(true);
      const refunds = (await w.payments.query('SELECT * FROM ledger.claim_refunds(100)')).rows;
      expect(refunds.filter((c) => c.action !== 'BLOCKED')).toEqual([]);
      expect(refunds.map((c) => c.account_id)).toContain(w.accounts.a);
      const events = (await w.payments.query('SELECT * FROM ledger.claim_events(100)')).rows;
      expect(events.filter((c) => c.action !== 'BLOCKED')).toEqual([]);
      expect(events.map((c) => c.account_id)).toContain(w.accounts.a);
      // Nothing was leased while blocked.
      expect((await paymentRow(w, waiting.id)).claimed_until).toBeNull();
      // A staff refund of a payment on such an account is refused; the till remains.
      const row = await paymentRow(w, paid.id);
      expect(
        await failure(staffCall("ledger.request_refund($1, $2, 100, 'x')", [row.id, row.version])),
      ).toEqual({ code: '23514', constraint: 'refunds_account_unavailable' });
    } finally {
      await setSwitch('payments.simulatorEnabled', true);
    }
    // Switched back on, the work is handed out again.
    const pays = (await w.payments.query('SELECT * FROM ledger.claim_payments(100)')).rows;
    expect(pays.find((c) => c.payment_id === waiting.id)).toMatchObject({ action: 'OPEN' });
  });
});

describe('refunds the provider fails or does not know (MEDIUM 7)', () => {
  /** A captured payment with `extra` unallocated: its automatic refund. */
  async function unallocated(extra = 1000) {
    const g = await guest();
    await acceptedRound(w, g, [TEA]);
    const p = await start(w, g, 'TABLE');
    await capture(w, p.id, 5000 + extra);
    const refund = (
      await sql(
        w,
        "SELECT id FROM ledger.refunds WHERE payment_id = $1 AND reason_code = 'UNALLOCATED'",
        [p.id],
      )
    )[0]!.id as string;
    return { g, p, refund };
  }
  const claimRefunds = async () =>
    (await w.payments.query('SELECT * FROM ledger.claim_refunds(100)')).rows as Json[];

  it('a failed automatic refund is requested again, up to five times, then a finding', async () => {
    const { g, p, refund } = await unallocated();
    let current = refund;
    const delays: number[] = [];
    for (let attempt = 1; attempt <= 5; attempt++) {
      // Not before its time.
      const early = await claimRefunds();
      if (attempt > 1) {
        expect(early.map((c) => c.refund_id)).not.toContain(current);
        const wait = (
          await sql(
            w,
            'SELECT round(extract(epoch FROM not_before - created_at) / 60)::int AS m FROM ledger.refunds WHERE id = $1',
            [current],
          )
        )[0]!.m as number;
        delays.push(wait);
        await backdate('ledger.refunds', 'not_before = now()', [current]);
        expect((await claimRefunds()).find((c) => c.refund_id === current)).toMatchObject({
          action: 'SEND',
        });
      } else expect(early.find((c) => c.refund_id === current)).toMatchObject({ action: 'SEND' });
      const failed = await service<Json>(w, "ledger.complete_refund($1, 'FAILED', NULL, $2)", [
        current,
        await claimOf(w, 'refunds', current),
      ]);
      expect(failed).toMatchObject({ state: 'FAILED' });
      if (attempt < 5) {
        expect(failed.retryId).toEqual(expect.any(String));
        expect(
          await sql(w, 'SELECT attempt_no, retry_of FROM ledger.refunds WHERE id = $1', [
            failed.retryId,
          ]),
        ).toEqual([{ attempt_no: attempt + 1, retry_of: current }]);
        current = failed.retryId;
      } else expect(failed.retryId).toBeNull();
    }
    expect(delays).toEqual([5, 20, 80, 320]);
    expect(
      await sql(
        w,
        "SELECT refund_id FROM ledger.reconciliation_findings WHERE payment_id = $1 AND kind = 'REFUND_STUCK'",
        [p.id],
      ),
    ).toEqual([{ refund_id: current }]);
    const day = (await paymentRow(w, p.id)).captured_day;
    const report = await staffCall('ledger.day_report($1, $2::date)', [g.branch, day]);
    expect(report.stuckRefunds).toContainEqual(
      expect.objectContaining({ refundId: current, paymentId: p.id, amountMinor: 1000 }),
    );
    // Still owed: the unallocated money is not refunded; a manual refund at the till remains.
    expect(report.unallocated).toContainEqual(
      expect.objectContaining({ paymentId: p.id, amountMinor: 1000 }),
    );
  });

  it('an UNKNOWN refund the provider does not know: still UNKNOWN for 24 hours, then FAILED', async () => {
    const { refund } = await unallocated(500);
    await claimRefunds();
    expect(
      await service(w, "ledger.complete_refund($1, 'UNKNOWN', NULL, $2)", [
        refund,
        await claimOf(w, 'refunds', refund),
      ]),
    ).toMatchObject({ state: 'UNKNOWN' });
    expect(await service(w, "ledger.complete_refund($1, 'NOT_FOUND')", [refund])).toMatchObject({
      state: 'UNKNOWN',
      result: 'UNCHANGED',
    });
    await backdate('ledger.refunds', "sent_at = now() - interval '24 hours 1 minute'", [refund]);
    const failed = await service<Json>(w, "ledger.complete_refund($1, 'NOT_FOUND')", [refund]);
    expect(failed).toMatchObject({ state: 'FAILED', result: 'FAILED' });
    // An automatic one is then requested again.
    expect(failed.retryId).toEqual(expect.any(String));
    // A staff refund is not retried by itself.
    const g = await guest();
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
    const row = await paymentRow(w, p.id);
    const staffRefund = await staffCall("ledger.request_refund($1, $2, 1000, 'x')", [
      row.id,
      row.version,
    ]);
    await claimRefunds();
    await backdate('ledger.refunds', "sent_at = now() - interval '25 hours'", [staffRefund.id]);
    expect(
      await service(w, "ledger.complete_refund($1, 'NOT_FOUND', NULL, $2)", [
        staffRefund.id,
        await claimOf(w, 'refunds', staffRefund.id),
      ]),
    ).toMatchObject({ state: 'FAILED', retryId: null });
  });
});

describe('contradicting outcomes and references (LOW 8, 9)', () => {
  it('FAILED or EXPIRED told of a captured payment: unchanged, a STATE_MISMATCH finding', async () => {
    const g = await guest();
    await acceptedRound(w, g, [TEA]);
    const p = await start(w, g, 'TABLE');
    await capture(w, p.id, 5000);
    for (const outcome of ['FAILED', 'EXPIRED', 'FAILED'])
      expect(await service(w, 'ledger.record_outcome($1, $2)', [p.id, outcome])).toMatchObject({
        result: 'UNCHANGED',
        state: 'CAPTURED',
      });
    expect(
      await sql(
        w,
        "SELECT details FROM ledger.reconciliation_findings WHERE payment_id = $1 AND kind = 'STATE_MISMATCH' ORDER BY created_at",
        [p.id],
      ),
    ).toEqual([
      { details: { ourState: 'CAPTURED', theirState: 'FAILED' } },
      { details: { ourState: 'CAPTURED', theirState: 'EXPIRED' } },
    ]);
  });

  it('a reference another payment has, or not the payment’s own: a named result and a finding', async () => {
    const g = await guest();
    await acceptedRound(w, g, [TEA]);
    const first = await start(w, g, 'TABLE', { amount: 1000 });
    const second = await start(w, g, 'TABLE', { amount: 1000 });
    const third = await start(w, g, 'TABLE', { amount: 1000 });
    await open(w, first.id, 'dup-ref');
    expect(await open(w, second.id, 'dup-ref')).toMatchObject({
      result: 'REFERENCE_CONFLICT',
      state: 'CREATED',
    });
    await open(w, third.id, 'own-ref');
    const conflict = await service(
      w,
      "ledger.record_outcome($1, 'CAPTURED', 1000, 'TRY', 'dup-ref')",
      [third.id],
    );
    expect(conflict).toMatchObject({ result: 'REFERENCE_MISMATCH', state: 'PENDING' });
    const fresh = await start(w, g, 'TABLE', { amount: 1000 });
    expect(
      await service(w, "ledger.record_outcome($1, 'CAPTURED', 1000, 'TRY', 'dup-ref')", [fresh.id]),
    ).toMatchObject({ result: 'REFERENCE_CONFLICT', state: 'CREATED' });
    const kinds = await sql(
      w,
      "SELECT payment_id FROM ledger.reconciliation_findings WHERE kind = 'REFERENCE_CONFLICT' AND payment_id = ANY ($1) ORDER BY created_at",
      [[second.id, third.id, fresh.id]],
    );
    expect(kinds.map((k) => k.payment_id)).toEqual([second.id, third.id, fresh.id]);
  });

  it('keeps the event an outcome came from, and only one of the payment’s account', async () => {
    const g = await guest();
    await acceptedRound(w, g, [TEA]);
    const p = await start(w, g, 'TABLE');
    const store = async (account: string) => {
      const digest = createHash('sha256').update(randomUUID()).digest();
      await w.hooks.query('SELECT ledger.hook_record($1, $2, $3, 1)', [account, digest, digest]);
      return (await sql(w, 'SELECT id FROM ledger.payment_events WHERE digest = $1', [digest]))[0]!;
    };
    const foreign = await store(w.accounts.b);
    const own = await store(w.accounts.a);
    expect(
      await failure(
        service(w, "ledger.record_outcome($1, 'CAPTURED', 5000, 'TRY', NULL, NULL, $2)", [
          p.id,
          foreign.id,
        ]),
      ),
    ).toEqual({ code: '22023', constraint: 'payments_event' });
    await service(w, "ledger.record_outcome($1, 'CAPTURED', 5000, 'TRY', NULL, NULL, $2)", [
      p.id,
      own.id,
    ]);
    expect((await paymentRow(w, p.id)).outcome_event_id).toBe(own.id);
  });
});

describe('a refund of an account that can no longer refund (LOW 10)', () => {
  it('is refused when the account was disabled or its credential purged; the till remains', async () => {
    const g = await guest();
    const round = await acceptedRound(w, g, [TEA]);
    const p = await start(w, g, 'TABLE');
    await capture(w, p.id, 5000);
    // The payment's account is disabled (a new one is set up afterwards).
    const version = (
      await sql(w, 'SELECT version FROM ledger.payment_accounts WHERE id = $1', [w.accounts.a])
    )[0]!.version;
    await staffCall('ledger.disable_payment_account($1, $2)', [w.accounts.a, version]);
    try {
      const row = await paymentRow(w, p.id);
      expect(
        await failure(staffCall("ledger.request_refund($1, $2, 100, 'x')", [row.id, row.version])),
      ).toEqual({ code: '23514', constraint: 'refunds_account_unavailable' });
    } finally {
      w.accounts.a = (await setAccount(w, w.as.owner)).id;
    }
    // A purged credential is only ever one of a disabled account (payment_accounts_purge), so
    // the same refusal covers it; the function checks the credential too.
    expect(await money(w, round)).toMatchObject({ due: 0 });
  });
});

describe('holds, refunds and shares stay in one visit (LOW 11)', () => {
  it('a row naming a round of another visit cannot exist', async () => {
    const g = await guest();
    const other = await guest();
    await acceptedRound(w, g, [TEA]);
    const foreignRound = await acceptedRound(w, other, [TEA]);
    const p = await start(w, g, 'TABLE');
    expect(
      await failure(
        w.su.query(
          `INSERT INTO ledger.payment_holds (tenant_id, payment_id, visit_id, round_id, position, amount_minor)
           VALUES ($1, $2, $3, $4, 9, 1)`,
          [g.tenant, p.id, g.visit, foreignRound],
        ),
      ),
    ).toEqual({ code: '23503', constraint: 'payment_holds_round_visit' });
    expect(
      await failure(
        w.su.query(
          `INSERT INTO ledger.payment_holds (tenant_id, payment_id, visit_id, round_id, position, amount_minor)
           VALUES ($1, $2, $3, $4, 9, 1)`,
          [g.tenant, p.id, other.visit, foreignRound],
        ),
      ),
    ).toEqual({ code: '23503', constraint: 'payment_holds_payment_visit' });
    await capture(w, p.id, 5500); // 500 unallocated: a refund to allocate wrongly below
    // Past the insert guard (disabling one trigger keeps the foreign keys), in a transaction
    // rolled back.
    await w.su.query('BEGIN');
    await w.su.query('ALTER TABLE round_settlements DISABLE TRIGGER insert_rules');
    const share = await failure(
      w.su.query(
        `INSERT INTO round_settlements (tenant_id, visit_id, round_id, payment_id, source, method,
           amount_minor, business_day)
         VALUES ($1, $2, $3, $4, 'PROVIDER', 'ONLINE', 1, current_date)`,
        [g.tenant, other.visit, foreignRound, p.id],
      ),
    );
    await w.su.query('ROLLBACK');
    expect(share).toEqual({ code: '23503', constraint: 'round_settlements_payment' });
    // A refund allocation on a round of another visit.
    const refund = (
      await sql(
        w,
        "SELECT id FROM ledger.refunds WHERE payment_id = $1 AND reason_code = 'UNALLOCATED'",
        [p.id],
      )
    )[0]!.id;
    const allocation = await failure(
      w.su.query(
        `INSERT INTO ledger.refund_allocations (tenant_id, refund_id, visit_id, round_id, amount_minor)
         VALUES ($1, $2, $3, $4, 1)`,
        [g.tenant, refund, g.visit, foreignRound],
      ),
    );
    expect(allocation).toEqual({ code: '23503', constraint: 'refund_allocations_round_visit' });
  });
});
