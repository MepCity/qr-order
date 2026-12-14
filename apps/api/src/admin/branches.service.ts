import { randomUUID } from 'node:crypto';
import type { Currency } from '@qr/domain';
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
import { createBranchBody, parseAdmin, parseUuid, updateBranchBody } from './validation.js';

export interface BranchDto {
  readonly id: string;
  readonly brandId: string;
  readonly name: string;
  readonly currency: Currency;
  readonly timeZone: string;
  readonly locales: readonly string[];
  readonly defaultLocale: string;
  readonly version: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly archivedAt: string | null;
}

interface BranchRow extends CursorRow {
  id: string;
  brand_id: string;
  name: string;
  currency: Currency;
  time_zone: string;
  locales: string[];
  default_locale: string;
  version: number;
  created_at: Date;
  updated_at: Date;
  archived_at: Date | null;
  cursor_ts: string;
}

const COLS = columnsOf('branches');

const listQuery = z.strictObject({
  brandId: z
    .uuid()
    .transform((value) => value.toLowerCase())
    .optional(),
  ...paginationQueryFields,
});

const sameStrings = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((item, i) => item === b[i]);

const toDto = (row: BranchRow): BranchDto => ({
  id: row.id,
  brandId: row.brand_id,
  name: row.name,
  currency: row.currency,
  timeZone: row.time_zone,
  locales: row.locales,
  defaultLocale: row.default_locale,
  version: row.version,
  createdAt: row.created_at.toISOString(),
  updatedAt: row.updated_at.toISOString(),
  archivedAt: row.archived_at ? row.archived_at.toISOString() : null,
});

export class BranchesService {
  constructor(private readonly db: StaffDatabase) {}

