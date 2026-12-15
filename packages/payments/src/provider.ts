import type { PaymentAccountMode, PaymentProvider as ProviderName } from '@qr/domain';
import type { BuyerField } from './buyer-fields.js';
import type { HookEnvelope, HookReply } from './hooks.js';

/**
 * The provider port (docs/tahsilat.md "Sağlayıcı arayüzü", shaped by the G1 contract; the
 * deviations are listed in its "G2a" section). An adapter is bound to one account's opened
 * credential (ProviderAdapter.bind); a bound provider never sees another account's.
 *
 * Every outcome is explicit: a definite answer, or `unknown` when the provider may or may not
 * have acted (timeout, 5xx, breaker open, a malformed answer). `unknown` never counts as a
 * failure: the payments service asks again later and never repeats a refund it is unsure of.
 */

export type { BuyerField } from './buyer-fields.js';

export type Unknown = { readonly kind: 'unknown'; readonly reason: UnknownReason };
export type UnknownReason =
  | 'timeout'
  | 'network'
  | 'unavailable'
  | 'breaker_open'
  | 'malformed'
  | 'too_large'
  | 'refused_host'
  | 'redirect';

/**
 * A request that certainly never reached the provider (an open breaker, a refused host, a
 * connection the host refused): for a refund, the service gives it back unsent
 * (ledger.release_refund) instead of treating it as UNKNOWN.
 */
export type NotSent = { readonly kind: 'not_sent'; readonly reason: UnknownReason };

/** Where the guest goes next: an address, or a form the guest page posts (some providers). */
export type Redirect =
  | { readonly kind: 'url'; readonly url: string }
  | {
      readonly kind: 'form';
      readonly action: string;
      readonly fields: Readonly<Record<string, string>>;
    };

export interface StartInput {
  /** Our order number (payments.order_code), what the provider knows the payment by. */
  readonly orderCode: string;
  readonly amountMinor: number;
  readonly currency: string;
  /** Where the guest returns: {storefront}/odeme/{return code}, from configuration. */
  readonly returnUrl: string;
  /** Where the provider notifies: {API}/v1/hooks/payments/{account}, from configuration. */
  readonly notifyUrl: string;
  /** When the provider session must end: our expiry less two minutes. */
  readonly sessionExpiresAt: Date;
  /** Opened buyer data, only the adapter's requiredBuyerFields. */
  readonly buyer: Readonly<Partial<Record<BuyerField, string>>>;
}

export type StartResult =
  | { readonly kind: 'opened'; readonly reference: string; readonly redirect: Redirect }
  | { readonly kind: 'refused'; readonly code: string }
  | NotSent
  | Unknown;

/** A payment as the provider sees it. Amounts are what was captured for the order. */
export type ProviderPaymentState = 'PENDING' | 'CAPTURED' | 'FAILED' | 'EXPIRED' | 'CANCELLED';

export interface ProviderPayment {
  readonly kind: 'payment';
  readonly state: ProviderPaymentState;
  readonly reference: string;
  readonly orderCode: string;
  /** Present when CAPTURED. */
  readonly amountMinor?: number;
  readonly currency?: string;
  readonly capturedAt?: Date;
}

export type StatusResult = ProviderPayment | { readonly kind: 'not_found' } | Unknown;

/** How the service names a payment to the provider: our order code, and its reference if known. */
export interface PaymentRef {
  readonly orderCode: string;
  readonly reference: string | null;
}

export type CancelResult =
  | { readonly kind: 'cancelled' }
  | { readonly kind: 'not_cancellable'; readonly status: ProviderPayment }
  | { readonly kind: 'not_found' }
  | Unknown;

export interface RefundInput {
  readonly payment: PaymentRef;
  /** Our refund id: the provider's idempotency or lookup key where it has one. */
  readonly refundId: string;
  readonly amountMinor: number;
  readonly currency: string;
}

export type RefundResult =
  | { readonly kind: 'succeeded'; readonly reference: string }
  | { readonly kind: 'failed'; readonly code: string }
  | NotSent
  | Unknown;

