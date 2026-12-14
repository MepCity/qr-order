import { randomUUID } from 'node:crypto';
import { canonicalJson, type LocalizedText, type ServicePointKind } from '@qr/domain';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { ApiError, conflict, notFound } from '../errors.js';
import { columnsOf, toggleArchived } from './archive.js';
import { acquireCreateLock, idempotentResourceId, parseIdempotencyKey } from './idempotency.js';
import {
  archivedPredicate,
  buildPage,
  decodeCursor,
  paginationQueryFields,
  type CursorRow,
  type Page,
} from './pagination.js';
import { parseIfMatch } from './preconditions.js';
import type { StaffDatabase } from './staff-database.js';
import { expectOneRow, requirePermission } from './staff-errors.js';
import { createPointBody, parseAdmin, parseUuid, updatePointBody } from './validation.js';

export interface PointDto {
  readonly id: string;
  readonly branchId: string;
  readonly areaId: string | null;
  readonly kind: ServicePointKind;
  readonly label: LocalizedText;
  readonly version: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly archivedAt: string | null;
}

interface PointRow extends CursorRow {
  id: string;
  branch_id: string;
  area_id: string | null;
  kind: ServicePointKind;
  label: LocalizedText;
  version: number;
  created_at: Date;
  updated_at: Date;
  archived_at: Date | null;
  cursor_ts: string;
}

const COLS = columnsOf('service_points');

const optionalUuid = z
  .uuid()
  .transform((value) => value.toLowerCase())
  .optional();

const listQuery = z.strictObject({
  branchId: optionalUuid,
  areaId: optionalUuid,
  ...paginationQueryFields,
});

const toDto = (row: PointRow): PointDto => ({
  id: row.id,
  branchId: row.branch_id,
  areaId: row.area_id,
  kind: row.kind,
  label: row.label,
  version: row.version,
  createdAt: row.created_at.toISOString(),
  updatedAt: row.updated_at.toISOString(),
  archivedAt: row.archived_at ? row.archived_at.toISOString() : null,
});

async function checkAreaInBranch(db: PoolClient, areaId: string, branchId: string): Promise<void> {
  const { rows } = await db.query<{ branch_id: string }>(
    'SELECT branch_id FROM areas WHERE id = $1',
    [areaId],
  );
  const area = rows[0];
  if (!area) throw notFound('NOT_FOUND');
  if (area.branch_id !== branchId) throw conflict('AREA_BRANCH_MISMATCH');
}

export class PointsService {
  constructor(private readonly db: StaffDatabase) {}

  list(
    token: string | undefined,
    rawQuery: unknown,
    correlation?: string,
  ): Promise<Page<PointDto>> {
    return this.db.withStaff(token, correlation, async (db, context) => {
      requirePermission(context, 'catalog.read');
      const query = parseAdmin(listQuery, rawQuery);
      const cursor = query.cursor ? decodeCursor(query.cursor) : undefined;
      const where: string[] = [];
      const params: unknown[] = [];
      if (query.branchId) {
        params.push(query.branchId);
        where.push(`branch_id = $${params.length}`);
      }
      if (query.areaId) {
        params.push(query.areaId);
        where.push(`area_id = $${params.length}`);
      }
      const archivedSql = archivedPredicate(query.archived);
      if (archivedSql) where.push(archivedSql);
      if (cursor) {
        params.push(cursor.createdAt, cursor.id);
        where.push(
          `(created_at, id) > ($${params.length - 1}::timestamptz, $${params.length}::uuid)`,
        );
      }
      params.push(query.limit + 1);
      const filter = where.length ? `WHERE ${where.join(' AND ')}` : '';
      const { rows } = await db.query<PointRow>(
        `SELECT ${COLS} FROM service_points ${filter} ORDER BY created_at ASC, id ASC LIMIT $${params.length}`,
        params,
      );
      return buildPage(rows, query.limit, toDto);
    });
  }

  get(token: string | undefined, rawId: string, correlation?: string): Promise<PointDto> {
    return this.db.withStaff(token, correlation, async (db, context) => {
      requirePermission(context, 'catalog.read');
      const row = await this.findById(db, parseUuid(rawId));
      if (!row) throw notFound('NOT_FOUND');
      return toDto(row);
    });
  }

