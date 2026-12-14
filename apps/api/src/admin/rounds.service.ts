import {
  callOp,
  parseOptionalBody,
  reasonBody,
  roomApprovalBody,
  settlementBody,
  type VersionedEntity,
} from './operations-validation.js';
import { parseIfMatch } from './preconditions.js';
import type { StaffDatabase } from './staff-database.js';
import { requirePermission } from './staff-errors.js';
import { parseAdmin, parseUuid } from './validation.js';

export interface RoundDto extends VersionedEntity {
  readonly id: string;
  readonly state: string;
  readonly number: number | null;
  readonly businessDay: string;
  readonly branchId: string;
  readonly visitId: string;
  readonly guestId: string;
  readonly pointId: string;
  readonly pointLabel: Record<string, string>;
  readonly paymentMethod: string;
  readonly currency: string;
  readonly totalMinor: number;
  readonly note: string;
  readonly createdAt: string;
  readonly acceptedAt: string | null;
  readonly acceptedBy: string | null;
  readonly approvalRef: string | null;
  readonly completedAt: string | null;
  readonly endedAt: string | null;
  readonly endedBy: string | null;
  readonly endReason: string | null;
  readonly endReasonCode: string | null;
}

/** Round transitions (accept, reject, cancel, manual settlement, room approval). */
export class RoundsService {
  constructor(private readonly db: StaffDatabase) {}

  accept(
    token: string | undefined,
    rawId: string,
    ifMatch: string | undefined,
    correlation?: string,
  ) {
    return this.db.withStaff(token, correlation, async (db, context) => {
      requirePermission(context, 'orders.manage');
      const id = parseUuid(rawId);
      const version = parseIfMatch(ifMatch);
      return callOp<RoundDto>(db, 'SELECT accept_round($1, $2) AS r', [id, version]);
    });
  }

  reject(
    token: string | undefined,
    rawId: string,
    ifMatch: string | undefined,
    rawBody: unknown,
    correlation?: string,
  ) {
    return this.db.withStaff(token, correlation, async (db, context) => {
      requirePermission(context, 'orders.manage');
      const id = parseUuid(rawId);
      const version = parseIfMatch(ifMatch);
      const { reason } = parseAdmin(reasonBody, rawBody);
      return callOp<RoundDto>(db, 'SELECT reject_round($1, $2, $3) AS r', [id, version, reason]);
    });
  }

  cancel(
    token: string | undefined,
    rawId: string,
    ifMatch: string | undefined,
    rawBody: unknown,
    correlation?: string,
  ) {
    return this.db.withStaff(token, correlation, async (db, context) => {
      requirePermission(context, 'orders.void');
      const id = parseUuid(rawId);
      const version = parseIfMatch(ifMatch);
      const { reason } = parseAdmin(reasonBody, rawBody);
      return callOp<RoundDto>(db, 'SELECT cancel_round($1, $2, $3) AS r', [id, version, reason]);
    });
  }

  settlement(
    token: string | undefined,
    rawId: string,
    ifMatch: string | undefined,
    rawBody: unknown,
    correlation?: string,
  ) {
    return this.db.withStaff(token, correlation, async (db, context) => {
      requirePermission(context, 'orders.settle');
      const id = parseUuid(rawId);
      const version = parseIfMatch(ifMatch);
      const { method, amountMinor, reference, force } = parseAdmin(settlementBody, rawBody);
      return callOp<RoundDto>(
        db,
        'SELECT record_manual_settlement($1, $2, $3, $4::bigint, $5, $6) AS r',
        [id, version, method, String(amountMinor), reference, force],
      );
    });
  }

  roomApproval(
    token: string | undefined,
    rawId: string,
    ifMatch: string | undefined,
    rawBody: unknown,
    correlation?: string,
  ) {
    return this.db.withStaff(token, correlation, async (db, context) => {
      requirePermission(context, 'orders.settle');
      const id = parseUuid(rawId);
      const version = parseIfMatch(ifMatch);
      const { reference } = parseOptionalBody(roomApprovalBody, rawBody);
      return callOp<RoundDto>(db, 'SELECT approve_room_round($1, $2, $3) AS r', [
        id,
        version,
        reference,
      ]);
    });
  }
}
