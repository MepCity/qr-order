import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { InjectedCrash, type CrashPoint } from '../../src/payments/context.js';
import { leaks } from './payments-logscan.js';
import {
  complete,
  cycle,
  delivered,
  detail,
  events,
  daysAgo,
  expireLeases,
  findings,
  guestPayment,
  opened,
  refund,
  refundState,
  rows,
  sessionOf,
  voidRound,
} from './payments-probe.js';
import { stack, type Paid, type Stack } from './payments-stack.js';

/**
 * The service fails safe: a crash between claim, provider call and record loses nothing and
 * repeats nothing that must not be repeated; a provider that does not answer costs bounded time
 * and holds no lock; several instances share the work.
 */
let s: Stack;
beforeAll(async () => {
  s = await stack();
}, 120_000);
afterAll(async () => {
  await s?.close();
}, 60_000);

/** A service that dies at `point` (once) — the cycle throws, as if the process ended there. */
function crashing(point: CrashPoint) {
  let armed = true;
  return s.service({
    crash: (at) => {
      if (armed && at === point) {
        armed = false;
        throw new InjectedCrash(at);
      }
    },
  });
}

/** The payment and its simulator session moved `days` back, as if made then. */
const daysBack = (payment: string, session: string, days: number) =>
  daysAgo(s, payment, session, days);

const posts = (path: string) => s.calls.filter((call) => call === 'POST ' + path).length;

/** A captured payment of tenant a with its round voided: staff may refund it. */
async function refundable(
  scenario: 'SUCCESS' | 'REFUND_UNKNOWN_THEN_SUCCEEDS' | 'REFUND_UNKNOWN_THEN_NOT_FOUND',
) {
  const service = s.service();
  const p = await s.pay(s.a);
  const session = await opened(s, p, service);
  await complete(s, session, scenario);
  await delivered(s, session);
  await cycle(service);
  await voidRound(s, s.a, p.round);
  return { p, refundId: (await refund(s, s.a, p.payment, 2000)).id as string };
}

