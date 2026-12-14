import { describe, expect, it } from 'vitest';
import { decimalSeparator } from '../i18n/format';
import { ApiError } from './cart';
import type { GuestBillDto, GuestBillRoundDto } from './guestPayApi';
import {
  checkCustomAmount,
  minorToPayInput,
  payRequestFor,
  reconcileBillChoice,
  roundPayRequest,
  splitShareMinor,
} from './payAmounts';
import { isAmountRefusal, mapGuestPaymentError } from './payLogic';
import { enPay } from '../i18n/en-pay';
import { trPay } from '../i18n/tr-pay';
import { waitingBodyKey } from './payPhaseText';
import { parsePaymentRedirect, paymentPhase, providerUrlAllowed } from './payNavigation';
import { dropUnsavedAttemptWithoutOpenPayment, findOpenBillPayment } from './payStart';
import {
  clearPayAttempt,
  readPayAttempt,
  samePayIntent,
  savePayAttempt,
  type StoredPayAttempt,
} from './payStorage';

function round(over: Partial<GuestBillRoundDto> = {}): GuestBillRoundDto {
  return {
    roundId: 'r1',
    number: 1,
    state: 'ACCEPTED',
    totalMinor: 18000,
    payableMinor: 18000,
    availableMinor: 18000,
    refundedMinor: 0,
    ...over,
  };
}

function bill(over: Partial<GuestBillDto> = {}): GuestBillDto {
  return {
    currency: 'TRY',
    online: true,
    buyerFields: [],
    minAmountMinor: 1000,
    own: [round()],
    ownPayableMinor: 18000,
    othersPayableMinor: 6000,
    tablePayableMinor: 24000,
    heldMinor: 0,
    ownAvailableMinor: 18000,
    tableAvailableMinor: 24000,
    customMinMinor: 1000,
    customMaxMinor: 24000,
    payments: [],
    ...over,
  };
}

describe('pay choices use the available amounts the API gives', () => {
  it('sends the shown amount for every choice, with exact for own and table', () => {
    const b = bill();
    expect(payRequestFor('own', b, null)).toEqual({
      scope: 'OWN',
      amountMinor: 18000,
      exact: true,
    });
    expect(payRequestFor('table', b, null)).toEqual({
      scope: 'TABLE',
      amountMinor: 24000,
      exact: true,
    });
    expect(payRequestFor('custom', b, 12050)).toEqual({ scope: 'TABLE', amountMinor: 12050 });
    expect(payRequestFor('custom', b, null)).toBeNull();
    expect(payRequestFor('custom', b, 999)).toBeNull();
    expect(payRequestFor('custom', b, 24001)).toBeNull();
  });

  it('two guests, one payment in progress: only what is not held is offered', () => {
    // The other guest pays 6000 of the table: payable stays 24000, available drops to 18000.
    const b = bill({
      heldMinor: 6000,
      tableAvailableMinor: 18000,
      customMaxMinor: 18000,
      ownAvailableMinor: 18000,
    });
    expect(payRequestFor('table', b, null)?.amountMinor).toBe(18000);
    expect(payRequestFor('own', b, null)?.amountMinor).toBe(18000);
    expect(payRequestFor('custom', b, 18001)).toBeNull();
    expect(splitShareMinor(b, 2)).toBe(9000);
  });

  it('this guest paying their own rounds leaves nothing of theirs to offer', () => {
    const b = bill({ ownAvailableMinor: 0, tableAvailableMinor: 6000, customMaxMinor: 6000 });
    expect(payRequestFor('own', b, null)).toBeNull();
    expect(payRequestFor('table', b, null)).toEqual({
      scope: 'TABLE',
      amountMinor: 6000,
      exact: true,
    });
  });

  it('everything held: no choice can be paid', () => {
    const b = bill({
      heldMinor: 24000,
      ownAvailableMinor: 0,
      tableAvailableMinor: 0,
      customMinMinor: 0,
      customMaxMinor: 0,
    });
    for (const choice of ['own', 'table', 'custom'] as const) {
      expect(payRequestFor(choice, b, 1000)).toBeNull();
    }
    expect(checkCustomAmount('10', b)).toEqual({ ok: false, errorKey: 'pay.error.amountRange' });
  });

  it('a round accepted after the sheet opened changes the amount sent, never silently', () => {
    const before = bill();
    const after = bill({
      own: [round(), round({ roundId: 'r2', number: 2, totalMinor: 5000 })],
      ownAvailableMinor: 23000,
      tableAvailableMinor: 29000,
      customMaxMinor: 29000,
    });
    expect(payRequestFor('own', before, null)?.amountMinor).toBe(18000);
    expect(payRequestFor('own', after, null)?.amountMinor).toBe(23000);
    // A start sent with the old amount is refused by the server; the guest is asked again.
    const refusal = new ApiError(409, 'AMOUNT_CHANGED');
    expect(isAmountRefusal(refusal)).toBe(true);
    expect(mapGuestPaymentError(refusal)).toEqual({ key: 'pay.error.amountChanged' });
    expect(isAmountRefusal(new ApiError(422, 'AMOUNT_OUT_OF_RANGE'))).toBe(true);
    expect(isAmountRefusal(new ApiError(409, 'NOTHING_DUE'))).toBe(true);
    expect(isAmountRefusal(new ApiError(409, 'PAYMENT_IN_PROGRESS'))).toBe(false);
  });

  it('pays a prepaid round with exactly its available amount', () => {
    expect(roundPayRequest(round({ availableMinor: 15000 }))).toEqual({
      scope: 'ROUND',
      roundId: 'r1',
      amountMinor: 15000,
      exact: true,
    });
    expect(roundPayRequest(round({ availableMinor: 0 }))).toBeNull();
  });
});

