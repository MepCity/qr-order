import { HttpError } from './http-util.js';
import { isLoopbackUrl, type Notifier, type SimulatorLog } from './notifier.js';
import { SIMULATOR_BUYER_FIELDS, type SimulatorScenario } from './protocol.js';
import {
  capturedBy,
  wirePayment,
  wireRefund,
  type Merchant,
  type Session,
  type SimulatorState,
} from './state.js';

/** What the provider does, independent of HTTP: sessions, outcomes, refunds, notifications. */

const CURRENCY = /^[A-Z]{3}$/;
const ORDER = /^[A-Za-z0-9]{1,64}$/;
const REFUND_ID = /^[A-Za-z0-9-]{1,64}$/;

/** Whether `buyer` carries every field the simulator requires, each a short non-empty string. */
function buyerComplete(buyer: unknown): boolean {
  if (typeof buyer !== 'object' || buyer === null || Array.isArray(buyer)) return false;
  const fields = buyer as Record<string, unknown>;
  return SIMULATOR_BUYER_FIELDS.every((name) => {
    const value = fields[name];
    return typeof value === 'string' && value.trim() !== '' && value.length <= 200;
  });
}

export const DEFAULT_NOTIFY_DELAY_MS = 3_000;

export class SimulatorEngine {
  constructor(
    readonly state: SimulatorState,
    private readonly notifier: Notifier,
    private readonly log: SimulatorLog,
    private readonly publicOrigin: string,
  ) {}

  /** A session for the order, or the existing one (a repeated start is answered the same). */
  start(merchant: Merchant, input: Record<string, unknown>) {
    const { orderCode, amountMinor, currency, returnUrl, notifyUrl, expiresAt, buyer } = input;
    if (
      typeof orderCode !== 'string' ||
      !ORDER.test(orderCode) ||
      typeof amountMinor !== 'number' ||
      !Number.isSafeInteger(amountMinor) ||
      amountMinor <= 0 ||
      typeof currency !== 'string' ||
      !CURRENCY.test(currency) ||
      typeof returnUrl !== 'string' ||
      typeof notifyUrl !== 'string' ||
      !isLoopbackUrl(returnUrl) ||
      !isLoopbackUrl(notifyUrl) ||
      typeof expiresAt !== 'string' ||
      Number.isNaN(Date.parse(expiresAt))
    )
      throw new HttpError(422, 'INVALID_SESSION');
    // A merchant that requires the buyer's details refuses a start without them.
    const buyerGiven = buyerComplete(buyer);
    if (merchant.requireBuyer && !buyerGiven) throw new HttpError(422, 'BUYER_REQUIRED');
    const existing = this.state.session(merchant.id, orderCode);
    if (existing) {
      if (existing.amountMinor !== amountMinor || existing.currency !== currency)
        throw new HttpError(409, 'ORDER_CODE_REUSED');
      existing.starts++;
      return { session: existing, created: false };
    }
    const end = Date.parse(expiresAt);
    if (end <= this.state.now()) throw new HttpError(422, 'EXPIRY_PASSED');
    const session = this.state.addSession({
      merchantId: merchant.id,
      orderCode,
      amountMinor,
      currency,
      returnUrl,
      notifyUrl,
      expiresAt: end,
      buyerGiven,
    });
    this.log('simulator_session', { reference: session.reference, orderCode });
    return { session, created: true };
  }

  redirectUrl(session: Session) {
    return this.publicOrigin + '/pay/' + session.reference;
  }

  /**
   * The guest's choice on the hosted page (or the control API's): the payment's outcome, its
   * notifications, and how its refunds will behave. Returns where the guest goes next.
   */
  complete(reference: string, scenario: SimulatorScenario, delayMs = DEFAULT_NOTIFY_DELAY_MS) {
    const session = this.state.sessions.get(reference);
    if (!session) throw new HttpError(404, 'NOT_FOUND');
    const merchant = this.state.merchants.get(session.merchantId);
    if (!merchant) throw new HttpError(404, 'NOT_FOUND');
    this.state.settle(session);
    const late = scenario === 'CAPTURE_AFTER_EXPIRY';
    if (late ? session.state === 'CAPTURED' : session.state !== 'PENDING')
      throw new HttpError(409, 'NOT_PENDING');
    session.scenario = scenario;
    const captured = capturedBy(scenario, session);
    if (captured) {
      session.state = 'CAPTURED';
      session.captured = { ...captured, at: this.state.now() };
      session.endedAt = this.state.now();
    } else if (scenario === 'DECLINED') {
      session.state = 'FAILED';
      session.endedAt = this.state.now();
    }
    this.log('simulator_complete', { reference, scenario, state: session.state });
    switch (scenario) {
      case 'ABANDONED':
      case 'NOTIFY_NEVER':
        break;
      case 'FORGED_SIGNATURE':
        this.notifier.schedule(this.notifier.build(session, merchant, true), session.notifyUrl);
        break;
      case 'NOTIFY_DELAYED':
        this.notifier.schedule(this.notifier.build(session, merchant), session.notifyUrl, delayMs);
        break;
      case 'NOTIFY_TWICE': {
        // The same delivery twice: the same bytes and signature (a provider's retry).
        const once = this.notifier.build(session, merchant);
        this.notifier.schedule(once, session.notifyUrl);
        this.notifier.schedule(once, session.notifyUrl, 50);
        break;
      }
      case 'SUCCESS':
      case 'DECLINED':
      case 'AMOUNT_MORE':
      case 'AMOUNT_LESS':
      case 'CURRENCY_MISMATCH':
      case 'CAPTURE_AFTER_EXPIRY':
      case 'REFUND_FAILS':
      case 'REFUND_UNKNOWN_THEN_SUCCEEDS':
      case 'REFUND_UNKNOWN_THEN_NOT_FOUND':
        this.notifier.schedule(this.notifier.build(session, merchant), session.notifyUrl);
        break;
    }
    return { session, returnUrl: scenario === 'ABANDONED' ? null : session.returnUrl };
  }