describe('crashes, outages and concurrency', { timeout: 90_000 }, () => {
  it.each(['payment:claimed', 'payment:called'] as const)(
    'a crash at %s while opening: the next run opens the session, once',
    async (point) => {
      const p = await s.pay(s.a);
      await expect(cycle(crashing(point))).rejects.toBeInstanceOf(InjectedCrash);
      expect((await guestPayment(s, p))?.state).toBe('CREATED');
      await expireLeases(s);
      const session = await opened(s, p, s.service());
      expect((await guestPayment(s, p))?.state).toBe('PENDING');
      // Asked again with the same order code, the provider answered with the same session.
      expect(s.sim.state.sessions.get(session)?.starts).toBe(point === 'payment:called' ? 2 : 1);
      expect(
        [...s.sim.state.sessions.values()].filter((x) => x.reference === session),
      ).toHaveLength(1);
    },
  );

  it.each(['event:claimed', 'event:called'] as const)(
    'a crash at %s while verifying: the next run records the capture, once',
    async (point) => {
      const p = await s.pay(s.a);
      const session = await opened(s, p, s.service());
      await complete(s, session, 'SUCCESS');
      await delivered(s, session);
      await expect(cycle(crashing(point))).rejects.toBeInstanceOf(InjectedCrash);
      expect((await guestPayment(s, p))?.state).toBe('PENDING');
      await expireLeases(s);
      await cycle(s.service());
      expect((await detail(s, s.a, p.payment)).state).toBe('CAPTURED');
      expect((await events(s, s.a.account)).at(-1)).toMatchObject({
        state: 'PROCESSED',
        payment_id: p.payment,
      });
    },
  );

  it('a crash after the refund was sent: asked, never sent again', async () => {
    const { refundId } = await refundable('SUCCESS');
    await expect(cycle(crashing('refund:called'))).rejects.toBeInstanceOf(InjectedCrash);
    expect(await refundState(s, refundId)).toBe('SENDING');
    expect(posts('/api/refunds')).toBeGreaterThan(0);
    const sent = posts('/api/refunds');
    await expireLeases(s);
    await cycle(s.service());
    expect(await refundState(s, refundId)).toBe('SUCCEEDED');
    expect(posts('/api/refunds')).toBe(sent);
  });

  it('a crash before the refund was sent: unknown, asked, not found, still never sent', async () => {
    const { refundId } = await refundable('SUCCESS');
    const sent = posts('/api/refunds');
    await expect(cycle(crashing('refund:claimed'))).rejects.toBeInstanceOf(InjectedCrash);
    await expireLeases(s);
    await cycle(s.service());
    // Sent less than 24 hours ago and unknown to the provider: it stays UNKNOWN (contract).
    expect(await refundState(s, refundId)).toBe('UNKNOWN');
    expect(posts('/api/refunds')).toBe(sent);
  });

  it('an unknown refund is asked about, never re-sent (then succeeds / then not found)', async () => {
    for (const [scenario, final] of [
      ['REFUND_UNKNOWN_THEN_SUCCEEDS', 'SUCCEEDED'],
      ['REFUND_UNKNOWN_THEN_NOT_FOUND', 'UNKNOWN'],
    ] as const) {
      const { refundId } = await refundable(scenario);
      const service = s.service();
      const before = posts('/api/refunds');
      await cycle(service);
      expect(posts('/api/refunds')).toBe(before + 1);
      for (let i = 0; i < 3; i++) {
        await expireLeases(s);
        await cycle(service);
      }
      expect(await refundState(s, refundId)).toBe(final);
      expect(posts('/api/refunds')).toBe(before + 1);
      expect(s.calls).toContain('GET /api/refunds/' + refundId);
    }
  });

  it('provider down: bounded waits, no lock held during the call, recovery afterwards', async () => {
    const merchant = s.a.merchant.merchantId;
    const fault = (value: string | null) =>
      s.control(`/control/merchants/${merchant}/fault`, { fault: value }, 'PUT');
    const p = await s.pay(s.a);
    await fault('TIMEOUT');
    let lockFree: boolean | null = null;
    const service = s.service({
      timeoutMs: 400,
      crash: async (at, id) => {
        if (at !== 'payment:called' || id !== p.payment) return;
        // Right after the provider gave up: the claim committed long ago, nothing is locked.
        await s.su.query('BEGIN');
        try {
          await s.su.query("SET LOCAL lock_timeout = '100ms'");
          await s.su.query('SELECT 1 FROM ledger.payments WHERE id = $1 FOR UPDATE', [id]);
          lockFree = true;
        } catch {
          lockFree = false;
        } finally {
          await s.su.query('ROLLBACK');
        }
      },
    });
    const started = Date.now();
    await cycle(service);
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(lockFree).toBe(true);
    expect((await guestPayment(s, p))?.state).toBe('CREATED');
    expect(
      s.logs.some((l) => l.includes('payment_provider_unknown') && l.includes(p.payment)),
    ).toBe(true);
    // 503s: unknown as well; the per-account breaker opens and later calls cost nothing.
    await fault('ERROR');
    for (let i = 0; i < 4; i++) {
      await expireLeases(s);
      await cycle(service);
    }
    expect(s.logs.some((l) => l.includes('breaker_open'))).toBe(true);
    await fault(null);
    await new Promise((done) => setTimeout(done, 350));
    await expireLeases(s);
    await cycle(service);
    expect((await guestPayment(s, p))?.state).toBe('PENDING');
  });

  it('two instances at once share the work: every session opened exactly once', async () => {
    const paid: Paid[] = [];
    for (let i = 0; i < 6; i++) paid.push(await s.pay(i % 2 ? s.a : s.b));
    // A cycle claims only as many payments as it has free lanes, and items a rival holds are
    // skipped: both instances keep cycling until nothing is left to open (bounded).
    const one = s.service();
    const two = s.service();
    for (let round = 0; round < 10; round++) {
      await Promise.all([cycle(one), cycle(two)]);
      const states = await Promise.all(paid.map(async (p) => (await guestPayment(s, p))?.state));
      if (states.every((state) => state !== 'CREATED')) break;
    }
    for (const p of paid) {
      expect((await guestPayment(s, p))?.state).toBe('PENDING');
      expect(s.sim.state.sessions.get(await sessionOf(s, p))?.starts).toBe(1);
    }
  });

  it('reconciliation reports what the provider and the ledger disagree on, once', async () => {
    const service = s.service();
    const p = await s.pay(s.b);
    const session = await opened(s, p, service);
    await complete(s, session, 'NOTIFY_NEVER');
    // The payment and its session two days back (a day reconciliation is due for), the account
    // last reconciled the day before; the payment is still PENDING here.
    await daysBack(p.payment, session, 2);
    await s.su.query(
      `INSERT INTO ledger.reconciliation_state (tenant_id, account_id, reconciled_through)
       VALUES ($1, $2, current_date - 3)
       ON CONFLICT (account_id) DO UPDATE SET reconciled_through = current_date - 3`,
      [s.b.id, s.b.account],
    );
    const first = await service.reconcile();
    expect(first.findings).toBeGreaterThanOrEqual(1);
    const mismatch = (await findings(s, s.b)).filter(
      (f) => f.kind === 'STATE_MISMATCH' && f.paymentId === p.payment,
    );
    expect(mismatch).toHaveLength(1);
    expect(mismatch[0]?.details).toEqual({ ourState: 'PENDING', theirState: 'CAPTURED' });
    // The day is done (persisted); the next run takes the next day, the finding stays one.
    const state = await rows<{ through: string }>(
      s,
      'SELECT reconciled_through::text AS through FROM ledger.reconciliation_state WHERE account_id = $1',
      [s.b.account],
    );
    expect(state[0]?.through).toBe(
      (await rows<{ d: string }>(s, 'SELECT (current_date - 2)::text AS d'))[0]?.d,
    );
    await s.su.query(
      'UPDATE ledger.reconciliation_state SET reconciled_through = current_date - 3 WHERE account_id = $1',
      [s.b.account],
    );
    await service.reconcile();
    expect((await findings(s, s.b)).filter((f) => f.paymentId === p.payment)).toHaveLength(1);
    const total = await rows(s, 'SELECT count(*)::int AS n FROM ledger.reconciliation_findings');
    expect(total[0]?.n).toBeGreaterThan(0);
  });

  it('logged no credential, signature or body anywhere', () => {
    expect(leaks(s)).toEqual([]);
  });
});