  create(
    token: string | undefined,
    rawBody: unknown,
    rawKey: string | undefined,
    correlation?: string,
  ): Promise<PointDto> {
    return this.db.withStaff(token, correlation, async (db, context) => {
      requirePermission(context, 'structure.write');
      const tenantId = context.tenantId;
      if (tenantId === null) throw notFound('NOT_FOUND');
      const input = parseAdmin(createPointBody, rawBody);
      const key = parseIdempotencyKey(rawKey);
      let id: string;
      if (key) {
        await acquireCreateLock(db, tenantId, 'points', key);
        id = idempotentResourceId(tenantId, 'points', key);
        const existing = await this.findById(db, id);
        if (existing) {
          if (
            existing.version === 1 &&
            existing.archived_at === null &&
            existing.branch_id === input.branchId &&
            existing.area_id === input.areaId &&
            existing.kind === input.kind &&
            canonicalJson(existing.label) === canonicalJson(input.label)
          ) {
            return toDto(existing);
          }
          throw conflict('REQUEST_KEY_REUSED');
        }
      } else {
        id = randomUUID();
      }
      if (
        (await db.query('SELECT 1 FROM branches WHERE id = $1', [input.branchId])).rowCount !== 1
      ) {
        throw notFound('NOT_FOUND');
      }
      if (input.areaId !== null) await checkAreaInBranch(db, input.areaId, input.branchId);
      const { rows } = await db.query<PointRow>(
        `INSERT INTO service_points (tenant_id, id, branch_id, area_id, kind, label)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING ${COLS}`,
        [tenantId, id, input.branchId, input.areaId, input.kind, JSON.stringify(input.label)],
      );
      const created = rows[0];
      if (!created) throw new Error('service point insert returned no row');
      return toDto(created);
    });
  }

  update(
    token: string | undefined,
    rawId: string,
    ifMatch: string | undefined,
    rawBody: unknown,
    correlation?: string,
  ): Promise<PointDto> {
    return this.db.withStaff(token, correlation, async (db, context) => {
      requirePermission(context, 'structure.write');
      const tenantId = context.tenantId;
      if (tenantId === null) throw notFound('NOT_FOUND');
      const id = parseUuid(rawId);
      const expectedVersion = parseIfMatch(ifMatch);
      const input = parseAdmin(updatePointBody, rawBody);
      const existing = (
        await db.query<{ branch_id: string; version: number }>(
          'SELECT branch_id, version FROM service_points WHERE id = $1 FOR NO KEY UPDATE',
          [id],
        )
      ).rows[0];
      if (!existing) throw notFound('NOT_FOUND');
      if (existing.version !== expectedVersion) expectOneRow(0, true);
      if (input.branchId !== undefined && input.branchId !== existing.branch_id) {
        throw conflict('BRANCH_FIXED');
      }
      if (input.areaId !== undefined && input.areaId !== null) {
        await checkAreaInBranch(db, input.areaId, existing.branch_id);
      }
      const sets: string[] = [];
      const params: unknown[] = [];
      if (input.areaId !== undefined) {
        params.push(input.areaId);
        sets.push(`area_id = $${params.length}`);
      }
      if (input.kind !== undefined) {
        params.push(input.kind);
        sets.push(`kind = $${params.length}`);
      }
      if (input.label !== undefined) {
        params.push(JSON.stringify(input.label));
        sets.push(`label = $${params.length}`);
      }
      if (sets.length === 0) {
        throw new ApiError(400, 'INVALID_REQUEST', {
          fields: [{ field: 'body', reason: 'at least one mutable field is required' }],
        });
      }
      params.push(tenantId, id, expectedVersion);
      const { rows, rowCount } = await db.query<PointRow>(
        `UPDATE service_points SET ${sets.join(', ')}
         WHERE tenant_id = $${params.length - 2} AND id = $${params.length - 1} AND version = $${params.length}
         RETURNING ${COLS}`,
        params,
      );
      expectOneRow(rowCount, true);
      const updated = rows[0];
      if (!updated) throw new Error('service point update returned no row');
      return toDto(updated);
    });
  }

  archive(
    token: string | undefined,
    rawId: string,
    ifMatch: string | undefined,
    correlation?: string,
  ): Promise<PointDto> {
    return this.setArchived(token, rawId, ifMatch, true, correlation);
  }

  restore(
    token: string | undefined,
    rawId: string,
    ifMatch: string | undefined,
    correlation?: string,
  ): Promise<PointDto> {
    return this.setArchived(token, rawId, ifMatch, false, correlation);
  }

  private setArchived(
    token: string | undefined,
    rawId: string,
    ifMatch: string | undefined,
    archive: boolean,
    correlation?: string,
  ): Promise<PointDto> {
    return this.db.withStaff(token, correlation, async (db, context) => {
      requirePermission(context, 'structure.write');
      if (context.tenantId === null) throw notFound('NOT_FOUND');
      const row = await toggleArchived<PointRow>(
        db,
        'service_points',
        context.tenantId,
        parseUuid(rawId),
        parseIfMatch(ifMatch),
        archive,
      );
      return toDto(row);
    });
  }

  private async findById(db: PoolClient, id: string): Promise<PointRow | undefined> {
    const { rows } = await db.query<PointRow>(`SELECT ${COLS} FROM service_points WHERE id = $1`, [
      id,
    ]);
    return rows[0];
  }
}
