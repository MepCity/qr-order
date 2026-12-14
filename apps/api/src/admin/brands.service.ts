import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { conflict, notFound } from '../errors.js';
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
import { createBrandBody, parseAdmin, parseUuid, updateBrandBody } from './validation.js';

export interface BrandDto {
  readonly id: string;
  readonly name: string;
  readonly theme: string;
  readonly version: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly archivedAt: string | null;
}

interface BrandRow extends CursorRow {
  id: string;
  name: string;
  theme: string;
  version: number;
  created_at: Date;
  updated_at: Date;
  archived_at: Date | null;
  cursor_ts: string;
}

const COLS = columnsOf('brands');

const listQuery = z.strictObject({ ...paginationQueryFields });

const toDto = (row: BrandRow): BrandDto => ({
  id: row.id,
  name: row.name,
  theme: row.theme,
  version: row.version,
  createdAt: row.created_at.toISOString(),
  updatedAt: row.updated_at.toISOString(),
  archivedAt: row.archived_at ? row.archived_at.toISOString() : null,
});

export class BrandsService {
  constructor(private readonly db: StaffDatabase) {}

  list(
    token: string | undefined,
    rawQuery: unknown,
    correlation?: string,
  ): Promise<Page<BrandDto>> {
    return this.db.withStaff(token, correlation, async (db, context) => {
      requirePermission(context, 'catalog.read');
      const query = parseAdmin(listQuery, rawQuery);
      const cursor = query.cursor ? decodeCursor(query.cursor) : undefined;
      const where: string[] = [];
      const params: unknown[] = [];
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
      const { rows } = await db.query<BrandRow>(
        `SELECT ${COLS} FROM brands ${filter} ORDER BY created_at ASC, id ASC LIMIT $${params.length}`,
        params,
      );
      return buildPage(rows, query.limit, toDto);
    });
  }

  get(token: string | undefined, rawId: string, correlation?: string): Promise<BrandDto> {
    return this.db.withStaff(token, correlation, async (db, context) => {
      requirePermission(context, 'catalog.read');
      const id = parseUuid(rawId);
      const row = await this.findById(db, id);
      if (!row) throw notFound('NOT_FOUND');
      return toDto(row);
    });
  }

  create(
    token: string | undefined,
    rawBody: unknown,
    rawKey: string | undefined,
    correlation?: string,
  ): Promise<BrandDto> {
    return this.db.withStaff(token, correlation, async (db, context) => {
      requirePermission(context, 'structure.write');
      const tenantId = context.tenantId;
      if (tenantId === null) throw notFound('NOT_FOUND');
      const input = parseAdmin(createBrandBody, rawBody);
      const key = parseIdempotencyKey(rawKey);
      let id: string;
      if (key) {
        await acquireCreateLock(db, tenantId, 'brands', key);
        id = idempotentResourceId(tenantId, 'brands', key);
        const existing = await this.findById(db, id);
        if (existing) {
          if (
            existing.version === 1 &&
            existing.archived_at === null &&
            existing.name === input.name &&
            existing.theme === input.theme
          ) {
            return toDto(existing);
          }
          throw conflict('REQUEST_KEY_REUSED');
        }
      } else {
        id = randomUUID();
      }
      const { rows } = await db.query<BrandRow>(
        `INSERT INTO brands (tenant_id, id, name, theme) VALUES ($1, $2, $3, $4) RETURNING ${COLS}`,
        [tenantId, id, input.name, input.theme],
      );
      const created = rows[0];
      if (!created) throw new Error('brand insert returned no row');
      return toDto(created);
    });
  }

  update(
    token: string | undefined,
    rawId: string,
    ifMatch: string | undefined,
    rawBody: unknown,
    correlation?: string,
  ): Promise<BrandDto> {
    return this.db.withStaff(token, correlation, async (db, context) => {
      requirePermission(context, 'structure.write');
      const tenantId = context.tenantId;
      if (tenantId === null) throw notFound('NOT_FOUND');
      const id = parseUuid(rawId);
      const expectedVersion = parseIfMatch(ifMatch);
      const input = parseAdmin(updateBrandBody, rawBody);
      const sets: string[] = [];
      const params: unknown[] = [];
      if (input.name !== undefined) {
        params.push(input.name);
        sets.push(`name = $${params.length}`);
      }
      if (input.theme !== undefined) {
        params.push(input.theme);
        sets.push(`theme = $${params.length}`);
      }
      params.push(tenantId, id, expectedVersion);
      const { rows, rowCount } = await db.query<BrandRow>(
        `UPDATE brands SET ${sets.join(', ')}
         WHERE tenant_id = $${params.length - 2} AND id = $${params.length - 1} AND version = $${params.length}
         RETURNING ${COLS}`,
        params,
      );
      const exists =
        rowCount === 1
          ? true
          : (await db.query('SELECT 1 FROM brands WHERE id = $1', [id])).rowCount === 1;
      expectOneRow(rowCount, exists);
      const updated = rows[0];
      if (!updated) throw new Error('brand update returned no row');
      return toDto(updated);
    });
  }

  archive(
    token: string | undefined,
    rawId: string,
    ifMatch: string | undefined,
    correlation?: string,
  ): Promise<BrandDto> {
    return this.setArchived(token, rawId, ifMatch, true, correlation);
  }

  restore(
    token: string | undefined,
    rawId: string,
    ifMatch: string | undefined,
    correlation?: string,
  ): Promise<BrandDto> {
    return this.setArchived(token, rawId, ifMatch, false, correlation);
  }

  private setArchived(
    token: string | undefined,
    rawId: string,
    ifMatch: string | undefined,
    archive: boolean,
    correlation?: string,
  ): Promise<BrandDto> {
    return this.db.withStaff(token, correlation, async (db, context) => {
      requirePermission(context, 'structure.write');
      if (context.tenantId === null) throw notFound('NOT_FOUND');
      const row = await toggleArchived<BrandRow>(
        db,
        'brands',
        context.tenantId,
        parseUuid(rawId),
        parseIfMatch(ifMatch),
        archive,
      );
      return toDto(row);
    });
  }

  private async findById(db: PoolClient, id: string): Promise<BrandRow | undefined> {
    const { rows } = await db.query<BrandRow>(`SELECT ${COLS} FROM brands WHERE id = $1`, [id]);
    return rows[0];
  }
}