describe('typed custom amount', () => {
  it('accepts a decimal comma or dot and checks the bill bounds', () => {
    const b = bill();
    expect(checkCustomAmount('120,5', b)).toEqual({ ok: true, minor: 12050 });
    expect(checkCustomAmount('120.50', b)).toEqual({ ok: true, minor: 12050 });
    expect(checkCustomAmount(' 10 ', b)).toEqual({ ok: true, minor: 1000 });
    expect(checkCustomAmount('240', b)).toEqual({ ok: true, minor: 24000 });
    expect(checkCustomAmount('9,99', b)).toEqual({ ok: false, errorKey: 'pay.error.amountRange' });
    expect(checkCustomAmount('240,01', b)).toEqual({
      ok: false,
      errorKey: 'pay.error.amountRange',
    });
    expect(checkCustomAmount('1.200,50', b)).toEqual({ ok: false, errorKey: 'bill.customInvalid' });
    expect(checkCustomAmount('abc', b)).toEqual({ ok: false, errorKey: 'bill.customInvalid' });
    expect(checkCustomAmount('', b)).toEqual({ ok: false, errorKey: 'bill.customInvalid' });
  });

  it('accepts the whole rest below the minimum when the API lowers the minimum to it', () => {
    const b = bill({ tableAvailableMinor: 500, customMinMinor: 500, customMaxMinor: 500 });
    expect(checkCustomAmount('5', b)).toEqual({ ok: true, minor: 500 });
    expect(checkCustomAmount('4', b)).toEqual({ ok: false, errorKey: 'pay.error.amountRange' });
  });

  it('formats in the guest language and splits by the custom bounds', () => {
    expect(decimalSeparator('tr')).toBe(',');
    expect(decimalSeparator('en')).toBe('.');
    expect(minorToPayInput(12050, 'TRY', ',')).toBe('120,50');
    expect(minorToPayInput(12000, 'TRY', ',')).toBe('120');
    expect(minorToPayInput(1205, 'JPY', ',')).toBe('1205');
    expect(splitShareMinor(bill(), 3)).toBe(8000);
    expect(splitShareMinor(bill(), 50)).toBe(1000);
  });
});

