import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  complete,
  cycle,
  delivered,
  detail,
  events,
  expire,
  findings,
  guestPayment,
  opened,
  refund,
  refundState,
  rows,
  voidRound,
} from './payments-probe.js';
import { leaks } from './payments-logscan.js';
import { stack, type Stack } from './payments-stack.js';
import { guestCall } from './payments-support.js';

/**
 * End to end per scenario: the guest starts a payment (guest_start_payment), the service opens
 * the simulator's session, the guest chooses an outcome on the simulator, the simulator notifies
 * the API's endpoint (qr_hooks, sealed), the service verifies the stored event, asks the
 * simulator and records the outcome. State is read back through the contract's functions.
 */
let s: Stack;
beforeAll(async () => {
  s = await stack();
}, 120_000);
afterAll(async () => {
  await s?.close();
}, 60_000);

const roundState = async (round: string) =>
  (await rows<{ state: string }>(s, 'SELECT state FROM rounds WHERE id = $1', [round]))[0]?.state;

describe('payments service, end to end', { timeout: 60_000 }, () => {
  it('SUCCESS: opened, notified, verified, captured; the prepaid round is accepted', async () => {
    const service = s.service();
    const p = await s.pay(s.a);
    expect((await guestPayment(s, p))?.state).toBe('CREATED');
    const session = await opened(s, p, service);
    const pending = await guestPayment(s, p);
    expect(pending?.state).toBe('PENDING');
    expect(pending?.redirect).toEqual({ kind: 'url', url: `${s.sim.origin}/pay/${session}` });
    await complete(s, session, 'SUCCESS');
    await delivered(s, session);
    const [event] = await events(s, s.a.account);
    expect(event?.state).toBe('RECEIVED');
    await cycle(service);
    const seen = await detail(s, s.a, p.payment);
    expect(seen).toMatchObject({
      state: 'CAPTURED',
      capturedMinor: 5000,
      capturedCurrency: 'TRY',
      unallocatedMinor: 0,
      providerRef: session,
      outcomeEventId: event?.id,
    });
    expect((await events(s, s.a.account)).map((e) => [e.state, e.payment_id])).toEqual([
      ['PROCESSED', p.payment],
    ]);
    expect(await roundState(p.round)).toBe('ACCEPTED');
    expect((await guestPayment(s, p))?.redirect).toBeNull();
  });

  it('DECLINED: failed, the prepaid round rejected', async () => {
    const service = s.service();
    const p = await s.pay(s.a);
    const session = await opened(s, p, service);
    await complete(s, session, 'DECLINED');
    await delivered(s, session);
    await cycle(service);
    expect((await guestPayment(s, p))?.state).toBe('FAILED');
    expect(await roundState(p.round)).toBe('REJECTED');
  });

  it('NOTIFY_TWICE: one stored event, one capture', async () => {
    const service = s.service();
    const p = await s.pay(s.b);
    const before = (await events(s, s.b.account)).length;
    const session = await opened(s, p, service);
    await complete(s, session, 'NOTIFY_TWICE');
    await delivered(s, session, 2);
    expect((await events(s, s.b.account)).length).toBe(before + 1);
    await cycle(service);
    expect((await detail(s, s.b, p.payment)).state).toBe('CAPTURED');
  });

  it('NOTIFY_DELAYED: nothing until the notification arrives, then captured', async () => {
    const service = s.service();
    const p = await s.pay(s.a);
    const session = await opened(s, p, service);
    await complete(s, session, 'NOTIFY_DELAYED', 600);
    await cycle(service);
    expect((await guestPayment(s, p))?.state).toBe('PENDING');
    await delivered(s, session);
    await cycle(service);
    expect((await guestPayment(s, p))?.state).toBe('CAPTURED');
  });

  it('NOTIFY_NEVER: resolved by asking once the payment is past its expiry', async () => {
    const service = s.service();
    const p = await s.pay(s.a);
    const session = await opened(s, p, service);
    await complete(s, session, 'NOTIFY_NEVER');
    await cycle(service);
    expect((await guestPayment(s, p))?.state).toBe('PENDING');
    await expire(s, p.payment);
    await cycle(service);
    const seen = await detail(s, s.a, p.payment);
    expect(seen).toMatchObject({ state: 'CAPTURED', capturedMinor: 5000, outcomeEventId: null });
    expect(await roundState(p.round)).toBe('ACCEPTED');
  });

  it('ABANDONED: past its expiry the session is closed at the provider, the payment expired', async () => {
    const service = s.service();
    const p = await s.pay(s.a);
    const session = await opened(s, p, service);
    await complete(s, session, 'ABANDONED');
    await expire(s, p.payment);
    await cycle(service);
    expect((await guestPayment(s, p))?.state).toBe('EXPIRED');
    expect(s.sim.state.sessions.get(session)?.state).toBe('CANCELLED');
  });

  it('the guest gives up a pending payment: closed at the provider, CANCELLED', async () => {
    const service = s.service();
    const p = await s.pay(s.a);
    await opened(s, p, service);
    const cancel = await guestCall<{ cancelRequested: boolean }>(
      s.runtime,
      p.guest,
      'ledger.guest_cancel_payment($1, $2)',
      [p.guest.hash, p.payment],
    );
    expect(cancel?.cancelRequested).toBe(true);
    await cycle(service);
    expect((await guestPayment(s, p))?.state).toBe('CANCELLED');
    expect(await roundState(p.round)).toBe('REJECTED');
  });

  it('AMOUNT_MORE: captured as the provider says, the surplus refunded automatically', async () => {
    const service = s.service();
    const p = await s.pay(s.a);
    const session = await opened(s, p, service);
    await complete(s, session, 'AMOUNT_MORE');
    await delivered(s, session);
    await cycle(service);
    const seen = await detail(s, s.a, p.payment);
    expect(seen).toMatchObject({ state: 'CAPTURED', capturedMinor: 5100, unallocatedMinor: 100 });
    // The same cycle sent the UNALLOCATED refund (claimed after the capture committed).
    const refunds = (await detail(s, s.a, p.payment)).refunds as { id: string; state: string }[];
    expect(refunds).toHaveLength(1);
    await cycle(service);
    expect(await refundState(s, refunds[0]?.id ?? '')).toBe('SUCCEEDED');
    expect(
      (await findings(s, s.a)).some(
        (f) => f.kind === 'AMOUNT_MISMATCH' && f.paymentId === p.payment,
      ),
    ).toBe(true);
  });

  it('AMOUNT_LESS and CURRENCY_MISMATCH on a prepayment: nothing settled, round rejected', async () => {
    const service = s.service();
    for (const scenario of ['AMOUNT_LESS', 'CURRENCY_MISMATCH'] as const) {
      const p = await s.pay(s.a);
      const session = await opened(s, p, service);
      await complete(s, session, scenario);
      await delivered(s, session);
      await cycle(service);
      const seen = await detail(s, s.a, p.payment);
      expect(seen.state).toBe('CAPTURED');
      expect(seen.unallocatedMinor).toBe(seen.capturedMinor);
      expect(await roundState(p.round)).toBe('REJECTED');
    }
  });

  it('CAPTURE_AFTER_EXPIRY: a late capture of an expired payment is recorded and refunded', async () => {
    const service = s.service();
    const p = await s.pay(s.a);
    const session = await opened(s, p, service);
    await complete(s, session, 'ABANDONED');
    await expire(s, p.payment);
    // The provider still had it open; the service closed it, the payment expired.
    await cycle(service);
    expect((await guestPayment(s, p))?.state).toBe('EXPIRED');
    await complete(s, session, 'CAPTURE_AFTER_EXPIRY');
    await delivered(s, session);
    await cycle(service);
    const seen = await detail(s, s.a, p.payment);
    expect(seen).toMatchObject({
      state: 'CAPTURED',
      late: true,
      capturedMinor: 5000,
      unallocatedMinor: 5000,
    });
  });

  it('refunds: success, definite failure', async () => {
    const service = s.service();
    for (const [scenario, expected] of [
      ['SUCCESS', 'SUCCEEDED'],
      ['REFUND_FAILS', 'FAILED'],
    ] as const) {
      const p = await s.pay(s.a, 2);
      const session = await opened(s, p, service);
      await complete(s, session, scenario);
      await delivered(s, session);
      await cycle(service);
      await voidRound(s, s.a, p.round);
      const asked = await refund(s, s.a, p.payment, 3000);
      await cycle(service);
      expect(await refundState(s, asked.id as string)).toBe(expected);
    }
  });

  it('logged no credential, signature, body or buyer data anywhere', () => {
    expect(s.logs.some((line) => line.includes('"event":"payment_hook"'))).toBe(true);
    expect(s.logs.some((line) => line.includes('"source":"service"'))).toBe(true);
    expect(s.logs.some((line) => line.includes('"source":"simulator"'))).toBe(true);
    expect(leaks(s)).toEqual([]);
  });
});
