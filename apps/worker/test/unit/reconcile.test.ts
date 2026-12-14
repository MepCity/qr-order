import type { ProviderTransaction } from '@qr/payments/service';
import { describe, expect, it } from 'vitest';
import type { StepContext } from '../../src/payments/context.js';
import type { ClaimedReconciliation, FindingInput, WindowRow } from '../../src/payments/db.js';
import { RECONCILE_PENDING_DEFER_MAX_MS, reconcile } from '../../src/payments/reconcile.js';

interface HarnessOptions {
  readonly ours: readonly WindowRow[];
  readonly theirs: readonly ProviderTransaction[];
  readonly dedupeStore?: Set<string>;
  readonly now?: Date;
}

/** 10 hours after 2026-12-13 ended (2026-12-14T00:00:00Z): within the 24h deferral bound. */
const WITHIN_24H = new Date('2026-12-14T10:00:00Z');
/** 25 hours after 2026-12-13 ended: past the 24h deferral bound. */
const AFTER_24H = new Date('2026-12-15T01:00:00Z');

function makeHarness({
  ours,
  theirs,
  dedupeStore = new Set<string>(),
  now = WITHIN_24H,
}: HarnessOptions) {
  const findings: FindingInput[] = [];
  let marked = false;
  const claimed: ClaimedReconciliation = {
    tenant_id: 'tenant-1',
    account_id: 'acct-1',
    provider: 'SIMULATOR',
    account_mode: 'TEST',
    credential: null,
    key_version: 1,
    credential_version: 1,
    day: '2026-12-13',
    claim_token: 'claim-1',
    lease_ms: 90_000,
  };
  const ctx = {
    now: () => now,
    monotonic: () => 0,
    log: () => undefined,
    accounts: {
      bind: () => ({
        ok: true as const,
        adapter: { capabilities: { list: true } },
        provider: {
          worstCaseMs: () => 100,
          list: () => Promise.resolve({ kind: 'list' as const, items: theirs }),
        },
      }),
    },
    db: {
      claimReconciliation: () => Promise.resolve([claimed]),
      reconcileWindow: () => Promise.resolve(ours),
      recordFinding: (input: FindingInput) => {
        if (dedupeStore.has(input.dedupe)) return Promise.resolve(false);
        dedupeStore.add(input.dedupe);
        findings.push(input);
        return Promise.resolve(true);
      },
      markReconciled: () => {
        marked = true;
        return Promise.resolve('RECONCILED');
      },
    },
  } as unknown as StepContext;
  return {
    ctx,
    findings,
    get marked() {
      return marked;
    },
  };
}

const AT = new Date('2026-12-13T10:00:00Z');

