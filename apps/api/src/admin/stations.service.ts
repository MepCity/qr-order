import { PRODUCT_ID_PATTERN } from '@qr/domain';
import { notFound } from '../errors.js';
import { beginCreate, parseIdempotencyKey } from './idempotency.js';
import { parseSlug } from './menu-validation.js';
import {
  callOp,
  createStationBody,
  deleteStationRouteQuery,
  parseOptionalBody,
  setStationRouteBody,
  stockOutBody,
  updateStationBody,
  type VersionedEntity,
} from './operations-validation.js';
import { parseIfMatch } from './preconditions.js';
import type { StaffDatabase } from './staff-database.js';
import { requirePermission } from './staff-errors.js';
import { parseAdmin, parseUuid } from './validation.js';

export interface StationDto extends VersionedEntity {
  readonly id: string;
  readonly branchId: string;
  readonly name: string;
  readonly position: number;
  readonly createdAt: string;
  readonly archivedAt: string | null;
}

export interface StationListDto {
  readonly seq: number;
  readonly stations: readonly StationDto[];
  readonly routes: readonly {
    readonly id: string;
    readonly areaId: string | null;
    readonly routingKey: string | null;
    readonly stationId: string;
  }[];
  readonly stockOuts: readonly {
    readonly productId: string;
    readonly until: string | null;
    readonly createdBy: string | null;
    readonly createdAt: string;
  }[];
}

export interface StationRouteDto {
  readonly id: string;
  readonly branchId: string;
  readonly areaId: string | null;
  readonly routingKey: string | null;
  readonly stationId: string;
}

export interface DeleteRouteDto {
  readonly branchId: string;
  readonly areaId: string | null;
  readonly routingKey: string | null;
  readonly removed: boolean;
}

export interface StockOutDto {
  readonly branchId: string;
  readonly productId: string;
  readonly until: string | null;
  readonly createdBy: string | null;
  readonly createdAt: string;
}

export interface ClearStockOutDto {
  readonly branchId: string;
  readonly productId: string;
  readonly removed: boolean;
}

/** Stations, routing rules and branch stock-outs; delegates all rules to 0010_operations_api.sql. */
export class StationsService {
  constructor(private readonly db: StaffDatabase) {}

  list(token: string | undefined, rawBranchId: string, correlation?: string) {
    return this.db.withStaff(token, correlation, async (db, context) => {
      requirePermission(context, 'orders.read');
      const branchId = parseUuid(rawBranchId, 'id');
      return callOp<StationListDto>(db, 'SELECT list_stations($1) AS r', [branchId]);
    });
  }

  create(
    token: string | undefined,
    rawBranchId: string,
    rawBody: unknown,
    rawKey?: string,
    correlation?: string,
  ) {
    return this.db.withStaff(token, correlation, async (db, context) => {
      requirePermission(context, 'stations.write');
      const tenantId = context.tenantId;
      if (tenantId === null) throw notFound('NOT_FOUND');
      const branchId = parseUuid(rawBranchId, 'id');
      const input = parseAdmin(createStationBody, rawBody);
      const key = parseIdempotencyKey(rawKey);
      const request = await beginCreate(db, tenantId, 'stations', key, {
        params: { branchId },
        body: input,
      });
      if (request.replay !== undefined) {
        const list = await callOp<StationListDto>(db, 'SELECT list_stations($1) AS r', [branchId]);
        const found = list.stations.find((s) => s.id === request.replay);
        if (!found) throw notFound('NOT_FOUND');
        return found;
      }
      const created = await callOp<StationDto>(db, 'SELECT create_station($1, $2, $3) AS r', [
        branchId,
        input.name,
        input.position,
      ]);
      await request.record(created.id);
      return created;
    });
  }

  update(
    token: string | undefined,
    rawId: string,
    ifMatch: string | undefined,
    rawBody: unknown,
    correlation?: string,
  ) {
    return this.db.withStaff(token, correlation, async (db, context) => {
      requirePermission(context, 'stations.write');
      const id = parseUuid(rawId);
      const expectedVersion = parseIfMatch(ifMatch);
      const input = parseAdmin(updateStationBody, rawBody);
      return callOp<StationDto>(db, 'SELECT update_station($1, $2, $3, $4) AS r', [
        id,
        expectedVersion,
        input.name ?? null,
        input.position ?? null,
      ]);
    });
  }

  archive(
    token: string | undefined,
    rawId: string,
    ifMatch: string | undefined,
    correlation?: string,
  ) {
    return this.db.withStaff(token, correlation, async (db, context) => {
      requirePermission(context, 'stations.write');
      const id = parseUuid(rawId);
      const expectedVersion = parseIfMatch(ifMatch);
      return callOp<StationDto>(db, 'SELECT archive_station($1, $2) AS r', [id, expectedVersion]);
    });
  }

  setRoute(token: string | undefined, rawBranchId: string, rawBody: unknown, correlation?: string) {
    return this.db.withStaff(token, correlation, async (db, context) => {
      requirePermission(context, 'stations.write');
      const branchId = parseUuid(rawBranchId, 'id');
      const input = parseAdmin(setStationRouteBody, rawBody);
      return callOp<StationRouteDto>(db, 'SELECT set_station_route($1, $2, $3, $4) AS r', [
        branchId,
        input.areaId,
        input.routingKey,
        input.stationId,
      ]);
    });
  }

  deleteRoute(
    token: string | undefined,
    rawBranchId: string,
    rawQuery: unknown,
    correlation?: string,
  ) {
    return this.db.withStaff(token, correlation, async (db, context) => {
      requirePermission(context, 'stations.write');
      const branchId = parseUuid(rawBranchId, 'id');
      const query = parseAdmin(deleteStationRouteQuery, rawQuery);
      return callOp<DeleteRouteDto>(db, 'SELECT delete_station_route($1, $2, $3) AS r', [
        branchId,
        query.areaId ?? null,
        query.routingKey ?? null,
      ]);
    });
  }

  setStockOut(
    token: string | undefined,
    rawBranchId: string,
    rawProductId: string,
    rawBody: unknown,
    correlation?: string,
  ) {
    return this.db.withStaff(token, correlation, async (db, context) => {
      requirePermission(context, 'orders.manage');
      const branchId = parseUuid(rawBranchId, 'id');
      const productId = parseSlug(rawProductId, PRODUCT_ID_PATTERN, 'productId');
      const input = parseOptionalBody(stockOutBody, rawBody);
      return callOp<StockOutDto>(db, 'SELECT set_stock_out($1, $2, $3::timestamptz) AS r', [
        branchId,
        productId,
        input.until,
      ]);
    });
  }

  clearStockOut(
    token: string | undefined,
    rawBranchId: string,
    rawProductId: string,
    correlation?: string,
  ) {
    return this.db.withStaff(token, correlation, async (db, context) => {
      requirePermission(context, 'orders.manage');
      const branchId = parseUuid(rawBranchId, 'id');
      const productId = parseSlug(rawProductId, PRODUCT_ID_PATTERN, 'productId');
      return callOp<ClearStockOutDto>(db, 'SELECT clear_stock_out($1, $2) AS r', [
        branchId,
        productId,
      ]);
    });
  }
}