describe('provider address and navigation phase', () => {
  it('opens https always, http only on loopback in local mode', () => {
    expect(providerUrlAllowed('https://pay.example/1', false)).toBe(true);
    expect(providerUrlAllowed('http://127.0.0.1:4100/pay/x', false)).toBe(false);
    expect(providerUrlAllowed('http://127.0.0.1:4100/pay/x', true)).toBe(true);
    expect(providerUrlAllowed('http://localhost:4100/pay/x', true)).toBe(true);
    expect(providerUrlAllowed('http://[::1]:4100/pay/x', true)).toBe(true);
    expect(providerUrlAllowed('http://pay.example/1', true)).toBe(false);
    expect(providerUrlAllowed('http://127.0.0.1.evil.example/', true)).toBe(false);
    expect(providerUrlAllowed('https://user:pw@pay.example/', false)).toBe(false);
    expect(providerUrlAllowed('javascript:alert(1)', true)).toBe(false);
    expect(providerUrlAllowed('not a url', true)).toBe(false);
    const sim = { kind: 'url', url: 'http://127.0.0.1:4100/pay/x' };
    expect(parsePaymentRedirect(sim)).toBeNull();
    expect(parsePaymentRedirect(sim, true)).toEqual(sim);
    expect(
      parsePaymentRedirect({ kind: 'form', action: 'http://pay.example/f', fields: {} }, true),
    ).toBeNull();
  });

  it('goes to the provider only right after the page own start', () => {
    const redirect = { kind: 'url', url: 'https://pay.example/1' };
    const pending = { state: 'PENDING' as const, cancelRequested: false, redirect };
    expect(paymentPhase(pending, true, false)).toBe('redirect');
    // Back button, reload, restored page: the guest is asked instead.
    expect(paymentPhase(pending, false, false)).toBe('resume');
    expect(paymentPhase({ ...pending, redirect: null }, true, false)).toBe('pending');
    expect(paymentPhase({ ...pending, cancelRequested: true }, true, false)).toBe('cancelling');
    expect(paymentPhase({ ...pending, state: 'CREATED', redirect: null }, true, false)).toBe(
      'waiting',
    );
    expect(
      paymentPhase({ state: 'CREATED', cancelRequested: true, redirect: null }, false, false),
    ).toBe('cancelling');
    for (const state of ['CAPTURED', 'FAILED', 'EXPIRED', 'CANCELLED'] as const) {
      expect(paymentPhase({ ...pending, state }, true, false)).toBe('done');
    }
  });

  it('says so when the provider address is one this page refuses (M-1), cancel stays open', () => {
    // The lab simulator's http loopback page outside local mode: refused, not "being prepared".
    const sim = {
      state: 'PENDING' as const,
      cancelRequested: false,
      redirect: { kind: 'url', url: 'http://127.0.0.1:4100/pay/x' },
    };
    expect(paymentPhase(sim, true, false)).toBe('refused');
    expect(paymentPhase(sim, false, false)).toBe('refused');
    expect(paymentPhase(sim, true, true)).toBe('redirect');
    expect(waitingBodyKey('refused', false)).toBe('bill.redirectRefused');
    expect(waitingBodyKey('refused', true)).toBe('bill.redirectRefused');
    expect(waitingBodyKey('pending', false)).toBe('bill.pendingBody');
    for (const [locale, catalog] of [
      ['tr', trPay],
      ['en', enPay],
    ] as const) {
      const text = catalog['bill.redirectRefused'];
      expect(text, locale).toBeTruthy();
      expect(text, locale).not.toBe(catalog['bill.waitingBody']);
      expect(text, locale).not.toBe(catalog['bill.pendingBody']);
    }
  });
});

