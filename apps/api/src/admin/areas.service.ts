import { randomUUID } from 'node:crypto';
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
import { createAreaBody, parseAdmin, parseUuid, updateAreaBody } from './validation.js';

export interface AreaDto {
  readonly id: string;
  readonly branchId: string;
  readonly name: string;
  readonly version: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly archivedAt: string | null;
}

interface AreaRow extends CursorRow {
  id: string;
  branch_id: string;
  name: string;
  version: number;
  created_at: Date;
  updated_at: Date;
  archived_at: Date | null;
  cursor_ts: string;
}

const COLS = columnsOf('areas');

const listQuery = z.strictObject({
  branchId: z
    .uuid()
    .transform((value) => value.toLowerCase())
    .optional(),
  ...paginationQueryFields,
});

const toDto = (row: AreaRow): AreaDto => ({
  id: row.id,
  branchId: row.branch_id,
  name: row.name,
  version: row.version,
  createdAt: row.created_at.toISOString(),
  updatedAt: row.updated_at.toISOString(),
  archivedAt: row.archived_at ? row.archived_at.toISOString() : null,
});

export class AreasService {
  constructor(private readonly db: StaffDatabase) {}

  list(token: string | undefined, rawQuery: unknown, correlation?: string): Promise<Page<AreaDto>> {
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
      const { rows } = await db.query<AreaRow>(
        `SELECT ${COLS} FROM areas ${filter} ORDER BY created_at ASC, id ASC LIMIT $${params.length}`,
        params,
      );
      return buildPage(rows, query.limit, toDto);
    });
  }

  get(token: string | undefined, rawId: string, correlation?: string): Promise<AreaDto> {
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
  ): Promise<AreaDto> {
    return this.db.withStaff(token, correlation, async (db, context) => {
      requirePermission(context, 'structure.write');
      const tenantId = context.tenantId;
      if (tenantId === null) throw notFound('NOT_FOUND');
      const input = parseAdmin(createAreaBody, rawBody);
      const key = parseIdempotencyKey(rawKey);
      let id: string;
      if (key) {
        await acquireCreateLock(db, tenantId, 'areas', key);
        id = idempotentResourceId(tenantId, 'areas', key);
        const existing = await this.findById(db, id);
        if (existing) {
          if (
            existing.version === 1 &&
            existing.archived_at === null &&
            existing.branch_id === input.branchId &&
            existing.name === input.name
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
      const { rows } = await db.query<AreaRow>(
        `INSERT INTO areas (tenant_id, id, branch_id, name) VALUES ($1, $2, $3, $4) RETURNING ${COLS}`,
        [tenantId, id, input.branchId, input.name],
      );
      const created = rows[0];
      if (!created) throw new Error('area insert returned no row');
      return toDto(created);
    });
  }

  update(
    token: string | undefined,
    rawId: string,
    ifMatch: string | undefined,
    rawBody: unknown,
    correlation?: string,
  ): Promise<AreaDto> {
    return this.db.withStaff(token, correlation, async (db, context) => {
      requirePermission(context, 'structure.write');
      const tenantId = context.tenantId;
      if (tenantId === null) throw notFound('NOT_FOUND');
      const id = parseUuid(rawId);
      const expectedVersion = parseIfMatch(ifMatch);
      const input = parseAdmin(updateAreaBody, rawBody);
      const existing = (
        await db.query<{ branch_id: string; version: number }>(
          'SELECT branch_id, version FROM areas WHERE id = $1 FOR NO KEY UPDATE',
          [id],
        )
      ).rows[0];
      if (!existing) throw notFound('NOT_FOUND');
      if (existing.version !== expectedVersion) expectOneRow(0, true);
      if (input.branchId !== undefined && input.branchId !== existing.branch_id) {
        throw conflict('BRANCH_FIXED');
      }
      if (input.name === undefined) {
        throw new ApiError(400, 'INVALID_REQUEST', {
          fields: [{ field: 'body', reason: 'at least one mutable field is required' }],
        });
      }
      const { rows, rowCount } = await db.query<AreaRow>(
        `UPDATE areas SET name = $1
         WHERE tenant_id = $2 AND id = $3 AND version = $4 RETURNING ${COLS}`,
        [input.name, tenantId, id, expectedVersion],
      );
      expectOneRow(rowCount, true);
      const updated = rows[0];
      if (!updated) throw new Error('area update returned no row');
      return toDto(updated);
    });
  }

  archive(
    token: string | undefined,
    rawId: string,
    ifMatch: string | undefined,
    correlation?: string,
  ): Promise<AreaDto> {
    return this.setArchived(token, rawId, ifMatch, true, correlation);
  }

  restore(
    token: string | undefined,
    rawId: string,
    ifMatch: string | undefined,
    correlation?: string,
  ): Promise<AreaDto> {
    return this.setArchived(token, rawId, ifMatch, false, correlation);
  }

  private setArchived(
    token: string | undefined,
    rawId: string,
    ifMatch: string | undefined,
    archive: boolean,
    correlation?: string,
  ): Promise<AreaDto> {
    return this.db.withStaff(token, correlation, async (db, context) => {
      requirePermission(context, 'structure.write');
      if (context.tenantId === null) throw notFound('NOT_FOUND');
      const row = await toggleArchived<AreaRow>(
        db,
        'areas',
        context.tenantId,
        parseUuid(rawId),
        parseIfMatch(ifMatch),
        archive,
      );
      return toDto(row);
    });
  }

  private async findById(db: PoolClient, id: string): Promise<AreaRow | undefined> {
    const { rows } = await db.query<AreaRow>(`SELECT ${COLS} FROM areas WHERE id = $1`, [id]);
    return rows[0];
  }
}
