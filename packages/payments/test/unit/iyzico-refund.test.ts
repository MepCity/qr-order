import { describe, expect, it } from 'vitest';
import { istanbulTime, reportedRefundState } from '../../src/iyzico/mapping.js';
import { parseIyzicoJson } from '../../src/iyzico/protocol.js';
import { istanbulDays } from '../../src/iyzico/reporting.js';
import { ORDER, TOKEN, bound, failure, retrieved, sign } from './iyzico-support.js';

const REFUND_ID = '6f1c2a3b-0000-4000-8000-000000000001';
const payment = { orderCode: ORDER, reference: TOKEN };
const input = (amountMinor = 12345) => ({
  payment,
  refundId: REFUND_ID,
  amountMinor,
  currency: 'TRY',
});
const refunded = (price = '123.45', extra: Record<string, unknown> = {}) => ({
  status: 'success',
  conversationId: REFUND_ID,
  paymentId: '22483975',
  price: Number(price),
  currency: 'TRY',
  signature: sign('22483975', price.replace(/\.?0+$/, ''), 'TRY', REFUND_ID),
  ...extra,
});
const reference = `refund:22483975:${REFUND_ID}`;

describe('refund', () => {
  it('retrieves the payment by token, then refunds by amount with refund v2', async () => {
    const t = bound([{ body: retrieved() }, { body: refunded() }]);
    expect(await t.provider.refund(input())).toEqual({ kind: 'succeeded', reference });
    expect(t.seen.map((call) => new URL(call.url).pathname)).toEqual([
      '/payment/iyzipos/checkoutform/auth/ecom/detail',
      '/v2/payment/refund',
    ]);
    expect(JSON.parse(t.seen[1]?.body ?? '')).toEqual({
      locale: 'tr',
      conversationId: REFUND_ID,
      paymentId: '22483975',
      price: '123.45',
      currency: 'TRY',
    });
    // A partial refund, signature absent.
    const partial = bound([
      { body: retrieved() },
      { body: refunded('10.00', { price: 10, signature: undefined }) },
    ]);
    expect(await partial.provider.refund(input(1000))).toEqual({ kind: 'succeeded', reference });
  });

  it('answers unknown for a refund answer it cannot trust', async () => {
    for (const body of [
      refunded('123.45', { signature: 'f'.repeat(64) }),
      refunded('123.45', { paymentId: '1' }),
      refunded('123.45', { price: 1 }),
      refunded('123.45', { conversationId: 'other' }),
    ])
      expect(await bound([{ body: retrieved() }, { body }]).provider.refund(input())).toEqual({
        kind: 'unknown',
        reason: 'malformed',
      });
  });

  it('cancels instead on "end of day required" for the whole paid amount', async () => {
    const t = bound([
      { body: retrieved() },
      { status: 400, body: failure('10223') },
      { body: { status: 'success', paymentId: '22483975', conversationId: REFUND_ID } },
    ]);
    expect(await t.provider.refund(input())).toEqual({ kind: 'succeeded', reference });
    expect(new URL(t.seen[2]?.url ?? '').pathname).toBe('/payment/cancel');
    expect(JSON.parse(t.seen[2]?.body ?? '')).toEqual({
      locale: 'tr',
      conversationId: REFUND_ID,
      paymentId: '22483975',
    });
    const refusedCancel = bound([
      { body: retrieved() },
      { body: failure('10223') },
      { body: failure('5086') },
    ]);
    expect(await refusedCancel.provider.refund(input())).toEqual({
      kind: 'failed',
      code: 'IYZICO_5086',
    });
    const lostCancel = bound([{ body: retrieved() }, { body: failure('10223') }, 'timeout']);
    expect(await lostCancel.provider.refund(input())).toEqual({
      kind: 'unknown',
      reason: 'timeout',
    });
  });

  it('fails a partial refund on "end of day required" (no partial cancel exists)', async () => {
    const t = bound([{ body: retrieved() }, { body: failure('10223') }]);
    expect(await t.provider.refund(input(1000))).toEqual({ kind: 'failed', code: 'IYZICO_10223' });
    expect(t.seen).toHaveLength(2);
    expect(
      await bound([{ body: retrieved() }, { body: failure('10245') }]).provider.refund(input()),
    ).toEqual({ kind: 'failed', code: 'IYZICO_10245' });
  });

  it('is unknown when the refund may have happened, never repeated', async () => {
    for (const answer of ['timeout', 'reset', { status: 502, body: 'x' }, { body: 'x' }] as const) {
      const t = bound([{ body: retrieved() }, answer]);
      expect((await t.provider.refund(input())).kind).toBe('unknown');
      expect(t.seen).toHaveLength(2);
    }
    // Refused connection: the refund never left.
    expect(await bound([{ body: retrieved() }, 'refused']).provider.refund(input())).toEqual({
      kind: 'not_sent',
      reason: 'network',
    });
  });

  it('gives the refund back unsent when the payment cannot be read first', async () => {
    for (const answer of [
      'timeout',
      'refused',
      { body: failure('5087') },
      { body: retrieved({ paymentStatus: 'INIT_THREEDS' }) },
      { body: retrieved({ signature: 'f'.repeat(64) }) },
    ] as const) {
      const t = bound([answer]);
      expect((await t.provider.refund(input())).kind).toBe('not_sent');
      expect(t.seen).toHaveLength(1);
    }
  });

  it('without a reference: reporting if on, otherwise not sent', async () => {
    const noRef = { ...input(), payment: { orderCode: ORDER, reference: null } };
    const off = bound([]);
    expect(await off.provider.refund(noRef)).toEqual({ kind: 'not_sent', reason: 'unavailable' });
    expect(off.seen).toHaveLength(0);
    const on = bound([{ body: details() }, { body: refunded() }], { reporting: true });
    expect(await on.provider.refund(noRef)).toEqual({ kind: 'succeeded', reference });
    expect(new URL(on.seen[0]?.url ?? '').pathname).toBe('/v2/reporting/payment/details');
  });
});

