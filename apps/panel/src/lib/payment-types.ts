import type {
  Currency,
  FindingKind,
  LocalizedText,
  PaymentAccountMode,
  PaymentProvider,
  PaymentScope,
  PaymentState,
  RefundState,
} from '@qr/domain';

/**
 * `roundNumber` on holds, shares and refund parts is the round's number for display; until the
 * API sends it the panel shows a short round id instead.
 */
export interface PaymentHoldDto {
  readonly roundId: string;
  readonly roundNumber?: number | null;
  readonly amountMinor: number;
  readonly released: boolean;
}

export interface PaymentShareDto {
  readonly roundId: string;
  readonly roundNumber?: number | null;
  readonly amountMinor: number;
}

export interface AdminRefundDto {
  readonly id: string;
  readonly version: number;
  readonly state: RefundState;
  readonly source: string;
  readonly method: string;
  readonly paymentId: string | null;
  readonly branchId: string;
  readonly visitId: string;
  readonly amountMinor: number;
  readonly unallocatedMinor: number;
  readonly currency: Currency;
  readonly reasonCode: string;
  readonly reason: string | null;
  readonly reference: string | null;
  readonly requestedBy: string | null;
  readonly providerRef: string | null;
  readonly createdAt: string;
  readonly businessDay: string;
  readonly sentAt: string | null;
  readonly completedAt: string | null;
  readonly completedDay: string | null;
  readonly resolvedBy: string | null;
  readonly resolutionReason: string | null;
  readonly allocations: readonly { readonly roundId: string; readonly amountMinor: number }[];
}

export interface AdminPaymentDto {
  readonly id: string;
  readonly version: number;
  readonly state: PaymentState;
  readonly scope: PaymentScope;
  readonly roundId: string | null;
  readonly prepaid: boolean;
  readonly branchId: string;
  readonly visitId: string;
  readonly amountMinor: number;
  readonly currency: Currency;
  readonly orderCode: string;
  readonly providerRef: string | null;
  readonly createdAt: string;
  readonly businessDay: string;
  readonly expiresAt: string;
  readonly openedAt: string | null;
  readonly endedAt: string | null;
  readonly capturedAt: string | null;
  readonly capturedDay: string | null;
  readonly late: boolean;
  readonly afterClose: boolean;
  readonly capturedMinor: number | null;
  readonly capturedCurrency: string | null;
  readonly unallocatedMinor: number;
  readonly cancelRequestedAt: string | null;
  readonly outcomeEventId: string | null;
  readonly refundedMinor: number;
  readonly refundingMinor: number;
  readonly holds: readonly PaymentHoldDto[];
  /** CREATED/PENDING and still within its bound (expiry + grace): the server's definition. */
  readonly inProgress: boolean;
}

/** One part of a maximal refund, in the order request_refund consumes it (null: unallocated). */
export interface RefundPartDto {
  readonly roundId: string | null;
  readonly roundNumber?: number | null;
  readonly amountMinor: number;
}

/** Why request_refund would refuse any amount right now. */
export type RefundBlockedReason = 'NOT_CAPTURED' | 'REFUND_IN_PROGRESS' | 'ACCOUNT_UNAVAILABLE';

export interface AdminPaymentDetailDto extends AdminPaymentDto {
  readonly shares: readonly PaymentShareDto[];
  readonly refunds: readonly AdminRefundDto[];
  readonly pointLabel: LocalizedText;
  /** Exactly the bound request_refund accepts now (0 when not CAPTURED). */
  readonly refundableMinor: number;
  readonly refundParts: readonly RefundPartDto[];
  readonly refundBlocked: RefundBlockedReason | null;
  /** All findings of this payment, newest first. */
  readonly findings: readonly ReconciliationFindingDto[];
}

/** GET /branches/:id/payments: the page, the feed position of the same snapshot and the days. */
export interface PaymentsPageDto {
  readonly items: readonly AdminPaymentDto[];
  readonly nextCursor: string | null;
  readonly seq: number;
  readonly currentBusinessDay: string;
  /** The day filter applied (null with `visitId` and no `day`). */
  readonly day: string | null;
}