export interface RefundRef {
  readonly refundId: string;
  readonly reference: string | null;
  readonly payment: PaymentRef;
}

/** `refundId`: our refund id as the provider reports it back (the service compares it). */
export type RefundStatus =
  | { readonly kind: 'succeeded'; readonly reference: string; readonly refundId: string }
  | { readonly kind: 'failed' }
  | { readonly kind: 'pending' }
  | { readonly kind: 'not_found' }
  | Unknown;

/** A verified notification: only the allow-listed fields (docs/tahsilat.md "Bildirimler"). */
export interface ProviderEvent {
  readonly reference: string;
  readonly orderCode: string | null;
  readonly state: ProviderPaymentState;
  readonly amountMinor: number | null;
  readonly currency: string | null;
  readonly occurredAt: Date | null;
}

export type InvalidEventReason = 'BAD_SIGNATURE' | 'MALFORMED' | 'WRONG_ACCOUNT';

export type VerifyResult =
  | { readonly kind: 'valid'; readonly event: ProviderEvent }
  | { readonly kind: 'invalid'; readonly reason: InvalidEventReason };

export interface TimeWindow {
  readonly from: Date;
  readonly to: Date;
}

export type ProviderTransaction =
  | (ProviderPayment & { readonly at: Date })
  | {
      readonly kind: 'refund';
      readonly refundId: string;
      readonly reference: string;
      readonly paymentReference: string;
      readonly state: 'SUCCEEDED' | 'FAILED' | 'PENDING';
      readonly amountMinor: number;
      readonly currency: string;
      readonly at: Date;
    };

export type ListResult =
  { readonly kind: 'list'; readonly items: readonly ProviderTransaction[] } | Unknown;

export interface Capabilities {
  readonly partialRefund: boolean;
  readonly list: boolean;
  readonly fetch: boolean;
  /** The provider can close an open session (decision 57). */
  readonly cancel: boolean;
  /** Starting again with the same order code returns the same session (crash recovery). */
  readonly resumeSession: boolean;
  /**
   * The provider can look a refund up by our refund id and says so when it does not know it
   * (decision 60). Without it an UNKNOWN refund is never settled automatically: staff settle it
   * (ledger.resolve_refund) after checking with the provider.
   */
  readonly refundLookup: boolean;
}

export type CallKind = 'read' | 'write';

/** One account's provider, with its credential. */
export interface BoundProvider {
  start(input: StartInput): Promise<StartResult>;
  verify(envelope: HookEnvelope): VerifyResult;
  fetch(ref: PaymentRef): Promise<StatusResult>;
  cancel(ref: PaymentRef): Promise<CancelResult>;
  refund(input: RefundInput): Promise<RefundResult>;
  fetchRefund(ref: RefundRef): Promise<RefundStatus>;
  /** The provider's transactions in a window (reconciliation), complete or `unknown`. */
  list(window: TimeWindow): Promise<ListResult>;
  /**
   * The longest one call may take (a read: fetch, fetchRefund, list; a write: start, cancel,
   * refund), retries included: the service calls only while its claim lasts at least this long.
   */
  worstCaseMs(kind: CallKind): number;
}

export interface ProviderAdapter {
  readonly provider: ProviderName;
  readonly mode: PaymentAccountMode;
  readonly capabilities: Capabilities;
  /**
   * How long a session the provider cannot close may still be paid after we recorded it ended
   * unpaid (FAILED, EXPIRED, CANCELLED); null when an ended session can never be paid. With a
   * value, the payments service asks once more about such a payment that long after its end
   * (ledger.payments.recheck_at, 0014) and records a late capture if there was one.
   */
  readonly sessionOutlivesMs: number | null;
  /**
   * The buyer fields this credential needs (requiredBuyerFields in the main entry decides the
   * same for the admin API, from the same credential, before it is sealed).
   */
  requiredBuyerFields(credential: Buffer): readonly BuyerField[] | null;
  /** The hooks endpoint's answer; needs no secret. */
  acknowledge(): HookReply;
  /** Binds the opened credential of one account; null when it is not this adapter's format. */
  bind(credential: Buffer, accountId: string): BoundProvider | null;
}