describe('stored attempt', () => {
  it('reuses the idempotency key only for the same scope, round, amount and exactness', () => {
    const stored: StoredPayAttempt = {
      key: '00000000-0000-4000-8000-000000000000',
      scope: 'TABLE',
      roundId: null,
      amountMinor: 24000,
      exact: true,
      paymentId: null,
      createdAt: 0,
    };
    const intent = { scope: 'TABLE' as const, roundId: null, amountMinor: 24000, exact: true };
    expect(samePayIntent(stored, intent)).toBe(true);
    expect(samePayIntent(stored, { ...intent, exact: false })).toBe(false);
    expect(samePayIntent(stored, { ...intent, amountMinor: 23000 })).toBe(false);
  });

  it('drops an unsaved attempt (no paymentId) when bill shows no open payment, and keeps it otherwise (O-3)', () => {
    const store = new Map<string, string>();
    const fakeSession = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
      get length() {
        return store.size;
      },
      key: (i: number) => [...store.keys()][i] ?? null,
      clear: () => store.clear(),
    };
    const prev = globalThis.sessionStorage;
    Object.defineProperty(globalThis, 'sessionStorage', {
      value: fakeSession,
      configurable: true,
    });
    try {
      const slot = 'slot-o3';
      const unsaved: StoredPayAttempt = {
        key: '00000000-0000-4000-8000-000000000000',
        scope: 'TABLE',
        roundId: null,
        amountMinor: 24000,
        exact: true,
        paymentId: null,
        createdAt: 0,
      };
      // Bill not loaded yet -> nothing dropped.
      savePayAttempt(slot, unsaved);
      expect(dropUnsavedAttemptWithoutOpenPayment(slot, null)).toBe(false);
      expect(readPayAttempt(slot)).not.toBeNull();

      // Bill has an open payment -> nothing dropped.
      const openPayment = {
        id: 'p-open',
        version: 1,
        state: 'CREATED' as const,
        scope: 'TABLE' as const,
        roundId: null,
        amountMinor: 24000,
        currency: 'TRY' as const,
        createdAt: '2026-12-14T10:00:00Z',
        expiresAt: '2026-12-14T10:15:00Z',
        returnCode: 'r'.repeat(43),
        redirect: null,
        cancelRequested: false,
        refundedMinor: 0,
      };
      expect(dropUnsavedAttemptWithoutOpenPayment(slot, bill({ payments: [openPayment] }))).toBe(
        false,
      );
      expect(readPayAttempt(slot)).not.toBeNull();

      // Bill has NO open payment -> unsaved attempt is dropped.
      expect(dropUnsavedAttemptWithoutOpenPayment(slot, bill({ payments: [] }))).toBe(true);
      expect(readPayAttempt(slot)).toBeNull();

      // Saved attempt WITH a paymentId is kept for normal status polling.
      savePayAttempt(slot, { ...unsaved, paymentId: 'pay-1' });
      expect(dropUnsavedAttemptWithoutOpenPayment(slot, bill({ payments: [] }))).toBe(false);
      expect(readPayAttempt(slot)?.paymentId).toBe('pay-1');
      clearPayAttempt(slot);
    } finally {
      Object.defineProperty(globalThis, 'sessionStorage', {
        value: prev,
        configurable: true,
      });
    }
  });

  it('adopts own open CREATED/PENDING payment from bill independent of local storage (F-4)', () => {
    const base = {
      version: 1,
      scope: 'TABLE' as const,
      roundId: null,
      amountMinor: 18000,
      currency: 'TRY' as const,
      createdAt: '2026-12-14T10:00:00Z',
      expiresAt: '2026-12-14T10:15:00Z',
      returnCode: 'r'.repeat(43),
      redirect: null,
      cancelRequested: false,
      refundedMinor: 0,
    };
    expect(
      findOpenBillPayment(
        bill({
          payments: [
            { ...base, id: 'p-ended', state: 'EXPIRED' },
            { ...base, id: 'p-open', state: 'PENDING' },
          ],
        }),
      )?.id,
    ).toBe('p-open');
    expect(
      findOpenBillPayment(bill({ payments: [{ ...base, id: 'p-cap', state: 'CAPTURED' }] })),
    ).toBeNull();
  });
});

describe('bill scope choice never widens silently (F-5)', () => {
  it('defaults to own only when own is payable, never auto-selects table', () => {
    expect(reconcileBillChoice(null, bill(), false)).toEqual({
      choice: 'own',
      clearedFrom: null,
    });
    expect(
      reconcileBillChoice(null, bill({ ownAvailableMinor: 0, tableAvailableMinor: 6000 }), false),
    ).toEqual({
      choice: null,
      clearedFrom: null,
    });
  });

  it('clears choice instead of widening to whole table when only mine becomes unavailable', () => {
    const afterPaid = bill({
      ownAvailableMinor: 0,
      tableAvailableMinor: 6000,
      customMaxMinor: 6000,
    });
    expect(reconcileBillChoice('own', afterPaid, true)).toEqual({
      choice: null,
      clearedFrom: 'own',
    });
    expect(payRequestFor(null, afterPaid, null)).toBeNull();
  });
});
