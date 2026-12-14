import { callOp, type VersionedEntity } from './operations-validation.js';
import { parseIfMatch } from './preconditions.js';
import type { StaffDatabase } from './staff-database.js';
import { requirePermission } from './staff-errors.js';
import { parseUuid } from './validation.js';

export interface ServiceCallDto extends VersionedEntity {
  readonly id: string;
  readonly kind: string;
  readonly state: string;
  readonly visitId: string;
  readonly pointId: string;
  readonly createdAt: string;
  readonly acknowledgedAt: string | null;
  readonly acknowledgedBy: string | null;
  readonly doneAt: string | null;
  readonly doneBy: string | null;
  readonly withdrawnAt: string | null;
}

/** Staff actions on guest service calls (acknowledge, done; 0010_operations_api.sql). */
export class CallsService {
  constructor(private readonly db: StaffDatabase) {}

  acknowledge(
    token: string | undefined,
    rawId: string,
    ifMatch: string | undefined,
    correlation?: string,
  ) {
    return this.db.withStaff(token, correlation, async (db, context) => {
      requirePermission(context, 'orders.manage');
      const id = parseUuid(rawId);
      const version = parseIfMatch(ifMatch);
      return callOp<ServiceCallDto>(db, 'SELECT acknowledge_call($1, $2) AS r', [id, version]);
    });
  }

  done(
    token: string | undefined,
    rawId: string,
    ifMatch: string | undefined,
    correlation?: string,
  ) {
    return this.db.withStaff(token, correlation, async (db, context) => {
      requirePermission(context, 'orders.manage');
      const id = parseUuid(rawId);
      const version = parseIfMatch(ifMatch);
      return callOp<ServiceCallDto>(db, 'SELECT finish_call($1, $2) AS r', [id, version]);
    });
  }
}