export interface ReconciliationFindingDto {
  readonly id: string;
  readonly kind: FindingKind;
  readonly branchId: string | null;
  readonly accountId: string;
  readonly paymentId: string | null;
  readonly refundId: string | null;
  readonly providerRef: string | null;
  readonly businessDay: string | null;
  readonly details: Readonly<Record<string, unknown>>;
  readonly createdAt: string;
  /** Its refund's state now (null without one): a settled refund closes REFUND_UNRESOLVED. */
  readonly refundState: RefundState | null;
}

export type AccountBlockedReason =
  'DISABLED' | 'CREDENTIAL_PURGED' | 'PLATFORM_DISABLED' | 'UNUSABLE';

export interface PaymentAccountDto {
  readonly id: string;
  readonly version: number;
  readonly provider: PaymentProvider;
  readonly mode: PaymentAccountMode;
  readonly keyVersion: number;
  readonly credentialVersion: number;
  readonly buyerFields: readonly string[];
  readonly fingerprint: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly disabledAt: string | null;
  readonly credentialPurged: boolean;
  readonly enabled: boolean;
  readonly receivedEvents: number;
  readonly reconciledThrough: string | null;
  readonly unusableAt: string | null;
  readonly status: 'ACTIVE' | 'DISABLED';
  readonly usable: boolean;
  readonly blockedReason: AccountBlockedReason | null;
  readonly hookUrl: string | null;
}

export interface PaymentAccountSummaryDto {
  readonly account: PaymentAccountDto | null;
  readonly history: readonly PaymentAccountDto[];
}

export interface DayReportSettlementDto {
  readonly source: string;
  readonly method: string;
  readonly currency: string;
  readonly afterClose: boolean;
  readonly count: number;
  readonly amountMinor: number;
}

export interface DayReportBalanceDto {
  readonly currency: string;
  readonly amountMinor: number;
}

export interface DayReportRefundDto {
  readonly source: string;
  readonly method: string;
  readonly currency: string;
  readonly count: number;
  readonly amountMinor: number;
}

export interface DayReportCapturesDto {
  readonly currency: string;
  readonly count: number;
  readonly amountMinor: number;
  readonly requestedCount: number;
  readonly requestedMinor: number;
  readonly unallocatedMinor: number;
  readonly afterCloseMinor: number;
  readonly lateCount: number;
  readonly mismatchCount: number;
  readonly otherCurrencyCount: number;
}

export interface DayReportPendingPaymentDto {
  readonly currency: string;
  readonly count: number;
  readonly amountMinor: number;
}

export interface DayReportPendingRefundDto {
  readonly currency: string;
  readonly state: RefundState;
  readonly count: number;
  readonly amountMinor: number;
}

export interface DayReportStuckRefundDto {
  readonly refundId: string;
  readonly paymentId: string | null;
  readonly amountMinor: number;
  readonly currency: string;
  readonly completedAt: string;
}

export interface DayReportUnallocatedDto {
  readonly paymentId: string;
  readonly amountMinor: number;
  readonly currency: string;
}

export interface DayReportDto {
  readonly branchId: string;
  readonly businessDay: string;
  readonly currentBusinessDay: string;
  readonly settlements: readonly DayReportSettlementDto[];
  readonly payable: readonly DayReportBalanceDto[];
  readonly refundDebt: readonly DayReportBalanceDto[];
  readonly captures: readonly DayReportCapturesDto[];
  readonly refunds: readonly DayReportRefundDto[];
  readonly failedRefunds: readonly DayReportRefundDto[];
  readonly pendingPayments: readonly DayReportPendingPaymentDto[];
  readonly pendingRefunds: readonly DayReportPendingRefundDto[];
  readonly stuckRefunds: readonly DayReportStuckRefundDto[];
  readonly unallocated: readonly DayReportUnallocatedDto[];
}
