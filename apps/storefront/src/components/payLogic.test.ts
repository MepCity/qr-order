import { describe, expect, it } from 'vitest';
import { validateBuyerDraft, EMPTY_BUYER_DRAFT } from './BuyerFieldsForm';
import { ApiError, emptyCart, type Receipt } from './cart';
import { GuestOpError } from './guestApi';
import {
  clampPayAmount,
  computeEqualSplitMinor,
  mapGuestPaymentError,
  minorToPayInput,
  parsePayMajorToMinor,
  parsePaymentRedirect,
  paymentStateKey,
  restoreCartFromReceipt,
} from './payLogic';

describe('payment amount and split helpers', () => {
  it('clamps desired amounts to [min, max] and honors remaining payable below min', () => {
    expect(clampPayAmount(500, 1000, 5000)).toBe(1000);
    expect(clampPayAmount(7000, 1000, 5000)).toBe(5000);
    expect(clampPayAmount(2500, 1000, 5000)).toBe(2500);
    expect(clampPayAmount(200, 1000, 400)).toBe(400);
    expect(clampPayAmount(500, 1000, 0)).toBe(0);
  });

  it('computes equal split rounded up and clamped to [min, payable]', () => {
    expect(computeEqualSplitMinor(10000, 3, 1000)).toBe(3334);
    expect(computeEqualSplitMinor(2000, 5, 1000)).toBe(1000);
    expect(computeEqualSplitMinor(600, 2, 1000)).toBe(600);
    expect(computeEqualSplitMinor(5000, 1, 1000)).toBe(5000);
    expect(computeEqualSplitMinor(0, 2, 1000)).toBe(0);
  });

  it('parses major units with dot or comma and formats back without floating point errors', () => {
    expect(parsePayMajorToMinor('125', 'TRY')).toBe(12500);
    expect(parsePayMajorToMinor('125,5', 'TRY')).toBe(12550);
    expect(parsePayMajorToMinor('125.05', 'TRY')).toBe(12505);
    expect(parsePayMajorToMinor('0', 'TRY')).toBeNull();
    expect(parsePayMajorToMinor('-10', 'TRY')).toBeNull();
    expect(parsePayMajorToMinor('12.345', 'TRY')).toBeNull();
    expect(parsePayMajorToMinor('1,2.3', 'TRY')).toBeNull();
    expect(minorToPayInput(12500, 'TRY')).toBe('125');
    expect(minorToPayInput(12505, 'TRY')).toBe('125.05');
    expect(minorToPayInput(0, 'TRY')).toBe('');
  });
});

describe('payment redirect, error, state, and buyer helpers', () => {
  it('validates redirect payloads and rejects non-http protocols', () => {
    expect(parsePaymentRedirect({ kind: 'url', url: 'https://pay.example/1' })).toEqual({
      kind: 'url',
      url: 'https://pay.example/1',
    });
    expect(parsePaymentRedirect({ kind: 'url', url: 'javascript:alert(1)' })).toBeNull();
    expect(
      parsePaymentRedirect({
        kind: 'form',
        action: 'https://pay.example/form',
        fields: { token: 'abc' },
      }),
    ).toEqual({
      kind: 'form',
      action: 'https://pay.example/form',
      fields: { token: 'abc' },
    });
    expect(
      parsePaymentRedirect({ kind: 'form', action: 'https://x', fields: { a: 1 } }),
    ).toBeNull();
  });

  it('maps contract errors and retry-after seconds', () => {
    expect(mapGuestPaymentError(new ApiError(409, 'NOTHING_DUE'))).toEqual({
      key: 'pay.error.nothingDue',
    });
    expect(mapGuestPaymentError(new ApiError(403, 'ONLINE_DISABLED'))).toEqual({
      key: 'pay.error.onlineDisabled',
    });
    expect(mapGuestPaymentError(new ApiError(409, 'PAYMENT_IN_PROGRESS'))).toEqual({
      key: 'pay.error.inProgress',
    });
    expect(mapGuestPaymentError(new ApiError(503, 'PAYMENTS_UNAVAILABLE'))).toEqual({
      key: 'pay.error.unavailable',
    });
    expect(mapGuestPaymentError(new GuestOpError(429, 'PAYMENT_LIMIT', undefined, 45))).toEqual({
      key: 'pay.error.limitRetry',
      params: { seconds: 45 },
    });
    expect(mapGuestPaymentError(new Error('network'))).toEqual({ key: 'problem.offline' });
  });

  it('maps payment states and cancelRequested flags', () => {
    expect(paymentStateKey('CREATED')).toBe('pay.state.inProgress');
    expect(paymentStateKey('PENDING', true)).toBe('pay.state.cancelling');
    expect(paymentStateKey('CAPTURED')).toBe('pay.state.captured');
    expect(paymentStateKey('FAILED')).toBe('pay.state.failed');
    expect(paymentStateKey('EXPIRED')).toBe('pay.state.expired');
    expect(paymentStateKey('CANCELLED')).toBe('pay.state.cancelled');
  });

  it('validates buyer fields and explicit consent', () => {
    expect(validateBuyerDraft([], EMPTY_BUYER_DRAFT)).toEqual({
      ok: true,
      buyer: undefined,
      consent: false,
    });
    expect(validateBuyerDraft(['email'], EMPTY_BUYER_DRAFT)).toEqual({
      ok: false,
      errorKey: 'buyer.requiredError',
    });
    expect(
      validateBuyerDraft(['email'], {
        values: { ...EMPTY_BUYER_DRAFT.values, email: 'not-an-email' },
        consent: true,
      }),
    ).toEqual({ ok: false, errorKey: 'buyer.emailError' });
    expect(
      validateBuyerDraft(['name', 'email'], {
        values: { ...EMPTY_BUYER_DRAFT.values, name: ' Ada ', email: 'ada@example.com' },
        consent: true,
      }),
    ).toEqual({
      ok: true,
      buyer: { name: 'Ada', email: 'ada@example.com' },
      consent: true,
    });
  });

  it('restores cart items and selections from a prepaid receipt', () => {
    const receipt: Receipt = {
      id: 'round-1',
      state: 'REJECTED',
      method: 'ONLINE',
      currency: 'TRY',
      totalMinor: 18000,
      createdAt: '2026-01-01T10:00:00Z',
      note: 'No ice',
      items: [
        {
          productId: 'p1',
          name: 'Latte',
          quantity: 2,
          unitMinor: 9000,
          note: 'Oat',
          selections: [
            {
              groupId: 'g1',
              choiceId: 'c1',
              groupName: 'Milk',
              choiceName: 'Oat',
              priceDeltaMinor: 1000,
            },
          ],
        },
      ],
    };
    const restored = restoreCartFromReceipt(emptyCart(), receipt);
    expect(restored.items).toHaveLength(1);
    expect(restored.items[0]).toMatchObject({
      productId: 'p1',
      quantity: 2,
      expectedUnitMinor: 9000,
      note: 'Oat',
      selections: [{ groupId: 'g1', choiceIds: ['c1'] }],
    });
    expect(restored.note).toBe('No ice');
    expect(restored.method).toBe('ONLINE');
    expect(restored.draftKey).toBeTruthy();
  });
});
