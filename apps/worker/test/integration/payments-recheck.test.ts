import type {
  BoundProvider,
  ProviderAdapter,
  SimulatorAdapter,
  StatusResult,
} from '@qr/payments/service';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  complete,
  cycle,
  delivered,
  endBackoff,
  expire,
  findings,
  guestPayment,
  opened,
  pastGuard,
  rows,
} from './payments-probe.js';
import { stack, type Paid, type Stack } from './payments-stack.js';
import { guestCall } from './payments-support.js';

/**
 * The late re-ask of sessions we cannot close (docs/tahsilat.md "G4a", 0014), with a test double
 * of a provider whose sessions outlive their end: the simulator, declaring sessionOutlivesMs, whose
 * status answers a test can replace per order code (what the provider would say after the guest
 * paid on a form we could not close).
 */
const OUTLIVES_MS = 60_000;

/** Status answers by order code, in place of the simulator's. */
const answers = new Map<string, StatusResult>();
/** Order codes whose status question throws (an adapter bug or a transport failure). */
const throwing = new Set<string>();

class Outliving implements ProviderAdapter {
  readonly provider = 'SIMULATOR' as const;
  readonly mode = 'TEST' as const;
  readonly sessionOutlivesMs: number | null;
  constructor(
    private readonly inner: SimulatorAdapter,
    outlives: number | null = OUTLIVES_MS,
  ) {
    this.sessionOutlivesMs = outlives;
  }
  get capabilities() {
    return this.inner.capabilities;
  }
  requiredBuyerFields(credential: Buffer) {
    return this.inner.requiredBuyerFields(credential);
  }
  acknowledge() {
    return this.inner.acknowledge();
  }
  bind(credential: Buffer, accountId: string): BoundProvider | null {
    const bound = this.inner.bind(credential, accountId);
    if (!bound) return null;
    return {
      start: (input) => bound.start(input),
      verify: (envelope) => bound.verify(envelope),
      fetch: (ref) =>
        throwing.has(ref.orderCode)
          ? Promise.reject(new Error('adapter failure'))
          : Promise.resolve(answers.get(ref.orderCode) ?? bound.fetch(ref)),
      cancel: (ref) => bound.cancel(ref),
      refund: (input) => bound.refund(input),
      fetchRefund: (ref) => bound.fetchRefund(ref),
      list: (window) => bound.list(window),
      worstCaseMs: (kind) => bound.worstCaseMs(kind),
    };
  }
}

let s: Stack;
beforeAll(async () => {
  s = await stack();
}, 120_000);
afterAll(async () => {
  await s?.close();
}, 60_000);

const outliving = () => s.service({ wrap: (simulator) => new Outliving(simulator) });
/** The same answers, but a session that ends with ours (sessionOutlivesMs null). */
const closing = () => s.service({ wrap: (simulator) => new Outliving(simulator, null) });

interface Row {
  state: string;
  version: number;
  order_code: string;
  provider_ref: string | null;
  amount_minor: string;
  rechecks: boolean;
  in_seconds: number | null;
  deferrals: number;
  waits: boolean;
  late: boolean;
}
const row = async (id: string) =>
  (
    await rows<Row>(
      s,
      `SELECT state, version, order_code, provider_ref, amount_minor, late, deferrals,
         recheck_at IS NOT NULL AS rechecks,
         round(extract(epoch FROM recheck_at - now()))::int AS in_seconds,
         coalesce(not_before > now(), false) AS waits
       FROM ledger.payments WHERE id = $1`,
      [id],
    )
  )[0]!;

/** The session's lifetime is over: the payment is due for its re-ask. */
const due = (id: string, hours = 0) =>
  pastGuard(
    s,
    `UPDATE ledger.payments SET recheck_at = now() - make_interval(hours => $2, secs => 1)
     WHERE id = $1`,
    [id, hours],
  );

const capturedAnswer = (r: Row): StatusResult => ({
  kind: 'payment',
  state: 'CAPTURED',
  reference: r.provider_ref ?? '',
  orderCode: r.order_code,
  amountMinor: Number(r.amount_minor),
  currency: 'TRY',
  capturedAt: new Date(),
});

const count = async (sqlText: string, id: string) =>
  (await rows<{ n: number }>(s, sqlText, [id]))[0]?.n;

