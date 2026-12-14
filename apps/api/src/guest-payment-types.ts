import type { PaymentScope, PaymentState } from '@qr/domain';
import type { BuyerField } from '@qr/payments';

/** A payment of the guest's visit as the guest sees it (ledger.guest_payment_json). */
export interface GuestPaymentDto {
  readonly id: string;
  readonly version: number;
  readonly state: PaymentState;
  readonly scope: PaymentScope;
  readonly roundId: string | null;
  readonly amountMinor: number;
  readonly currency: string;
  readonly createdAt: string;
  readonly expiresAt: string;
  readonly returnCode: string;
  /** Only while PENDING: where the guest's browser goes to pay. */
  readonly redirect: Readonly<Record<string, unknown>> | null;
  readonly cancelRequested: boolean;
}

export interface GuestBillRoundDto {
  readonly roundId: string;
  readonly number: number | null;
  readonly state: string;
  readonly totalMinor: number;
  readonly payableMinor: number;
  readonly availableMinor: number;
  /** Refunds sent back to the round (not failed). */
  readonly refundedMinor: number;
}

/** A payment of the guest's own in the bill, with what was refunded of it. */
export interface GuestBillPaymentDto extends GuestPaymentDto {
  readonly refundedMinor: number;
}

/** The bill (decision 50): own rounds itemised, the rest of the table as one total. */
export interface GuestBillDto {
  readonly currency: string;
  readonly online: boolean;
  readonly buyerFields: readonly BuyerField[];
  readonly minAmountMinor: number;
  readonly own: readonly GuestBillRoundDto[];
  readonly ownPayableMinor: number;
  readonly othersPayableMinor: number;
  readonly tablePayableMinor: number;
  /** What each choice may be paid right now (the code guest_start_payment runs). */
  readonly ownAvailableMinor: number;
  readonly tableAvailableMinor: number;
  readonly customMinMinor: number;
  readonly customMaxMinor: number;
  readonly heldMinor: number;
  readonly payments: readonly GuestBillPaymentDto[];
}

/** The return page with a session of the payment's visit on the device. */
export interface PayReturnStateDto {
  readonly id: string;
  readonly version: number;
  readonly state: PaymentState;
  readonly amountMinor: number;
  readonly currency: string;
  readonly createdAt: string;
  readonly expiresAt: string;
  readonly cancelRequested: boolean;
}

/**
 * The return page without a session (ledger.payment_by_return): the state alone, nothing that
 * identifies the payment, the venue or the guest.
 */
export interface PayReturnMinimalDto {
  readonly state: PaymentState;
  readonly amountMinor: number;
  readonly currency: string;
  readonly expiresAt: string;
  readonly version: number;
}
