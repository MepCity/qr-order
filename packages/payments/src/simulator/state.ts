import { randomBytes } from 'node:crypto';
import type {
  SimulatorFault,
  SimulatorScenario,
  WirePayment,
  WireRefund,
  WireState,
} from './protocol.js';

/** The simulator's memory: merchants, sessions (one per merchant and order code), refunds. */

export interface Merchant {
  readonly id: string;
  readonly secret: string;
  /** The merchant requires the buyer's name and e-mail at the session's start. */
  readonly requireBuyer: boolean;
  fault: SimulatorFault | null;
  /** A slow provider: every API answer waits this long (list calls: listDelayMs). */
  delayMs: number;
  listDelayMs: number;
}

export interface Session {
  readonly reference: string;
  readonly merchantId: string;
  readonly orderCode: string;
  readonly amountMinor: number;
  readonly currency: string;
  readonly returnUrl: string;
  readonly notifyUrl: string;
  readonly expiresAt: number;
  readonly createdAt: number;
  state: WireState;
  scenario: SimulatorScenario | null;
  captured: { amountMinor: number; currency: string; at: number } | null;
  endedAt: number | null;
  /** How often the session was asked for (a repeated start returns the same session). */
  starts: number;
  /** Refunds asked of it, for the scenarios that act on the first one only. */
  refundsAsked: number;
  /** Whether the start carried the buyer fields the merchant requires (never the values). */
  readonly buyerGiven: boolean;
}

export interface Refund {
  readonly refundId: string;
  readonly reference: string;
  readonly merchantId: string;
  readonly paymentReference: string;
  readonly amountMinor: number;
  readonly currency: string;
  readonly state: 'SUCCEEDED' | 'FAILED';
  readonly at: number;
}

export const token = (bytes: number) => randomBytes(bytes).toString('base64url');

export class SimulatorState {
  readonly merchants = new Map<string, Merchant>();
  readonly sessions = new Map<string, Session>();
  private readonly byOrder = new Map<string, string>();
  readonly refunds = new Map<string, Refund>();
  private offsetMs = 0;

  /** The simulator's clock: real time plus what the control API advanced it by. */
  now(): number {
    return Date.now() + this.offsetMs;
  }

  advance(ms: number): number {
    this.offsetMs += ms;
    return this.now();
  }

  createMerchant(requireBuyer = false): Merchant {
    const merchant: Merchant = {
      id: 'sim_' + randomBytes(12).toString('base64url').replace(/[-_]/g, 'x').slice(0, 16),
      secret: token(32),
      requireBuyer,
      fault: null,
      delayMs: 0,
      listDelayMs: 0,
    };
    this.merchants.set(merchant.id, merchant);
    return merchant;
  }

  session(merchantId: string, orderCode: string): Session | undefined {
    const reference = this.byOrder.get(merchantId + '/' + orderCode);
    return reference === undefined ? undefined : this.sessions.get(reference);
  }

  addSession(
    fields: Omit<
      Session,
      | 'reference'
      | 'state'
      | 'scenario'
      | 'captured'
      | 'endedAt'
      | 'starts'
      | 'refundsAsked'
      | 'createdAt'
    >,
  ): Session {
    const session: Session = {
      ...fields,
      reference: 'simpay_' + token(18),
      createdAt: this.now(),
      state: 'PENDING',
      scenario: null,
      captured: null,
      endedAt: null,
      starts: 1,
      refundsAsked: 0,
    };
    this.sessions.set(session.reference, session);
    this.byOrder.set(session.merchantId + '/' + session.orderCode, session.reference);
    return session;
  }

  /** A pending session past its end is expired from then on (the provider's own timeout). */
  settle(session: Session): Session {
    if (session.state === 'PENDING' && this.now() > session.expiresAt) {
      session.state = 'EXPIRED';
      session.endedAt = session.expiresAt;
    }
    return session;
  }

  refund(merchantId: string, refundId: string): Refund | undefined {
    return this.refunds.get(merchantId + '/' + refundId);
  }

  addRefund(refund: Refund): Refund {
    this.refunds.set(refund.merchantId + '/' + refund.refundId, refund);
    return refund;
  }

  refundedOf(session: Session): number {
    let sum = 0;
    for (const refund of this.refunds.values())
      if (refund.paymentReference === session.reference && refund.state === 'SUCCEEDED')
        sum += refund.amountMinor;
    return sum;
  }
}

export function wirePayment(session: Session): WirePayment {
  const base = { reference: session.reference, orderCode: session.orderCode, state: session.state };
  if (!session.captured) return base;
  return {
    ...base,
    amountMinor: session.captured.amountMinor,
    currency: session.captured.currency,
    capturedAt: new Date(session.captured.at).toISOString(),
  };
}

export const wireRefund = (refund: Refund): WireRefund => ({
  refundId: refund.refundId,
  reference: refund.reference,
  paymentReference: refund.paymentReference,
  state: refund.state,
  amountMinor: refund.amountMinor,
  currency: refund.currency,
  at: new Date(refund.at).toISOString(),
});

/** What a scenario captures: the requested amount and currency, or the deliberate mismatch. */
export function capturedBy(
  scenario: SimulatorScenario,
  session: Session,
): { amountMinor: number; currency: string } | null {
  switch (scenario) {
    case 'DECLINED':
    case 'ABANDONED':
    case 'FORGED_SIGNATURE':
      return null;
    case 'AMOUNT_MORE':
      return { amountMinor: session.amountMinor + 100, currency: session.currency };
    case 'AMOUNT_LESS':
      return { amountMinor: Math.max(1, session.amountMinor - 100), currency: session.currency };
    case 'CURRENCY_MISMATCH':
      return {
        amountMinor: session.amountMinor,
        currency: session.currency === 'EUR' ? 'USD' : 'EUR',
      };
    case 'SUCCESS':
    case 'NOTIFY_DELAYED':
    case 'NOTIFY_TWICE':
    case 'NOTIFY_NEVER':
    case 'CAPTURE_AFTER_EXPIRY':
    case 'REFUND_FAILS':
    case 'REFUND_UNKNOWN_THEN_SUCCEEDS':
    case 'REFUND_UNKNOWN_THEN_NOT_FOUND':
      return { amountMinor: session.amountMinor, currency: session.currency };
  }
}