describe('daily reconciliation (F-2)', () => {
  // All 14 audit scenarios from qr-mutabakat-kontrol.mjs (payment & refund × 7 cases).
  for (const kind of ['payment', 'refund'] as const) {
    const success = kind === 'payment' ? 'CAPTURED' : 'SUCCEEDED';
    const baseRow = (overrides: Partial<WindowRow> = {}): WindowRow => ({
      kind: kind === 'payment' ? 'PAYMENT' : 'REFUND',
      id: 'local-1',
      state: success,
      amount_minor: '18000',
      currency: 'TRY',
      order_code: 'order1',
      provider_ref: 'ref1',
      ...overrides,
    });
    const baseItem = (
      overrides: Partial<{
        reference: string;
        state: 'CAPTURED' | 'SUCCEEDED' | 'FAILED' | 'PENDING';
        amountMinor: number;
        currency: string;
      }> = {},
    ): ProviderTransaction =>
      kind === 'payment'
        ? {
            kind: 'payment',
            reference: overrides.reference ?? 'ref1',
            orderCode: 'order1',
            state: (overrides.state ?? 'CAPTURED') as 'CAPTURED' | 'FAILED' | 'PENDING',
            amountMinor: overrides.amountMinor ?? 18000,
            currency: overrides.currency ?? 'TRY',
            at: AT,
          }
        : {
            kind: 'refund',
            refundId: 'local-1',
            reference: overrides.reference ?? 'ref1',
            paymentReference: 'pay1',
            state: (overrides.state ?? 'SUCCEEDED') as 'SUCCEEDED' | 'FAILED' | 'PENDING',
            amountMinor: overrides.amountMinor ?? 18000,
            currency: overrides.currency ?? 'TRY',
            at: AT,
          };

    it(`${kind}: equal marks reconciled with zero findings`, async () => {
      const h = makeHarness({ ours: [baseRow()], theirs: [baseItem()] });
      await reconcile(h.ctx, 90);
      expect(h.marked).toBe(true);
      expect(h.findings).toEqual([]);
    });

    it(`${kind}: localFailed + provider succeeded records STATE_MISMATCH`, async () => {
      const h = makeHarness({
        ours: [baseRow({ state: 'FAILED' })],
        theirs: [baseItem()],
      });
      await reconcile(h.ctx, 90);
      expect(h.findings.map((f) => f.kind)).toEqual(['STATE_MISMATCH']);
      expect(h.findings[0]?.details).toMatchObject({ ourState: 'FAILED', theirState: success });
    });

    it(`${kind}: local succeeded + providerFailed records STATE_MISMATCH`, async () => {
      const h = makeHarness({
        ours: [baseRow()],
        theirs: [baseItem({ state: 'FAILED' })],
      });
      await reconcile(h.ctx, 90);
      expect(h.findings.map((f) => f.kind)).toEqual(['STATE_MISMATCH']);
      expect(h.findings[0]?.details).toMatchObject({ ourState: success, theirState: 'FAILED' });
    });

    it(`${kind}: amount difference records AMOUNT_MISMATCH`, async () => {
      const h = makeHarness({
        ours: [baseRow()],
        theirs: [baseItem({ amountMinor: 17900 })],
      });
      await reconcile(h.ctx, 90);
      expect(h.findings.map((f) => f.kind)).toEqual(['AMOUNT_MISMATCH']);
      expect(h.findings[0]?.details).toMatchObject({
        ourAmountMinor: 18000,
        theirAmountMinor: 17900,
      });
    });

    it(`${kind}: currency difference records CURRENCY_MISMATCH`, async () => {
      const h = makeHarness({
        ours: [baseRow()],
        theirs: [baseItem({ currency: 'EUR' })],
      });
      await reconcile(h.ctx, 90);
      expect(h.findings.map((f) => f.kind)).toEqual(['CURRENCY_MISMATCH']);
      expect(h.findings[0]?.details).toMatchObject({ currency: 'TRY', theirCurrency: 'EUR' });
    });

    it(`${kind}: missing on provider records MISSING_PROVIDER`, async () => {
      const h = makeHarness({ ours: [baseRow()], theirs: [] });
      await reconcile(h.ctx, 90);
      expect(h.findings.map((f) => f.kind)).toEqual(['MISSING_PROVIDER']);
    });

    it(`${kind}: two distinct successful provider refs for same local id records DUPLICATE_PROVIDER_REF`, async () => {
      const h = makeHarness({
        ours: [baseRow()],
        theirs: [baseItem({ reference: 'ref1' }), baseItem({ reference: 'ref2' })],
      });
      await reconcile(h.ctx, 90);
      expect(h.findings.map((f) => f.kind)).toEqual(['DUPLICATE_PROVIDER_REF']);
      expect(h.findings[0]?.details).toMatchObject({ count: 2 });
    });

    it(`${kind}: identical repeated provider reference is not treated as DUPLICATE_PROVIDER_REF`, async () => {
      const h = makeHarness({
        ours: [baseRow()],
        theirs: [baseItem({ reference: 'ref1' }), baseItem({ reference: 'ref1' })],
      });
      await reconcile(h.ctx, 90);
      expect(h.marked).toBe(true);
      expect(h.findings).toEqual([]);
    });

    it(`${kind}: transient PENDING provider state defers marking reconciled without premature finding`, async () => {
      const h = makeHarness({
        ours: [baseRow()],
        theirs: [baseItem({ state: 'PENDING' })],
      });
      const res = await reconcile(h.ctx, 90);
      expect(h.marked).toBe(false);
      expect(h.findings).toEqual([]);
      expect(res.skipped).toBe(1);
    });
  }

  it('re-running a day is idempotent per subject+kind and never duplicates findings', async () => {
    const dedupeStore = new Set<string>();
    const ours: WindowRow[] = [
      {
        kind: 'PAYMENT',
        id: 'pay-1',
        state: 'CAPTURED',
        amount_minor: '18000',
        currency: 'TRY',
        order_code: 'order1',
        provider_ref: 'ref1',
      },
      {
        kind: 'REFUND',
        id: 'ref-local-1',
        state: 'SUCCEEDED',
        amount_minor: '5000',
        currency: 'TRY',
        order_code: 'order1',
        provider_ref: 'rref1',
      },
    ];
    const theirs: ProviderTransaction[] = [
      {
        kind: 'payment',
        reference: 'ref1',
        orderCode: 'order1',
        state: 'CAPTURED',
        amountMinor: 17900,
        currency: 'EUR',
        at: AT,
      },
      {
        kind: 'refund',
        refundId: 'ref-local-1',
        reference: 'rref1',
        paymentReference: 'ref1',
        state: 'FAILED',
        amountMinor: 5000,
        currency: 'TRY',
        at: AT,
      },
    ];
    const first = makeHarness({ ours, theirs, dedupeStore });
    const r1 = await reconcile(first.ctx, 90);
    expect(r1.findings).toBe(3);
    expect(first.findings.map((f) => f.kind).sort()).toEqual([
      'AMOUNT_MISMATCH',
      'CURRENCY_MISMATCH',
      'STATE_MISMATCH',
    ]);

    const second = makeHarness({ ours, theirs, dedupeStore });
    const r2 = await reconcile(second.ctx, 90);
    expect(r2.findings).toBe(0);
    expect(second.findings).toEqual([]);
  });

  it('records MISSING_LOCAL for unknown successful provider payments and refunds', async () => {
    const h = makeHarness({
      ours: [],
      theirs: [
        {
          kind: 'payment',
          reference: 'ext-pay',
          orderCode: 'ext-order',
          state: 'CAPTURED',
          amountMinor: 10000,
          currency: 'TRY',
          at: AT,
        },
        {
          kind: 'refund',
          refundId: 'ext-ref-id',
          reference: 'ext-ref',
          paymentReference: 'ext-pay',
          state: 'SUCCEEDED',
          amountMinor: 5000,
          currency: 'TRY',
          at: AT,
        },
      ],
    });
    await reconcile(h.ctx, 90);
    expect(h.findings.map((f) => f.kind)).toEqual(['MISSING_LOCAL', 'MISSING_LOCAL']);
  });
});

