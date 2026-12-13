import { describe, expect, it } from 'vitest';
import {
  PAYMENT_METHODS,
  resolvePaymentPolicy,
  snapshotPayment,
  type PaymentMethod,
  type PaymentPolicyInput,
} from '../src/index.js';

const at = new Date('2026-12-12T18:30:00+03:00');
const room = {
  channel: 'ROOM',
  version: 'room-7',
  allowed: ['ROOM_CHARGE', 'ONLINE', 'ON_DELIVERY'],
  capabilities: ['ONLINE', 'PAY_LATER', 'ROOM_CHARGE'],
} as const satisfies PaymentPolicyInput;

describe('resolvePaymentPolicy', () => {
  it('preserves channel priority and only allows available methods', () => {
    expect(resolvePaymentPolicy(room)).toEqual({
      channel: 'ROOM',
      version: 'room-7',
      methods: ['ROOM_CHARGE', 'ONLINE'],
    });
    const cafe = resolvePaymentPolicy({
      channel: 'CAFE',
      version: 2,
      allowed: ['PAY_LATER'],
      capabilities: PAYMENT_METHODS,
    });
    expect(cafe.methods).toEqual(['PAY_LATER']);
    expect(() => snapshotPayment(cafe, 'ROOM_CHARGE', at)).toThrow();
  });

  it('applies local restrictions without enabling absent capabilities or disallowed methods', () => {
    const local = resolvePaymentPolicy({
      ...room,
      overrides: ['PAY_LATER', 'ON_DELIVERY', 'ONLINE'],
    });
    expect(local.methods).toEqual(['ONLINE']);
    expect(() => snapshotPayment(local, 'ROOM_CHARGE', at)).toThrow();
  });

  it.each(['allowed', 'capabilities', 'overrides'] as const)(
    'closes ordering for empty %s',
    (key) => {
      const closed = resolvePaymentPolicy({ ...room, [key]: [] });
      expect(closed.methods).toEqual([]);
      for (const method of PAYMENT_METHODS)
        expect(() => snapshotPayment(closed, method, at)).toThrow();
    },
  );

  it('never enables unknown methods and removes duplicates', () => {
    const unknown = 'EXPERIMENTAL' as PaymentMethod;
    const values: PaymentMethod[] = [unknown, 'ONLINE', 'ONLINE'];
    const policy = resolvePaymentPolicy({ ...room, allowed: values, capabilities: values });
    expect(policy.methods).toEqual(['ONLINE']);
    expect(() => snapshotPayment(policy, unknown, at)).toThrow();
  });

  it('treats malformed capability data as disabled and rejects an unknown channel', () => {
    expect(resolvePaymentPolicy({ ...room, capabilities: null as never }).methods).toEqual([]);
    expect(() => resolvePaymentPolicy({ ...room, channel: 'OTHER' as never })).toThrow();
  });

  it.each(['', '   ', -1, 1.5, NaN])('rejects invalid version %s', (version) => {
    expect(() => resolvePaymentPolicy({ ...room, version })).toThrow();
  });
});

describe('snapshotPayment', () => {
  it('preserves immutable order-time values after configuration or clock changes', () => {
    const capabilities: PaymentMethod[] = ['ROOM_CHARGE', 'ONLINE'];
    const now = new Date(at);
    const policy = resolvePaymentPolicy({ ...room, capabilities });
    const saved = snapshotPayment(policy, 'ONLINE', now);
    capabilities.pop();
    now.setTime(0);
    expect(resolvePaymentPolicy({ ...room, capabilities }).methods).toEqual(['ROOM_CHARGE']);
    expect(saved).toEqual({
      channel: 'ROOM',
      version: 'room-7',
      methods: ['ROOM_CHARGE', 'ONLINE'],
      method: 'ONLINE',
      orderedAt: '2026-12-12T15:30:00.000Z',
      requiresPrepayment: true,
    });
    expect(saved.methods).not.toBe(policy.methods);
    for (const value of [policy, policy.methods, saved, saved.methods])
      expect(Object.isFrozen(value)).toBe(true);
  });

  it.each(PAYMENT_METHODS)('records the prepayment requirement for %s', (method) => {
    const policy = resolvePaymentPolicy({
      channel: method === 'PAY_LATER' ? 'CAFE' : 'ROOM',
      version: 0,
      capabilities: [method],
      allowed: [method],
    });
    expect(snapshotPayment(policy, method, at).requiresPrepayment).toBe(method === 'ONLINE');
  });

  it('rejects invalid timestamps', () => {
    expect(() => snapshotPayment(resolvePaymentPolicy(room), 'ONLINE', new Date(NaN))).toThrow();
  });
});
