import { describe, expect, it } from 'vitest';
import {
  PAYMENT_METHODS,
  ROUND_STATES,
  initialRoundState,
  isPaymentMethod,
  snapshotPayment,
  type PaymentMethod,
  type PaymentPolicy,
} from '../src/index.js';

const at = new Date('2026-12-12T18:30:00+03:00');
const room: PaymentPolicy = { version: 'room-7', methods: ['ROOM_CHARGE', 'ONLINE'] };

describe('snapshotPayment', () => {
  it('preserves immutable order-time values after configuration or clock changes', () => {
    const methods: PaymentMethod[] = ['ROOM_CHARGE', 'ONLINE'];
    const now = new Date(at);
    const saved = snapshotPayment({ version: 'room-7', methods }, 'ONLINE', now);
    methods.pop();
    now.setTime(0);
    expect(saved).toEqual({
      version: 'room-7',
      methods: ['ROOM_CHARGE', 'ONLINE'],
      method: 'ONLINE',
      orderedAt: '2026-12-12T15:30:00.000Z',
      requiresPrepayment: true,
    });
    expect(Object.isFrozen(saved) && Object.isFrozen(saved.methods)).toBe(true);
  });

  it.each(PAYMENT_METHODS)('records the prepayment requirement for %s', (method) => {
    const policy = { version: 'v', methods: [method] };
    expect(snapshotPayment(policy, method, at).requiresPrepayment).toBe(method === 'ONLINE');
  });

  it('refuses a method the policy does not offer, unknown methods and duplicates', () => {
    expect(() => snapshotPayment(room, 'PAY_LATER', at)).toThrow();
    const unknown = 'EXPERIMENTAL' as PaymentMethod;
    const policy = { version: 'v', methods: [unknown, 'ONLINE', 'ONLINE'] as PaymentMethod[] };
    expect(snapshotPayment(policy, 'ONLINE', at).methods).toEqual(['ONLINE']);
    expect(() => snapshotPayment(policy, unknown, at)).toThrow();
    expect(() => snapshotPayment({ version: 'v', methods: [] }, 'ONLINE', at)).toThrow();
  });

  it.each(['', '   '])('rejects an empty version %#', (version) => {
    expect(() => snapshotPayment({ ...room, version }, 'ONLINE', at)).toThrow();
  });

  it('rejects invalid timestamps', () => {
    expect(() => snapshotPayment(room, 'ONLINE', new Date(NaN))).toThrow();
  });

  it('recognises payment methods', () => {
    expect(PAYMENT_METHODS.every(isPaymentMethod)).toBe(true);
    for (const value of ['online', 'CASH', 1, null, undefined])
      expect(isPaymentMethod(value)).toBe(false);
  });
});

describe('initialRoundState', () => {
  it('waits for payment, room approval or staff, by method', () => {
    expect(Object.fromEntries(PAYMENT_METHODS.map((m) => [m, initialRoundState(m)]))).toEqual({
      ONLINE: 'AWAITING_PAYMENT',
      PAY_LATER: 'AWAITING_STAFF',
      ROOM_CHARGE: 'AWAITING_ROOM_APPROVAL',
      ON_DELIVERY: 'AWAITING_STAFF',
    });
    for (const method of PAYMENT_METHODS) expect(ROUND_STATES).toContain(initialRoundState(method));
  });

  it('agrees with the prepayment flag of the payment snapshot', () => {
    for (const method of PAYMENT_METHODS)
      expect(initialRoundState(method) === 'AWAITING_PAYMENT').toBe(
        snapshotPayment({ version: 'v', methods: [method] }, method, at).requiresPrepayment,
      );
  });
});
