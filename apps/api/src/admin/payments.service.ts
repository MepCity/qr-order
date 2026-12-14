import type { Currency } from '@qr/domain';
import { notFound } from '../errors.js';
import {
  dayReportFileName,
  formatDayReportCsv,
  type CsvLocale,
  type DayReportDto,
} from './day-report-csv.js';
import { findingsListQuery, ledgerPage, paymentListQuery } from './ledger-pages.js';
import { callOp, type VersionedEntity } from './operations-validation.js';
import type { Page } from './pagination.js';
import { dayReportQuery } from './payments-validation.js';
import type { StaffDatabase } from './staff-database.js';
import { requirePermission } from './staff-errors.js';
import { parseAdmin, parseUuid } from './validation.js';

export interface AdminPaymentDto extends VersionedEntity {
  readonly id: string;
  readonly state: string;
  readonly scope: string;
  readonly roundId: string | null;
  readonly prepaid: boolean;
  readonly branchId: string;
  readonly visitId: string;
  readonly amountMinor: number;
  readonly currency: string;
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
  /** CREATED or PENDING and still within its bound (ledger.within_bound). */
  readonly inProgress: boolean;
  readonly refundedMinor: number;
  readonly refundingMinor: number;
  readonly holds: readonly {
    readonly roundId: string;
    readonly amountMinor: number;
    readonly released: boolean;
  }[];
}

export type RefundBlockedReason = 'NOT_CAPTURED' | 'REFUND_IN_PROGRESS' | 'ACCOUNT_UNAVAILABLE';

export interface AdminPaymentDetailDto extends AdminPaymentDto {
  readonly shares: readonly { readonly roundId: string; readonly amountMinor: number }[];
  readonly refunds: readonly Record<string, unknown>[];
  /** The label of the visit's service point (LocalizedText). */
  readonly pointLabel: Readonly<Record<string, string>> | null;
  /** What request_refund would accept now (ledger.refundable_parts); 0 unless captured. */
  readonly refundableMinor: number;
  /** How a maximal refund would be spread: the unallocated part (roundId null) first. */
  readonly refundParts: readonly {
    readonly roundId: string | null;
    readonly amountMinor: number;
  }[];
  readonly refundBlocked: RefundBlockedReason | null;
  readonly findings: readonly ReconciliationFindingDto[];
}

/** What comes with a page of payments, from the same snapshot (ledger.list_payments). */
export interface PaymentListExtras {
  readonly seq: number;
  readonly currentBusinessDay: string;
  /** The day applied; null with `visitId` and no `day`. */
  readonly day: string | null;
}

export interface ReconciliationFindingDto {
  readonly id: string;
  readonly kind: string;
  readonly accountId: string;
  readonly paymentId: string | null;
  readonly refundId: string | null;
  readonly branchId: string | null;
  readonly providerRef: string | null;
  readonly businessDay: string | null;
  readonly details: Readonly<Record<string, unknown>>;
  readonly createdAt: string;
  /** The state its refund is in now (null without one): a settled refund closes REFUND_UNRESOLVED. */
  readonly refundState: string | null;
}

type RawDayReport = Omit<DayReportDto, 'currency'>;

export interface DayReportResult {
  readonly report: DayReportDto;
  readonly branchName: string;
  /** The CSV export in the dialect asked for (`?locale=`, default tr). */
  readonly csv: () => string;
  readonly fileName: string;
}

/**
 * Staff read models for online payments, day-end reports and reconciliation findings
 * (`payments.read`: OWNER and MANAGER; 0012_payments_api.sql).
 */
export class AdminPaymentsService {
  constructor(private readonly db: StaffDatabase) {}

  listBranchPayments(
    token: string | undefined,
    rawBranchId: string,
    rawQuery: unknown,
    correlation?: string,
  ): Promise<Page<AdminPaymentDto> & PaymentListExtras> {
    return this.db.withStaff(token, correlation, async (db, context) => {
      requirePermission(context, 'payments.read');
      const branchId = parseUuid(rawBranchId, 'id');
      const query = parseAdmin(paymentListQuery, rawQuery);
      if ((await db.query('SELECT 1 FROM branches WHERE id = $1', [branchId])).rowCount !== 1) {
        throw notFound('NOT_FOUND');
      }
      return ledgerPage<AdminPaymentDto, PaymentListExtras>(
        db,
        'SELECT ledger.list_payments($3::uuid, $4::date, $1::timestamptz, $2::uuid, $5::integer, $6::text[], $7::uuid) AS r',
        query.cursor,
        [branchId, query.day ?? null, query.limit, query.state ?? null, query.visitId ?? null],
      );
    });
  }

  paymentDetail(
    token: string | undefined,
    rawId: string,
    correlation?: string,
  ): Promise<AdminPaymentDetailDto> {
    return this.db.withStaff(token, correlation, async (db, context) => {
      requirePermission(context, 'payments.read');
      const id = parseUuid(rawId);
      return callOp<AdminPaymentDetailDto>(db, 'SELECT ledger.payment_detail($1::uuid) AS r', [id]);
    });
  }

  dayReport(
    token: string | undefined,
    rawBranchId: string,
    rawQuery: unknown,
    correlation?: string,
  ): Promise<DayReportResult> {
    return this.db.withStaff(token, correlation, async (db, context) => {
      requirePermission(context, 'payments.read');
      const branchId = parseUuid(rawBranchId, 'id');
      const { day, locale } = parseAdmin(dayReportQuery, rawQuery);
      const { rows } = await db.query<{ currency: Currency; name: string }>(
        'SELECT currency, name FROM branches WHERE id = $1',
        [branchId],
      );
      const branch = rows[0];
      if (!branch) throw notFound('NOT_FOUND');
      const raw = await callOp<RawDayReport>(
        db,
        'SELECT ledger.day_report($1::uuid, $2::date) AS r',
        [branchId, day ?? null],
      );
      const report: DayReportDto = { ...raw, currency: branch.currency };
      return {
        report,
        branchName: branch.name,
        csv: () => formatDayReportCsv(report, branch.name, locale satisfies CsvLocale),
        fileName: dayReportFileName(branch.name, report.businessDay),
      };
    });
  }

  listFindings(
    token: string | undefined,
    rawQuery: unknown,
    correlation?: string,
  ): Promise<Page<ReconciliationFindingDto>> {
    return this.db.withStaff(token, correlation, async (db, context) => {
      requirePermission(context, 'payments.read');
      const query = parseAdmin(findingsListQuery, rawQuery);
      return ledgerPage<ReconciliationFindingDto>(
        db,
        'SELECT ledger.list_findings($1::timestamptz, $2::uuid, $3::integer, $4::uuid, $5::uuid, $6::date, $7::boolean) AS r',
        query.cursor,
        [
          query.limit,
          query.paymentId ?? null,
          query.branchId ?? null,
          query.day ?? null,
          query.level === 'account',
        ],
      );
    });
  }
}