  list(
    token: string | undefined,
    rawQuery: unknown,
    correlation?: string,
  ): Promise<Page<BranchDto>> {
    return this.db.withStaff(token, correlation, async (db, context) => {
      requirePermission(context, 'catalog.read');
      const query = parseAdmin(listQuery, rawQuery);
      const cursor = query.cursor ? decodeCursor(query.cursor) : undefined;
      const where: string[] = [];
      const params: unknown[] = [];
      if (query.brandId) {
        params.push(query.brandId);
        where.push(`brand_id = $${params.length}`);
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
      const { rows } = await db.query<BranchRow>(
        `SELECT ${COLS} FROM branches ${filter} ORDER BY created_at ASC, id ASC LIMIT $${params.length}`,
        params,
      );
      return buildPage(rows, query.limit, toDto);
    });
  }

  get(token: string | undefined, rawId: string, correlation?: string): Promise<BranchDto> {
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
  ): Promise<BranchDto> {
    return this.db.withStaff(token, correlation, async (db, context) => {
      requirePermission(context, 'structure.write');
      const tenantId = context.tenantId;
      if (tenantId === null) throw notFound('NOT_FOUND');
      const input = parseAdmin(createBranchBody, rawBody);
      const key = parseIdempotencyKey(rawKey);
      let id: string;
      if (key) {
        await acquireCreateLock(db, tenantId, 'branches', key);
        id = idempotentResourceId(tenantId, 'branches', key);
        const existing = await this.findById(db, id);
        if (existing) {
          if (
            existing.version === 1 &&
            existing.archived_at === null &&
            existing.brand_id === input.brandId &&
            existing.name === input.name &&
            existing.currency === input.currency &&
            existing.time_zone === input.timeZone &&
            existing.default_locale === input.defaultLocale &&
            sameStrings(existing.locales, input.locales)
          ) {
            return toDto(existing);
          }
          throw conflict('REQUEST_KEY_REUSED');
        }
      } else {
        id = randomUUID();
      }
      if ((await db.query('SELECT 1 FROM brands WHERE id = $1', [input.brandId])).rowCount !== 1) {
        throw notFound('NOT_FOUND');
      }
      const { rows } = await db.query<BranchRow>(
        `INSERT INTO branches
           (tenant_id, id, brand_id, name, currency, time_zone, locales, default_locale)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING ${COLS}`,
        [
          tenantId,
          id,
          input.brandId,
          input.name,
          input.currency,
          input.timeZone,
          input.locales,
          input.defaultLocale,
        ],
      );
      const created = rows[0];
      if (!created) throw new Error('branch insert returned no row');
      return toDto(created);
    });
  }

  update(
    token: string | undefined,
    rawId: string,
    ifMatch: string | undefined,
    rawBody: unknown,
    correlation?: string,
  ): Promise<BranchDto> {
    return this.db.withStaff(token, correlation, async (db, context) => {
      requirePermission(context, 'structure.write');
      const tenantId = context.tenantId;
      if (tenantId === null) throw notFound('NOT_FOUND');
      const id = parseUuid(rawId);
      const expectedVersion = parseIfMatch(ifMatch);
      const input = parseAdmin(updateBranchBody, rawBody);
      // Lock the branch row before checking invariants; never lock visits after the branch.
      const existing = (
        await db.query<{
          brand_id: string;
          locales: string[];
          default_locale: string;
          version: number;
        }>(
          'SELECT brand_id, locales, default_locale, version FROM branches WHERE id = $1 FOR NO KEY UPDATE',
          [id],
        )
      ).rows[0];
      if (!existing) throw notFound('NOT_FOUND');
      if (existing.version !== expectedVersion) expectOneRow(0, true);
      if (input.brandId !== undefined && input.brandId !== existing.brand_id) {
        throw conflict('BRAND_FIXED');
      }
      const nextLocales = input.locales ?? existing.locales;
      const nextDefault = input.defaultLocale ?? existing.default_locale;
      if (!nextLocales.includes(nextDefault)) {
        throw new ApiError(400, 'INVALID_REQUEST', {
          fields: [{ field: 'defaultLocale', reason: 'must be one of locales' }],
        });
      }
      const fields: [string, unknown][] = [
        ['name', input.name],
        ['currency', input.currency],
        ['time_zone', input.timeZone],
        ['locales', input.locales],
        ['default_locale', input.defaultLocale],
      ];
      const sets: string[] = [];
      const params: unknown[] = [];
      for (const [col, value] of fields) {
        if (value === undefined) continue;
        params.push(value);
        sets.push(`${col} = $${params.length}`);
      }
      if (sets.length === 0) {
        throw new ApiError(400, 'INVALID_REQUEST', {
          fields: [{ field: 'body', reason: 'at least one mutable field is required' }],
        });
      }
      params.push(tenantId, id, expectedVersion);
      const { rows, rowCount } = await db.query<BranchRow>(
        `UPDATE branches SET ${sets.join(', ')}
         WHERE tenant_id = $${params.length - 2} AND id = $${params.length - 1} AND version = $${params.length}
         RETURNING ${COLS}`,
        params,
      );
      expectOneRow(rowCount, true);
      const updated = rows[0];
      if (!updated) throw new Error('branch update returned no row');
      return toDto(updated);
    });
  }

  archive(
    token: string | undefined,
    rawId: string,
    ifMatch: string | undefined,
    correlation?: string,
  ): Promise<BranchDto> {
    return this.setArchived(token, rawId, ifMatch, true, correlation);
  }

  restore(
    token: string | undefined,
    rawId: string,
    ifMatch: string | undefined,
    correlation?: string,
  ): Promise<BranchDto> {
    return this.setArchived(token, rawId, ifMatch, false, correlation);
  }

  private setArchived(
    token: string | undefined,
    rawId: string,
    ifMatch: string | undefined,
    archive: boolean,
    correlation?: string,
  ): Promise<BranchDto> {
    return this.db.withStaff(token, correlation, async (db, context) => {
      requirePermission(context, 'structure.write');
      if (context.tenantId === null) throw notFound('NOT_FOUND');
      const row = await toggleArchived<BranchRow>(
        db,
        'branches',
        context.tenantId,
        parseUuid(rawId),
        parseIfMatch(ifMatch),
        archive,
      );
      return toDto(row);
    });
  }

  private async findById(db: PoolClient, id: string): Promise<BranchRow | undefined> {
    const { rows } = await db.query<BranchRow>(`SELECT ${COLS} FROM branches WHERE id = $1`, [id]);
    return rows[0];
  }
}