  payment(merchant: Merchant, orderCode: string) {
    const session = this.state.session(merchant.id, orderCode);
    if (!session) throw new HttpError(404, 'NOT_FOUND');
    return wirePayment(this.state.settle(session));
  }

  /** Closes an open session (decision 57); anything else is not cancellable (409 + state). */
  cancel(merchant: Merchant, orderCode: string) {
    const session = this.state.session(merchant.id, orderCode);
    if (!session) throw new HttpError(404, 'NOT_FOUND');
    this.state.settle(session);
    if (session.state !== 'PENDING') return { status: 409, body: wirePayment(session) };
    session.state = 'CANCELLED';
    session.endedAt = this.state.now();
    this.log('simulator_cancel', { reference: session.reference });
    return { status: 200, body: wirePayment(session) };
  }

  /**
   * A refund. `unknown`: the scenario makes the answer get lost (504) — recorded first
   * (REFUND_UNKNOWN_THEN_SUCCEEDS) or not at all (…_NOT_FOUND); only the session's first refund.
   */
  refund(merchant: Merchant, input: Record<string, unknown>) {
    const { refundId, orderCode, amountMinor, currency } = input;
    if (
      typeof refundId !== 'string' ||
      !REFUND_ID.test(refundId) ||
      typeof orderCode !== 'string' ||
      typeof amountMinor !== 'number' ||
      !Number.isSafeInteger(amountMinor) ||
      amountMinor <= 0 ||
      typeof currency !== 'string'
    )
      throw new HttpError(422, 'INVALID_REFUND');
    const known = this.state.refund(merchant.id, refundId);
    if (known) return { status: 200, body: wireRefund(known) };
    const session = this.state.session(merchant.id, orderCode);
    if (!session?.captured) throw new HttpError(422, 'NOT_CAPTURED');
    const first = session.refundsAsked++ === 0;
    const allowed =
      currency === session.captured.currency &&
      amountMinor <= session.captured.amountMinor - this.state.refundedOf(session);
    const make = (state: 'SUCCEEDED' | 'FAILED') =>
      this.state.addRefund({
        refundId,
        reference: 'simref_' + refundId.replace(/-/g, '').slice(0, 24),
        merchantId: merchant.id,
        paymentReference: session.reference,
        amountMinor,
        currency,
        state,
        at: this.state.now(),
      });
    if (first && session.scenario === 'REFUND_UNKNOWN_THEN_NOT_FOUND')
      return { status: 504, body: { error: 'GATEWAY_TIMEOUT' } };
    if (first && session.scenario === 'REFUND_UNKNOWN_THEN_SUCCEEDS') {
      make(allowed ? 'SUCCEEDED' : 'FAILED');
      return { status: 504, body: { error: 'GATEWAY_TIMEOUT' } };
    }
    const refund = make(allowed && session.scenario !== 'REFUND_FAILS' ? 'SUCCEEDED' : 'FAILED');
    this.log('simulator_refund', { reference: refund.reference, state: refund.state });
    return { status: 200, body: wireRefund(refund) };
  }

  refundStatus(merchant: Merchant, refundId: string) {
    const refund = this.state.refund(merchant.id, refundId);
    if (!refund) throw new HttpError(404, 'NOT_FOUND');
    return wireRefund(refund);
  }

  /** Payments created or captured and refunds made in [from, to). */
  transactions(merchant: Merchant, from: number, to: number) {
    const within = (at: number | null) => at !== null && at >= from && at < to;
    const items: unknown[] = [];
    for (const session of this.state.sessions.values()) {
      if (session.merchantId !== merchant.id) continue;
      this.state.settle(session);
      const at = session.captured?.at ?? session.createdAt;
      if (within(session.createdAt) || within(session.captured?.at ?? null))
        items.push({ type: 'payment', ...wirePayment(session), at: new Date(at).toISOString() });
    }
    for (const refund of this.state.refunds.values())
      if (refund.merchantId === merchant.id && within(refund.at))
        items.push({ type: 'refund', ...wireRefund(refund) });
    return { items };
  }
}
