import { describe, expect, it } from 'vitest';
import {
  PAYMENT_ERRORS,
  PAYMENT_LIMITS,
  PAYMENT_OPEN_STATES,
  PAYMENT_PLATFORM_SWITCHES,
  PAYMENT_STATES,
  PAYMENT_TRANSITIONS,
  REFUND_OPEN_STATES,
  REFUND_STATES,
  REFUND_TRANSITIONS,
  isPaymentState,
  isRefundState,
  paymentTransitionAllowed,
  refundTransitionAllowed,
} from '../src/index.js';

describe('payment states', () => {
  it('end only in CAPTURED, and a capture comes from any state but CAPTURED', () => {
    for (const from of PAYMENT_STATES) {
      expect(paymentTransitionAllowed(from, 'CAPTURED')).toBe(from !== 'CAPTURED');
      expect(paymentTransitionAllowed(from, from)).toBe(false);
    }
    expect(PAYMENT_TRANSITIONS.CAPTURED).toEqual([]);
    expect(paymentTransitionAllowed('CREATED', 'PENDING')).toBe(true);
    expect(paymentTransitionAllowed('PENDING', 'CREATED')).toBe(false);
    expect(paymentTransitionAllowed('FAILED', 'PENDING')).toBe(false);
    // Every open state can still end without a capture.
    for (const open of PAYMENT_OPEN_STATES)
      for (const end of ['FAILED', 'EXPIRED', 'CANCELLED'] as const)
        expect(paymentTransitionAllowed(open, end)).toBe(true);
  });

  it('let a refund be asked about while unknown, but never resent', () => {
    expect(refundTransitionAllowed('REQUESTED', 'SENDING')).toBe(true);
    expect(refundTransitionAllowed('SENDING', 'UNKNOWN')).toBe(true);
    expect(refundTransitionAllowed('UNKNOWN', 'SUCCEEDED')).toBe(true);
    expect(refundTransitionAllowed('UNKNOWN', 'SENDING')).toBe(false);
    expect(refundTransitionAllowed('UNKNOWN', 'REQUESTED')).toBe(false);
    // A send that never left the process (finding 3): back to REQUESTED, never from UNKNOWN.
    expect(refundTransitionAllowed('SENDING', 'REQUESTED')).toBe(true);
    for (const end of ['SUCCEEDED', 'FAILED'] as const) expect(REFUND_TRANSITIONS[end]).toEqual([]);
    expect(REFUND_OPEN_STATES.every((s) => REFUND_TRANSITIONS[s].length > 0)).toBe(true);
  });

  it('are recognised by their guards only', () => {
    expect(PAYMENT_STATES.every(isPaymentState)).toBe(true);
    expect(REFUND_STATES.every(isRefundState)).toBe(true);
    for (const value of ['', 'captured', null, 1, 'SUCCEEDED'])
      expect(isPaymentState(value)).toBe(false);
    expect(isRefundState('CAPTURED')).toBe(false);
  });
});

describe('payment limits and errors', () => {
  it('are consistent', () => {
    const { pageSize, claimBatch, leaseSeconds } = PAYMENT_LIMITS;
    for (const range of [pageSize, claimBatch, leaseSeconds])
      expect(range.min).toBeLessThan(range.max);
    expect(pageSize.default).toBeLessThanOrEqual(pageSize.max);
    expect(leaseSeconds.default).toBeLessThanOrEqual(leaseSeconds.max);
    expect(PAYMENT_LIMITS.openPerVisit).toBeLessThanOrEqual(PAYMENT_LIMITS.startsPerWindow);
    for (const [constraint, error] of Object.entries(PAYMENT_ERRORS)) {
      expect(constraint).toMatch(/^[a-z][a-z_]+$/);
      expect([400, 409, 412, 422, 429]).toContain(error.status);
      expect(error.code).toMatch(/^[A-Z][A-Z_]+$/);
    }
  });
});

describe('the bounds of decisions 56 and 57', () => {
  it('retry an automatic refund a few times with growing delays, and name every switch', () => {
    const { attempts, delayMinutes } = PAYMENT_LIMITS.refundRetry;
    expect(delayMinutes).toHaveLength(attempts - 1);
    for (let i = 1; i < delayMinutes.length; i++)
      expect(delayMinutes[i]!).toBeGreaterThan(delayMinutes[i - 1]!);
    expect(PAYMENT_LIMITS.unknownRefundHours).toBe(24);
    // Decision 59: each real provider has a switch of its own, off until its adapter exists.
    expect(PAYMENT_PLATFORM_SWITCHES).toEqual([
      'payments.liveEnabled',
      'payments.simulatorEnabled',
      'payments.iyzicoEnabled',
      'payments.paytrEnabled',
    ]);
    const { baseSeconds, maxSeconds } = PAYMENT_LIMITS.deferral;
    expect(baseSeconds).toBeGreaterThan(0);
    expect(maxSeconds).toBeGreaterThan(baseSeconds);
  });
});
