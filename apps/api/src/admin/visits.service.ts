import {
  callOp,
  closeVisitBody,
  openVisitBody,
  parseOptionalBody,
  type VersionedEntity,
} from './operations-validation.js';
import { parseIfMatch } from './preconditions.js';
import type { StaffDatabase } from './staff-database.js';
import { requirePermission } from './staff-errors.js';
import { parseAdmin, parseUuid } from './validation.js';

export interface VisitDto extends VersionedEntity {
  readonly id: string;
  readonly pointId: string;
  readonly branchId: string;
  readonly mode: string;
  readonly idleMinutes: number | null;
  readonly openedAt: string;
  readonly openedBy: string | null;
  readonly lastActivityAt: string;
  readonly closedAt: string | null;
  readonly closedBy: string | null;
  readonly closeReason: string | null;
}

export interface ClosedVisitDto extends VisitDto {
  readonly dueMinor: number;
  readonly roomChargeMinor: number;
}

export interface OpenVisitsDto {
  readonly seq: number;
  readonly visits: readonly Record<string, unknown>[];
}

export interface VisitDetailDto {
  readonly seq: number;
  readonly visit: VisitDto;
  readonly currency: string;
  readonly spendMinor: number;
  readonly dueMinor: number;
  readonly payableMinor: number;
  /** What the visit owes back: the sum over its rounds of max(−due, 0). */
  readonly refundDebtMinor: number;
  readonly roomChargeMinor: number;
  readonly rounds: readonly Record<string, unknown>[];
  readonly guests: readonly Record<string, unknown>[];
  readonly calls: readonly Record<string, unknown>[];
}

/** Open bills, bill detail, opening STAFF/STAY visits and closing visits (0010_operations_api.sql). */
export class VisitsService {
  constructor(private readonly db: StaffDatabase) {}

  listOpen(token: string | undefined, rawBranchId: string, correlation?: string) {
    return this.db.withStaff(token, correlation, async (db, context) => {
      requirePermission(context, 'orders.read');
      const branchId = parseUuid(rawBranchId, 'id');
      return callOp<OpenVisitsDto>(db, 'SELECT open_visits($1) AS r', [branchId]);
    });
  }

  detail(token: string | undefined, rawId: string, correlation?: string) {
    return this.db.withStaff(token, correlation, async (db, context) => {
      requirePermission(context, 'orders.read');
      const id = parseUuid(rawId);
      return callOp<VisitDetailDto>(db, 'SELECT visit_detail($1) AS r', [id]);
    });
  }

  open(token: string | undefined, rawPointId: string, rawBody: unknown, correlation?: string) {
    return this.db.withStaff(token, correlation, async (db, context) => {
      requirePermission(context, 'orders.manage');
      const pointId = parseUuid(rawPointId, 'id');
      const { mode } = parseAdmin(openVisitBody, rawBody);
      return callOp<VisitDto>(db, 'SELECT open_visit($1, $2) AS r', [pointId, mode]);
    });
  }

  close(
    token: string | undefined,
    rawId: string,
    ifMatch: string | undefined,
    rawBody: unknown,
    correlation?: string,
  ) {
    return this.db.withStaff(token, correlation, async (db, context) => {
      const input = parseOptionalBody(closeVisitBody, rawBody);
      requirePermission(context, input.force ? 'orders.void' : 'orders.manage');
      const id = parseUuid(rawId);
      const version = parseIfMatch(ifMatch);
      return callOp<ClosedVisitDto>(db, 'SELECT close_visit($1, $2, $3, $4) AS r', [
        id,
        version,
        input.reason,
        input.force,
      ]);
    });
  }
}
