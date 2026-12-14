import { callOp, parseItemNo, reasonBody, type VersionedEntity } from './operations-validation.js';
import { parseIfMatch } from './preconditions.js';
import type { StaffDatabase } from './staff-database.js';
import { requirePermission } from './staff-errors.js';
import { parseAdmin, parseUuid } from './validation.js';

export interface TicketDto extends VersionedEntity {
  readonly id: string;
  readonly state: string;
  readonly roundId: string;
  readonly stationId: string;
  readonly visitId: string;
  readonly pointId: string;
  readonly createdAt: string;
  readonly startedAt: string | null;
  readonly firstStartedAt: string | null;
  readonly readyAt: string | null;
  readonly servedAt: string | null;
  readonly cancelledAt: string | null;
  readonly cancelledBy: string | null;
  readonly cancelReason: string | null;
}

export interface TicketCardDto extends TicketDto {
  readonly round: {
    readonly id: string;
    readonly number: number | null;
    readonly state: string;
    readonly pointLabel: Record<string, string>;
    readonly note: string;
    readonly createdAt: string;
  };
  readonly items: readonly Record<string, unknown>[];
}

/** Ticket state transitions and line/component voiding (0010_operations_api.sql). */
export class TicketsService {
  constructor(private readonly db: StaffDatabase) {}

  advance(
    token: string | undefined,
    rawId: string,
    ifMatch: string | undefined,
    correlation?: string,
  ) {
    return this.db.withStaff(token, correlation, async (db, context) => {
      requirePermission(context, 'orders.manage');
      const id = parseUuid(rawId);
      const version = parseIfMatch(ifMatch);
      return callOp<TicketDto>(db, 'SELECT advance_ticket($1, $2) AS r', [id, version]);
    });
  }

  revert(
    token: string | undefined,
    rawId: string,
    ifMatch: string | undefined,
    correlation?: string,
  ) {
    return this.db.withStaff(token, correlation, async (db, context) => {
      // READY -> IN_PROGRESS needs orders.manage; IN_PROGRESS -> NEW needs orders.void (checked in DB).
      requirePermission(context, 'orders.manage');
      const id = parseUuid(rawId);
      const version = parseIfMatch(ifMatch);
      return callOp<TicketDto>(db, 'SELECT revert_ticket($1, $2) AS r', [id, version]);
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
      // NEW unstarted tickets need orders.manage; started work needs orders.void (checked in DB).
      requirePermission(context, 'orders.manage');
      const id = parseUuid(rawId);
      const version = parseIfMatch(ifMatch);
      const { reason } = parseAdmin(reasonBody, rawBody);
      return callOp<TicketDto>(db, 'SELECT cancel_ticket($1, $2, $3) AS r', [id, version, reason]);
    });
  }

  voidItem(
    token: string | undefined,
    rawId: string,
    rawItemNo: string,
    ifMatch: string | undefined,
    rawBody: unknown,
    correlation?: string,
  ) {
    return this.db.withStaff(token, correlation, async (db, context) => {
      // NEW unstarted tickets need orders.manage; started work needs orders.void (checked in DB).
      requirePermission(context, 'orders.manage');
      const id = parseUuid(rawId);
      const itemNo = parseItemNo(rawItemNo);
      const version = parseIfMatch(ifMatch);
      const { reason } = parseAdmin(reasonBody, rawBody);
      return callOp<TicketCardDto>(db, 'SELECT void_ticket_item($1, $2, $3, $4) AS r', [
        id,
        itemNo,
        version,
        reason,
      ]);
    });
  }
}
