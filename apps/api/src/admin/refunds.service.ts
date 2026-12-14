import type { PoolClient } from 'pg';
import { notFound } from '../errors.js';
import { beginCreate, requireIdempotencyKey } from './idempotency.js';
import { branchLedgerListQuery, ledgerPage } from './ledger-pages.js';
import { callOp, type VersionedEntity } from './operations-validation.js';
import type { Page } from './pagination.js';
import { manualRefundBody, requestRefundBody, resolveRefundBody } from './payments-validation.js';
import { parseIfMatch } from './preconditions.js';
import type { StaffDatabase } from './staff-database.js';
import { requirePermission } from './staff-errors.js';
import { parseAdmin, parseUuid } from './validation.js';

export interface AdminRefundDto extends VersionedEntity {
  readonly id: string;
  readonly state: string;
  readonly source: string;
  readonly method: string;
  readonly paymentId: string | null;
  readonly branchId: string;
  readonly visitId: string;
  readonly amountMinor: number;
  readonly unallocatedMinor: number;
  readonly currency: string;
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

/**
 * Staff refund operations (`payments.refund` for writes, `payments.read` for lists;
 * 0012_payments_api.sql): provider refund requests, till manual refunds, manual resolution of
 * UNKNOWN refunds (decision 60), and branch refund listings.
 */
export class AdminRefundsService {
  constructor(private readonly db: StaffDatabase) {}

  requestRefund(
    token: string | undefined,
    rawPaymentId: string,
    ifMatch: string | undefined,
    rawBody: unknown,
    rawKey?: string,
    correlation?: string,
  ): Promise<AdminRefundDto> {
    return this.db.withStaff(token, correlation, async (db, context) => {
      requirePermission(context, 'payments.refund');
      const tenantId = context.tenantId;
      if (tenantId === null) throw notFound('NOT_FOUND');
      const paymentId = parseUuid(rawPaymentId);
      const expectedVersion = parseIfMatch(ifMatch);
      const input = parseAdmin(requestRefundBody, rawBody);
      const key = requireIdempotencyKey(rawKey);
      const request = await beginCreate(db, tenantId, 'refunds', key, {
        params: { paymentId },
        body: input,
      });
      if (request.replay !== undefined) return refundDetail(db, request.replay);
      const refund = await callOp<AdminRefundDto>(
        db,
        'SELECT ledger.request_refund($1::uuid, $2::integer, $3::bigint, $4) AS r',
        [paymentId, expectedVersion, String(input.amountMinor), input.reason],
      );
      await request.record(refund.id);
      return refund;
    });
  }

  recordManualRefund(
    token: string | undefined,
    rawRoundId: string,
    ifMatch: string | undefined,
    rawBody: unknown,
    rawKey?: string,
    correlation?: string,
  ): Promise<AdminRefundDto> {
    return this.db.withStaff(token, correlation, async (db, context) => {
      requirePermission(context, 'payments.refund');
      const tenantId = context.tenantId;
      if (tenantId === null) throw notFound('NOT_FOUND');
      const roundId = parseUuid(rawRoundId);
      const expectedVersion = parseIfMatch(ifMatch);
      const input = parseAdmin(manualRefundBody, rawBody);
      const key = requireIdempotencyKey(rawKey);
      const request = await beginCreate(db, tenantId, 'manual-refunds', key, {
        params: { roundId },
        body: input,
      });
      if (request.replay !== undefined) return refundDetail(db, request.replay);
      const refund = await callOp<AdminRefundDto>(
        db,
        'SELECT ledger.record_manual_refund($1::uuid, $2::integer, $3, $4::bigint, $5, $6) AS r',
        [
          roundId,
          expectedVersion,
          input.method,
          String(input.amountMinor),
          input.reason,
          input.reference,
        ],
      );
      await request.record(refund.id);
      return refund;
    });
  }

  resolveRefund(
    token: string | undefined,
    rawRefundId: string,
    ifMatch: string | undefined,
    rawBody: unknown,
    correlation?: string,
  ): Promise<AdminRefundDto> {
    return this.db.withStaff(token, correlation, async (db, context) => {
      requirePermission(context, 'payments.refund');
      const refundId = parseUuid(rawRefundId);
      const expectedVersion = parseIfMatch(ifMatch);
      const input = parseAdmin(resolveRefundBody, rawBody);
      return callOp<AdminRefundDto>(
        db,
        'SELECT ledger.resolve_refund($1::uuid, $2::integer, $3, $4) AS r',
        [refundId, expectedVersion, input.outcome, input.reason],
      );
    });
  }

  listBranchRefunds(
    token: string | undefined,
    rawBranchId: string,
    rawQuery: unknown,
    correlation?: string,
  ): Promise<Page<AdminRefundDto>> {
    return this.db.withStaff(token, correlation, async (db, context) => {
      requirePermission(context, 'payments.read');
      const branchId = parseUuid(rawBranchId, 'id');
      const query = parseAdmin(branchLedgerListQuery, rawQuery);
      if ((await db.query('SELECT 1 FROM branches WHERE id = $1', [branchId])).rowCount !== 1) {
        throw notFound('NOT_FOUND');
      }
      return ledgerPage<AdminRefundDto>(
        db,
        'SELECT ledger.list_refunds($3::uuid, $4::date, $1::timestamptz, $2::uuid, $5::integer) AS r',
        query.cursor,
        [branchId, query.day ?? null, query.limit],
      );
    });
  }
}

/**
 * A refund by the id an earlier request recorded (a replay of a refund-creating request), as the
 * create answered it: ledger.refund_detail (payments.read, the staff tenant); 404 if gone.
 */
function refundDetail(db: PoolClient, refundId: string): Promise<AdminRefundDto> {
  return callOp<AdminRefundDto>(db, 'SELECT ledger.refund_detail($1::uuid) AS r', [refundId]);
}