describe('bounded PENDING deferral (Y-1), reference conflicts (O-1) and missing provider data (L-2)', () => {
  it('Y-1: bounds PENDING deferral at 24h after day end, then writes idempotent PROVIDER_PENDING_STALE and marks reconciled', async () => {
    expect(RECONCILE_PENDING_DEFER_MAX_MS).toBe(24 * 3_600_000);
    const localPayment: WindowRow = {
      kind: 'PAYMENT',
      id: 'pay-pending',
      state: 'PENDING',
      amount_minor: '12000',
      currency: 'TRY',
      order_code: 'order-pend',
      provider_ref: 'ref-pend',
    };
    const pendingItems: ProviderTransaction[] = [
      {
        kind: 'payment',
        reference: 'ref-pend',
        orderCode: 'order-pend',
        state: 'PENDING',
        amountMinor: 12000,
        currency: 'TRY',
        at: AT,
      },
      {
        kind: 'payment',
        reference: 'ext-pend',
        orderCode: 'ext-order',
        state: 'PENDING',
        amountMinor: 5000,
        currency: 'TRY',
        at: AT,
      },
      {
        kind: 'refund',
        refundId: 'ext-ref-pend',
        reference: 'rref-pend',
        paymentReference: 'ext-pend',
        state: 'PENDING',
        amountMinor: 3000,
        currency: 'TRY',
        at: AT,
      },
    ];

    // Within 24h of day end: deferred, no findings, day not marked reconciled.
    const within = makeHarness({
      ours: [localPayment],
      theirs: pendingItems,
      now: WITHIN_24H,
    });
    const rWithin = await reconcile(within.ctx, 90);
    expect(within.marked).toBe(false);
    expect(within.findings).toEqual([]);
    expect(rWithin.skipped).toBe(1);

    // At exactly 24h after day end: still within bound (must be > 24h).
    const exact = makeHarness({
      ours: [localPayment],
      theirs: pendingItems,
      now: new Date('2026-12-15T00:00:00Z'),
    });
    await reconcile(exact.ctx, 90);
    expect(exact.marked).toBe(false);
    expect(exact.findings).toEqual([]);

    // Past 24h after day end: PROVIDER_PENDING_STALE written for each PENDING record and day marked reconciled.
    const dedupeStore = new Set<string>();
    const after = makeHarness({
      ours: [localPayment],
      theirs: pendingItems,
      dedupeStore,
      now: AFTER_24H,
    });
    const rAfter = await reconcile(after.ctx, 90);
    expect(after.marked).toBe(true);
    expect(rAfter.accounts).toBe(1);
    expect(rAfter.findings).toBe(3);
    expect(after.findings.map((f) => [f.kind, f.reference, f.paymentId])).toEqual([
      ['PROVIDER_PENDING_STALE', 'ext-pend', null],
      ['PROVIDER_PENDING_STALE', 'rref-pend', null],
      ['PROVIDER_PENDING_STALE', 'ref-pend', 'pay-pending'],
    ]);

    // Replay with the same records produces no duplicate findings.
    const replay = makeHarness({
      ours: [localPayment],
      theirs: pendingItems,
      dedupeStore,
      now: AFTER_24H,
    });
    const rReplay = await reconcile(replay.ctx, 90);
    expect(replay.marked).toBe(true);
    expect(rReplay.findings).toBe(0);
    expect(replay.findings).toEqual([]);
  });

  it('O-1: records idempotent REFERENCE_CONFLICT when local provider_ref is FAILED and another reference is CAPTURED', async () => {
    const dedupeStore = new Set<string>();
    const ours: WindowRow[] = [
      {
        kind: 'PAYMENT',
        id: 'pay-conflict-1',
        state: 'CAPTURED',
        amount_minor: '18000',
        currency: 'TRY',
        order_code: 'order1',
        provider_ref: 'ref1',
      },
    ];
    const theirs: ProviderTransaction[] = [
      {
        kind: 'payment',
        reference: 'ref1',
        orderCode: 'order1',
        state: 'FAILED',
        amountMinor: 18000,
        currency: 'TRY',
        at: AT,
      },
      {
        kind: 'payment',
        reference: 'ref2',
        orderCode: 'order1',
        state: 'CAPTURED',
        amountMinor: 18000,
        currency: 'TRY',
        at: AT,
      },
    ];
    const first = makeHarness({ ours, theirs, dedupeStore });
    await reconcile(first.ctx, 90);
    expect(first.marked).toBe(true);
    expect(first.findings.map((f) => [f.kind, f.reference, f.paymentId])).toEqual([
      ['REFERENCE_CONFLICT', 'ref2', 'pay-conflict-1'],
    ]);

    const second = makeHarness({ ours, theirs, dedupeStore });
    await reconcile(second.ctx, 90);
    expect(second.findings).toEqual([]);
  });

  it('O-1: records REFERENCE_CONFLICT when provider has only another reference CAPTURED for the same order code', async () => {
    const ours: WindowRow[] = [
      {
        kind: 'PAYMENT',
        id: 'pay-conflict-2',
        state: 'CAPTURED',
        amount_minor: '18000',
        currency: 'TRY',
        order_code: 'order2',
        provider_ref: 'ref1',
      },
    ];
    const theirs: ProviderTransaction[] = [
      {
        kind: 'payment',
        reference: 'ref2',
        orderCode: 'order2',
        state: 'CAPTURED',
        amountMinor: 18000,
        currency: 'TRY',
        at: AT,
      },
    ];
    const h = makeHarness({ ours, theirs });
    await reconcile(h.ctx, 90);
    expect(h.marked).toBe(true);
    expect(h.findings.map((f) => [f.kind, f.reference, f.paymentId])).toEqual([
      ['REFERENCE_CONFLICT', 'ref2', 'pay-conflict-2'],
    ]);
  });

  it('L-2: records idempotent PROVIDER_DATA_MISSING when captured payment or succeeded refund lacks amountMinor or currency', async () => {
    const dedupeStore = new Set<string>();
    const ours: WindowRow[] = [
      {
        kind: 'PAYMENT',
        id: 'pay-no-amt',
        state: 'CAPTURED',
        amount_minor: '18000',
        currency: 'TRY',
        order_code: 'order-no-amt',
        provider_ref: 'ref-no-amt',
      },
      {
        kind: 'PAYMENT',
        id: 'pay-no-cur',
        state: 'CAPTURED',
        amount_minor: '18000',
        currency: 'TRY',
        order_code: 'order-no-cur',
        provider_ref: 'ref-no-cur',
      },
      {
        kind: 'REFUND',
        id: 'ref-no-data',
        state: 'SUCCEEDED',
        amount_minor: '5000',
        currency: 'TRY',
        order_code: 'order-no-amt',
        provider_ref: 'rref-no-data',
      },
    ];
    const theirs: ProviderTransaction[] = [
      {
        kind: 'payment',
        reference: 'ref-no-amt',
        orderCode: 'order-no-amt',
        state: 'CAPTURED',
        currency: 'TRY',
        at: AT,
      },
      {
        kind: 'payment',
        reference: 'ref-no-cur',
        orderCode: 'order-no-cur',
        state: 'CAPTURED',
        amountMinor: 18000,
        at: AT,
      },
      {
        kind: 'refund',
        refundId: 'ref-no-data',
        reference: 'rref-no-data',
        paymentReference: 'ref-no-amt',
        state: 'SUCCEEDED',
        amountMinor: undefined as unknown as number,
        currency: '',
        at: AT,
      },
    ];
    const first = makeHarness({ ours, theirs, dedupeStore });
    await reconcile(first.ctx, 90);
    expect(first.marked).toBe(true);
    expect(first.findings.map((f) => [f.kind, f.paymentId, f.refundId, f.details?.reason])).toEqual(
      [
        ['PROVIDER_DATA_MISSING', 'pay-no-amt', null, 'AMOUNT'],
        ['PROVIDER_DATA_MISSING', 'pay-no-cur', null, 'CURRENCY'],
        ['PROVIDER_DATA_MISSING', null, 'ref-no-data', 'AMOUNT_AND_CURRENCY'],
      ],
    );

    const replay = makeHarness({ ours, theirs, dedupeStore });
    await reconcile(replay.ctx, 90);
    expect(replay.findings).toEqual([]);
  });
});