function details(
  payments: Record<string, unknown>[] = [
    {
      paymentId: '22483975',
      paymentStatus: 1,
      price: 123.45,
      paidPrice: 123.45,
      currency: 'TRY',
      paymentConversationId: ORDER,
      createdDate: '2026-12-15 14:30:00',
      itemTransactions: [{ paymentTransactionId: '1', refunds: [] }],
      cancels: [],
    },
  ],
) {
  return { status: 'success', payments };
}

describe('reporting on and off', () => {
  it('claims refund lookups and never the list', () => {
    expect(bound([]).adapter.capabilities).toMatchObject({ refundLookup: false, list: false });
    expect(bound([], { reporting: true }).adapter.capabilities).toMatchObject({
      refundLookup: true,
      list: false,
      fetch: true,
    });
  });

  it('fetches without a reference only through reporting', async () => {
    const ref = { orderCode: ORDER, reference: null };
    const off = bound([]);
    expect(await off.provider.fetch(ref)).toEqual({ kind: 'unknown', reason: 'unavailable' });
    expect(off.seen).toHaveLength(0);
    const on = (body: object) => bound([{ body }], { reporting: true }).provider.fetch(ref);
    expect(await on(details([]))).toEqual({ kind: 'not_found' });
    // A capture known only from reporting carries iyzico's paymentId, not the form's token the
    // port's reference must be: unknown (G4a-fix F; iyzico-refund-rules.test.ts).
    expect(await on(details())).toEqual({ kind: 'unknown', reason: 'unavailable' });
    for (const status of [2, 3])
      expect(
        await on(details([{ ...details().payments[0], paymentStatus: status }])),
      ).toMatchObject({ state: 'PENDING' });
    expect(
      await on(details([{ ...details().payments[0], paymentConversationId: 'ORD-2' }])),
    ).toEqual({ kind: 'unknown', reason: 'malformed' });
    expect(await on(failure('1'))).toEqual({ kind: 'unknown', reason: 'malformed' });
  });

  it('looks a refund up by our refund id', async () => {
    const ref = { refundId: REFUND_ID, reference: null, payment };
    const off = bound([]);
    expect(await off.provider.fetchRefund(ref)).toEqual({ kind: 'unknown', reason: 'unavailable' });
    const withRefund = (status: string, list: 'refunds' | 'cancels') => {
      const base = details().payments[0] ?? {};
      const entry =
        list === 'refunds'
          ? { refundConversationId: REFUND_ID, refundStatus: status, refundPrice: 10 }
          : { cancelConversationId: REFUND_ID, refundStatus: status, refundPrice: 123.45 };
      return details([
        list === 'refunds'
          ? { ...base, itemTransactions: [{ paymentTransactionId: '1', refunds: [entry] }] }
          : { ...base, cancels: [entry] },
      ]);
    };
    const ask = (body: object) => bound([{ body }], { reporting: true }).provider.fetchRefund(ref);
    expect(await ask(withRefund('SUCCESS', 'refunds'))).toEqual({
      kind: 'succeeded',
      reference,
      refundId: REFUND_ID,
    });
    expect(await ask(withRefund('success', 'cancels'))).toMatchObject({ kind: 'succeeded' });
    expect(await ask(withRefund('FAILURE', 'refunds'))).toEqual({ kind: 'pending' });
    expect(await ask(withRefund('WAITING', 'cancels'))).toEqual({ kind: 'pending' });
    expect(await ask(details())).toEqual({ kind: 'not_found' });
    const base = details().payments[0] ?? {};
    const unreadable = { refundStatus: 'SUCCESS' };
    const readable = { refundConversationId: REFUND_ID, refundStatus: 'SUCCESS', refundPrice: 10 };
    expect(
      await ask(
        details([
          { ...base, itemTransactions: [{ paymentTransactionId: '1', refunds: [unreadable] }] },
        ]),
      ),
    ).toEqual({ kind: 'unknown', reason: 'malformed' });
    expect(
      await ask(
        details([{ ...base, cancels: [{ cancelConversationId: 7, refundStatus: 'SUCCESS' }] }]),
      ),
    ).toEqual({ kind: 'unknown', reason: 'malformed' });
    expect(
      await ask(
        details([
          {
            ...base,
            itemTransactions: [{ paymentTransactionId: '1', refunds: [unreadable, readable] }],
          },
        ]),
      ),
    ).toMatchObject({ kind: 'succeeded' });
    expect(await ask(details([]))).toEqual({ kind: 'unknown', reason: 'malformed' });
    expect(await bound(['timeout'], { reporting: true }).provider.fetchRefund(ref)).toEqual({
      kind: 'unknown',
      reason: 'timeout',
    });
  });

  const row = (extra: Record<string, unknown> = {}) => ({
    transactionType: 'PAYMENT',
    transactionDate: '2026-12-15 10:00:00',
    transactionStatus: 1,
    paymentId: '22483975',
    conversationId: ORDER,
    price: 123.45,
    paidPrice: 123.45,
    transactionCurrency: 'TRY',
    ...extra,
  });
  const page = (transactions: object[], currentPage: number, totalPageCount: number) => ({
    status: 'success',
    transactions,
    currentPage,
    totalPageCount,
  });
  const window = { from: new Date('2026-12-15T05:00:00Z'), to: new Date('2026-12-15T20:00:00Z') };

  it('lists every page of every Istanbul day the window touches', async () => {
    // 05:00Z is 08:00 in Istanbul, 20:00Z is 23:00: one day; 22:00Z would be the next.
    expect(istanbulDays(window)).toEqual(['2026-12-15']);
    expect(istanbulDays({ ...window, to: new Date('2026-12-15T22:00:00Z') })).toEqual([
      '2026-12-15',
      '2026-12-16',
    ]);
    const t = bound(
      [
        { body: page([row()], 1, 2) },
        {
          body: page(
            [
              row({ transactionType: 'REFUND', conversationId: REFUND_ID, price: 10 }),
              row({ transactionDate: '2026-12-14 10:00:00' }),
            ],
            2,
            2,
          ),
        },
      ],
      { reporting: true },
    );
    expect(await t.provider.list(window)).toEqual({
      kind: 'list',
      items: [
        {
          kind: 'payment',
          state: 'CAPTURED',
          reference: '22483975',
          orderCode: ORDER,
          amountMinor: 12345,
          currency: 'TRY',
          at: new Date('2026-12-15T07:00:00Z'),
        },
        {
          kind: 'refund',
          refundId: REFUND_ID,
          reference,
          paymentReference: '22483975',
          state: 'SUCCEEDED',
          amountMinor: 1000,
          currency: 'TRY',
          at: new Date('2026-12-15T07:00:00Z'),
        },
      ],
    });
    expect(t.seen.map((call) => new URL(call.url).search)).toEqual([
      '?transactionDate=2026-12-15&page=1',
      '?transactionDate=2026-12-15&page=2',
    ]);
  });

  it('is unknown when any page fails, off, or too long', async () => {
    expect(await bound([]).provider.list(window)).toEqual({
      kind: 'unknown',
      reason: 'unavailable',
    });
    expect(
      await bound([{ body: page([row()], 1, 2) }, 'timeout'], { reporting: true }).provider.list(
        window,
      ),
    ).toEqual({ kind: 'unknown', reason: 'timeout' });
    expect(
      await bound([{ body: page([{ nope: 1 }], 1, 1) }], { reporting: true }).provider.list(window),
    ).toEqual({ kind: 'unknown', reason: 'malformed' });
    const many = Array.from({ length: 200 }, (_, i) => ({ body: page([], i + 1, 500) }));
    const long = bound(many, { reporting: true });
    expect(await long.provider.list(window)).toEqual({ kind: 'unknown', reason: 'too_large' });
    expect(long.seen).toHaveLength(200);
  });
});

describe('reporting values seen in the test account', () => {
  it('a refund status: number 1, "1" and SUCCESS succeed, the rest stay pending', () => {
    const number = parseIyzicoJson('{"s":1}')?.s;
    expect(reportedRefundState(number)).toBe('succeeded');
    expect(reportedRefundState('1')).toBe('succeeded');
    expect(reportedRefundState('SUCCESS')).toBe('succeeded');
    expect(reportedRefundState('success')).toBe('succeeded');
    for (const other of [
      parseIyzicoJson('{"s":0}')?.s,
      parseIyzicoJson('{"s":2}')?.s,
      '0',
      'FAILURE',
      null,
      undefined,
    ])
      expect(reportedRefundState(other)).toBe('pending');
  });

  it('a date: both forms are read as Turkey local time, even with a Z', () => {
    const expected = new Date('2026-12-15T20:51:26+03:00');
    expect(istanbulTime('2026-12-15 20:51:26')).toEqual(expected);
    expect(istanbulTime('2026-12-15T20:51:26Z')).toEqual(expected);
    expect(istanbulTime('not a date')).toBeNull();
  });
});