/** The late capture of `p` was recorded and distributed exactly once. */
async function capturedOnce(p: Paid) {
  expect(await row(p.payment)).toMatchObject({ state: 'CAPTURED', late: true, rechecks: false });
  expect(
    await count(
      "SELECT count(*)::int AS n FROM outbox WHERE event_type = 'PAYMENT_CAPTURED' AND payload->>'paymentId' = $1",
      p.payment,
    ),
  ).toBe(1);
  // The prepaid round was rejected when the payment ended: the capture is refunded in full, by
  // one automatic refund (the simulator, which never saw this capture, refuses to send it: its
  // retries name it in retry_of and are not a second refund).
  expect(
    await count(
      "SELECT count(*)::int AS n FROM ledger.refunds WHERE payment_id = $1 AND reason_code = 'UNALLOCATED' AND retry_of IS NULL",
      p.payment,
    ),
  ).toBe(1);
  expect(
    await count(
      'SELECT count(*)::int AS n FROM round_settlements WHERE payment_id = $1',
      p.payment,
    ),
  ).toBe(0);
}

/**
 * Captures the service recorded for `id` from its own question (not from a notification: the
 * payment's outcome_event_id stays NULL); 0 or 1 by the log of payment_recorded.
 */
const recordedByRecheck = async (id: string) => {
  const fromEvent = await count(
    'SELECT count(*)::int AS n FROM ledger.payments WHERE id = $1 AND outcome_event_id IS NOT NULL',
    id,
  );
  if (fromEvent !== 0) return -1;
  return s.logs.filter(
    (l) => l.includes('"source":"service"') && l.includes(id) && l.includes('"outcome":"CAPTURED"'),
  ).length;
};

