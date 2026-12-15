import { describe, expect, it } from 'vitest';
import { IYZICO_SESSION_OUTLIVES_MS, IyzicoAdapter, SimulatorAdapter } from '../../src/service.js';
import { ORDER, TOKEN, bound, failure, retrieved } from './iyzico-support.js';

/**
 * G4a-fix (docs/tahsilat.md "G4a"): when a refund or cancel write counts as failed, what a found
 * refund without a status is, how a capture known only from reporting is answered, the refund's
 * worst case, and the late re-ask's lifetime.
 */

const REFUND_ID = '6f1c2a3b-0000-4000-8000-000000000001';
const payment = { orderCode: ORDER, reference: TOKEN };
const input = (amountMinor = 12345, reference: string | null = TOKEN) => ({
  payment: { ...payment, reference },
  refundId: REFUND_ID,
  amountMinor,
  currency: 'TRY',
});
const reference = `refund:22483975:${REFUND_ID}`;

describe('a refund write fails only on proof', () => {
  const refundWith = async (answer: { status?: number; body: object }) => {
    const t = bound([{ body: retrieved() }, answer]);
    return { result: await t.provider.refund(input(1000)), seen: t.seen };
  };

  it('failed: HTTP under 500, an error code, not the rate limit', async () => {
    expect((await refundWith({ status: 400, body: failure('10245') })).result).toEqual({
      kind: 'failed',
      code: 'IYZICO_10245',
    });
    expect((await refundWith({ body: failure(10245) })).result).toEqual({
      kind: 'failed',
      code: 'IYZICO_10245',
    });
  });

  it('unknown otherwise: a 5xx, the rate limit, no or an unreadable error code', async () => {
    for (const [answer, reason] of [
      [{ status: 500, body: failure('10245') }, 'unavailable'],
      [{ status: 503, body: failure('10223') }, 'unavailable'],
      [{ status: 429, body: failure('50000') }, 'unavailable'],
      [{ body: failure(50000) }, 'unavailable'],
      [{ body: failure('10245', { errorCode: undefined }) }, 'malformed'],
      [{ body: failure('10245', { errorCode: null }) }, 'malformed'],
      [{ body: failure('not a code!') }, 'malformed'],
    ] as const) {
      const { result, seen } = await refundWith(answer);
      expect(result).toEqual({ kind: 'unknown', reason });
      // Never followed by a cancel: an unknown refund is not repeated in another form.
      expect(seen).toHaveLength(2);
    }
  });
});

describe('the cancel in place of a same-day refund', () => {
  const cancelWith = async (answer: { status?: number; body: object }) =>
    bound([{ body: retrieved() }, { body: failure('10223') }, answer]).provider.refund(input());
  const cancelled = (extra: Record<string, unknown> = {}) => ({
    status: 'success',
    paymentId: '22483975',
    conversationId: REFUND_ID,
    price: 123.45,
    currency: 'TRY',
    ...extra,
  });

  it('succeeds only when payment, refund id and paid amount match where present', async () => {
    expect(await cancelWith({ body: cancelled() })).toEqual({ kind: 'succeeded', reference });
    expect(
      await cancelWith({ body: cancelled({ conversationId: undefined, price: undefined }) }),
    ).toEqual({ kind: 'succeeded', reference });
    for (const extra of [
      { conversationId: 'another-refund' },
      { conversationId: null },
      { price: 100 },
      { price: '123.4' },
      { paymentId: '1' },
    ])
      expect(await cancelWith({ body: cancelled(extra) })).toEqual({
        kind: 'unknown',
        reason: 'malformed',
      });
  });

  it('fails only on proof, as a refund does', async () => {
    expect(await cancelWith({ status: 400, body: failure('5086') })).toEqual({
      kind: 'failed',
      code: 'IYZICO_5086',
    });
    for (const [answer, reason] of [
      [{ status: 502, body: failure('5086') }, 'unavailable'],
      [{ body: failure('50000') }, 'unavailable'],
      [{ body: failure('5086', { errorCode: undefined }) }, 'malformed'],
    ] as const)
      expect(await cancelWith(answer)).toEqual({ kind: 'unknown', reason });
  });
});

describe('reporting', () => {
  const details = (entry: Record<string, unknown>) => ({
    status: 'success',
    payments: [
      {
        paymentId: '22483975',
        paymentStatus: 1,
        price: 123.45,
        paidPrice: 123.45,
        currency: 'TRY',
        paymentConversationId: ORDER,
        createdDate: '2026-12-15 14:30:00',
        itemTransactions: [{ paymentTransactionId: '1', refunds: [entry] }],
        cancels: [],
      },
    ],
  });

  it('a refund found without a status is pending, never not_found', async () => {
    const ref = { refundId: REFUND_ID, reference: null, payment };
    const ask = (entry: Record<string, unknown>) =>
      bound([{ body: details(entry) }], { reporting: true }).provider.fetchRefund(ref);
    expect(await ask({ refundConversationId: REFUND_ID })).toEqual({ kind: 'pending' });
    expect(await ask({ refundConversationId: REFUND_ID, refundStatus: null })).toEqual({
      kind: 'pending',
    });
    expect(await ask({ refundConversationId: 'another', refundStatus: 'SUCCESS' })).toEqual({
      kind: 'not_found',
    });
  });

  it('a capture known only from reporting is unknown (it names no form token)', async () => {
    const ref = { orderCode: ORDER, reference: null };
    const withStatus = (body: ReturnType<typeof details>, paymentStatus: number) => ({
      ...body,
      payments: body.payments.map((p) => ({ ...p, paymentStatus })),
    });
    const fetch = (paymentStatus: number) =>
      bound([{ body: withStatus(details({}), paymentStatus) }], { reporting: true }).provider.fetch(
        ref,
      );
    expect(await fetch(1)).toEqual({ kind: 'unknown', reason: 'unavailable' });
    // Still pending: answered as such (the service records nothing from it).
    expect(await fetch(2)).toMatchObject({ kind: 'payment', state: 'PENDING' });
    // Cancel asks the same way: never not_cancellable with a capture it cannot name.
    expect(
      await bound([{ body: withStatus(details({}), 1) }], { reporting: true }).provider.cancel(ref),
    ).toEqual({ kind: 'unknown', reason: 'unavailable' });
  });

  it('the refund without a token reads reporting once, within the write worst case', async () => {
    const t = bound([{ status: 503, body: 'x' }, { body: 'never asked' }], {
      reporting: true,
      safeRetries: 2,
    });
    expect(await t.provider.refund(input(1000, null))).toEqual({
      kind: 'not_sent',
      reason: 'unavailable',
    });
    expect(t.seen).toHaveLength(1);
    // A write's worst case is three single attempts, whatever a read's retries are.
    const single = bound([], { safeRetries: 0 }).provider.worstCaseMs('read');
    expect(bound([], { safeRetries: 2 }).provider.worstCaseMs('write')).toBe(3 * single);
    expect(bound([], { safeRetries: 2 }).provider.worstCaseMs('read')).toBeGreaterThan(single);
  });
});

describe('the late re-ask (0014)', () => {
  it('iyzico declares how long its forms outlive their end; the simulator does not', () => {
    expect(IYZICO_SESSION_OUTLIVES_MS).toBe(35 * 60_000);
    expect(new IyzicoAdapter().sessionOutlivesMs).toBe(IYZICO_SESSION_OUTLIVES_MS);
    expect(new SimulatorAdapter({ origin: 'http://127.0.0.1:9' }).sessionOutlivesMs).toBeNull();
  });
});
