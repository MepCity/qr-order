import { boardQuery, callOp, feedQuery } from './operations-validation.js';
import type { StaffDatabase } from './staff-database.js';
import { requirePermission } from './staff-errors.js';
import { parseAdmin, parseUuid } from './validation.js';

export interface FeedEventDto {
  readonly seq: number;
  readonly kind: string;
  readonly entityId: string;
  readonly visitId: string | null;
  readonly stationId: string | null;
  readonly at: string;
}

export interface FeedPageDto {
  readonly seq: number;
  readonly reset: boolean;
  readonly more: boolean;
  readonly events: readonly FeedEventDto[];
}

/** Operations read models: station board, pass, inbox and plain feed read (0010_operations_api.sql). */
export class BoardsService {
  constructor(private readonly db: StaffDatabase) {}

  stationBoard(
    token: string | undefined,
    rawBranchId: string,
    rawQuery: unknown,
    correlation?: string,
  ) {
    return this.db.withStaff(token, correlation, async (db, context) => {
      requirePermission(context, 'orders.read');
      const branchId = parseUuid(rawBranchId, 'id');
      const query = parseAdmin(boardQuery, rawQuery);
      return callOp<Record<string, unknown>>(db, 'SELECT station_board($1, $2) AS r', [
        branchId,
        query.station ?? null,
      ]);
    });
  }

  passBoard(token: string | undefined, rawBranchId: string, correlation?: string) {
    return this.db.withStaff(token, correlation, async (db, context) => {
      requirePermission(context, 'orders.read');
      const branchId = parseUuid(rawBranchId, 'id');
      return callOp<Record<string, unknown>>(db, 'SELECT pass_board($1) AS r', [branchId]);
    });
  }

  inbox(token: string | undefined, rawBranchId: string, correlation?: string) {
    return this.db.withStaff(token, correlation, async (db, context) => {
      requirePermission(context, 'orders.read');
      const branchId = parseUuid(rawBranchId, 'id');
      return callOp<Record<string, unknown>>(db, 'SELECT inbox($1) AS r', [branchId]);
    });
  }

  feed(token: string | undefined, rawBranchId: string, rawQuery: unknown, correlation?: string) {
    return this.db.withStaff(token, correlation, async (db, context) => {
      requirePermission(context, 'orders.read');
      const branchId = parseUuid(rawBranchId, 'id');
      const query = parseAdmin(feedQuery, rawQuery);
      return callOp<FeedPageDto>(db, 'SELECT feed_read($1, $2::bigint, $3) AS r', [
        branchId,
        query.after,
        query.limit,
      ]);
    });
  }
}