describe('the late re-ask (0014)', { timeout: 90_000 }, () => {
  it('cancelled, then paid on the open form: the late capture is recorded once', async () => {
    const service = outliving();
    const p = await s.pay(s.a);
    await opened(s, p, service);
    await guestCall(s.runtime, p.guest, 'ledger.guest_cancel_payment($1, $2)', [
      p.guest.hash,
      p.payment,
    ]);
    await cycle(service);
    const ended = await row(p.payment);
    expect(ended).toMatchObject({ state: 'CANCELLED', rechecks: true });
    expect(ended.in_seconds).toBeGreaterThan(50);
    // Not handed out before the session's lifetime is over.
    await cycle(service);
    expect(await row(p.payment)).toMatchObject({ state: 'CANCELLED', rechecks: true });
    answers.set(ended.order_code, capturedAnswer(ended));
    await due(p.payment);
    await cycle(service);
    await capturedOnce(p);
    expect(await recordedByRecheck(p.payment)).toBe(1);
    // Nothing more to ask, nothing distributed twice.
    await endBackoff(s);
    await cycle(service);
    await capturedOnce(p);
    expect(await recordedByRecheck(p.payment)).toBe(1);
  });

  it('declined, then paid: the failure keeps a re-ask, the capture is recorded once', async () => {
    const service = outliving();
    const p = await s.pay(s.a);
    const session = await opened(s, p, service);
    await complete(s, session, 'DECLINED');
    await delivered(s, session);
    await cycle(service);
    const ended = await row(p.payment);
    expect(ended).toMatchObject({ state: 'FAILED', rechecks: true });
    answers.set(ended.order_code, capturedAnswer(ended));
    await due(p.payment);
    await cycle(service);
    await capturedOnce(p);
    expect(await recordedByRecheck(p.payment)).toBe(1);
  });

  it('expired, then nothing at the provider: recheck_at cleared, nothing else changes', async () => {
    const service = outliving();
    const p = await s.pay(s.a);
    const session = await opened(s, p, service);
    await complete(s, session, 'ABANDONED');
    await expire(s, p.payment);
    await cycle(service);
    const ended = await row(p.payment);
    expect(ended).toMatchObject({ state: 'EXPIRED', rechecks: true });
    await due(p.payment);
    await cycle(service);
    const after = await row(p.payment);
    expect(after).toMatchObject({ state: 'EXPIRED', rechecks: false, version: ended.version });
    expect((await guestPayment(s, p))?.state).toBe('EXPIRED');
  });

  it('no definite answer: deferred and asked again; after 24 hours one finding', async () => {
    const service = outliving();
    const p = await s.pay(s.a);
    const session = await opened(s, p, service);
    await complete(s, session, 'DECLINED');
    await delivered(s, session);
    await cycle(service);
    const ended = await row(p.payment);
    expect(ended).toMatchObject({ state: 'FAILED', rechecks: true });
    answers.set(ended.order_code, { kind: 'unknown', reason: 'timeout' });
    await due(p.payment);
    await cycle(service);
    expect(await row(p.payment)).toMatchObject({
      state: 'FAILED',
      rechecks: true,
      deferrals: ended.deferrals + 1,
      waits: true,
    });
    const unresolved = async () =>
      (await findings(s, s.a)).filter(
        (f) => f.kind === 'PROVIDER_RECHECK_UNRESOLVED' && f.paymentId === p.payment,
      );
    expect(await unresolved()).toHaveLength(0);
    // A day later (the clock moved through the row's times), still nothing definite.
    await due(p.payment, 24);
    await endBackoff(s);
    await cycle(service);
    expect(await row(p.payment)).toMatchObject({ state: 'FAILED', rechecks: false });
    expect(await unresolved()).toHaveLength(1);
    await endBackoff(s);
    await cycle(service);
    expect(await unresolved()).toHaveLength(1);
  });

  it('a status question that throws: deferred with back-off; after 24 hours one finding', async () => {
    const service = outliving();
    const p = await s.pay(s.a);
    const session = await opened(s, p, service);
    await complete(s, session, 'DECLINED');
    await delivered(s, session);
    await cycle(service);
    const ended = await row(p.payment);
    expect(ended).toMatchObject({ state: 'FAILED', rechecks: true });
    throwing.add(ended.order_code);
    await due(p.payment);
    await cycle(service);
    // Ended as unknown, not left to the generic recovery: back-off, recheck_at kept.
    expect(await row(p.payment)).toMatchObject({
      state: 'FAILED',
      rechecks: true,
      deferrals: ended.deferrals + 1,
      waits: true,
    });
    const unresolved = async () =>
      (await findings(s, s.a)).filter(
        (f) => f.kind === 'PROVIDER_RECHECK_UNRESOLVED' && f.paymentId === p.payment,
      );
    expect(await unresolved()).toHaveLength(0);
    // Not claimable again before its back-off is over.
    await cycle(service);
    expect((await row(p.payment)).deferrals).toBe(ended.deferrals + 1);
    await due(p.payment, 24);
    await endBackoff(s);
    await cycle(service);
    expect(await row(p.payment)).toMatchObject({ state: 'FAILED', rechecks: false });
    expect(await unresolved()).toHaveLength(1);
    await endBackoff(s);
    await cycle(service);
    expect(await unresolved()).toHaveLength(1);
  });

  it('pending past expiry and not found at the provider: EXPIRED, re-asked, late capture once', async () => {
    const service = outliving();
    const p = await s.pay(s.a);
    await opened(s, p, service);
    const open = await row(p.payment);
    expect(open).toMatchObject({ state: 'PENDING', rechecks: false });
    answers.set(open.order_code, { kind: 'not_found' });
    await expire(s, p.payment);
    await cycle(service);
    const ended = await row(p.payment);
    expect(ended).toMatchObject({ state: 'EXPIRED', rechecks: true });
    expect(ended.in_seconds).toBeGreaterThan(50);
    answers.set(ended.order_code, capturedAnswer(ended));
    await due(p.payment);
    await cycle(service);
    await capturedOnce(p);
    expect(await recordedByRecheck(p.payment)).toBe(1);
    await endBackoff(s);
    await cycle(service);
    await capturedOnce(p);
    expect(await recordedByRecheck(p.payment)).toBe(1);
  });

  it('pending past expiry and not found, sessions that end with ours: no EXPIRED, no re-ask', async () => {
    const service = closing();
    const p = await s.pay(s.a);
    await opened(s, p, service);
    const open = await row(p.payment);
    answers.set(open.order_code, { kind: 'not_found' });
    await expire(s, p.payment);
    await cycle(service);
    expect(await row(p.payment)).toMatchObject({ state: 'PENDING', rechecks: false });
  });

  it('a simulator payment never gets a re-ask (its sessions do not outlive their end)', async () => {
    const service = s.service();
    const p = await s.pay(s.a);
    const session = await opened(s, p, service);
    await complete(s, session, 'DECLINED');
    await delivered(s, session);
    await cycle(service);
    expect(await row(p.payment)).toMatchObject({ state: 'FAILED', rechecks: false });
  });
});
