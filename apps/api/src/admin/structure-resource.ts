import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { z } from 'zod';
import { conflict, notFound } from '../errors.js';
import { columnsOf, toggleArchived, type ArchivableTable } from './archive.js';
import { acquireCreateLock, idempotentResourceId, parseIdempotencyKey } from './idempotency.js';
import {
  archivedPredicate,
  buildPage,
  decodeCursor,
  type ArchivedMode,
  type CursorRow,
  type Page,
} from './pagination.js';
import { parseIfMatch } from './preconditions.js';
import type { StaffDatabase } from './staff-database.js';
import { requirePermission } from './staff-errors.js';
import { parseAdmin, parseUuid } from './validation.js';

/** What every structure row carries besides its own columns (archive.ts selects them all). */
export interface StructureRow extends CursorRow {
  readonly version: number;
  readonly created_at: Date;
  readonly updated_at: Date;
  readonly archived_at: Date | null;
}

/** The pagination fields every list query has (paginationQueryFields). */
export interface ListQuery {
  readonly archived: ArchivedMode;
  readonly limit: number;
  readonly cursor?: string | undefined;
}

/** A parent column a list may be filtered by. */
export type FilterColumn = 'brand_id' | 'branch_id' | 'area_id';

/**
 * The fixed description of one structure resource. Every identifier the helper puts into SQL
 * comes from here (or from the service's own literals): the table, its column list (archive.ts),
 * the filter and update columns. Request data only ever reaches SQL as parameters.
 */
export interface StructureDescriptor<Row extends StructureRow, Dto, Q extends ListQuery, C> {
  readonly table: ArchivableTable;
  /** Idempotency scope of creates: keys of different resources never meet. */
  readonly resource: 'brands' | 'branches' | 'areas' | 'points';
  readonly listQuery: z.ZodType<Q>;
  /** The equality filters of a parsed list query; an undefined value applies no filter. */
  readonly filters: (query: Q) => readonly (readonly [FilterColumn, string | undefined])[];
  /** The columns update() may set. */
  readonly updatable: readonly C[];
  readonly toDto: (row: Row) => Dto;
}

/** How a create checks a replay and writes a new row; everything else is common. */
export interface CreateSpec<Row, Input> {
  readonly body: z.ZodType<Input>;
  /** Whether the stored row is what this body would have created (idempotent replay). */
  readonly sameAs: (row: Row, input: Input) => boolean;
  /** Checks parents and inserts the row under `id`, returning it. */
  readonly insert: (db: PoolClient, tenantId: string, id: string, input: Input) => Promise<Row>;
}

/**
 * List, get, create, update and archive of one structure table, shared by the brand, branch, area
 * and point services. Each method runs in one staff transaction and checks the permission before
 * its first statement, as every admin route does (staff-database.ts).
 */
export class StructureResource<
  Row extends StructureRow,
  Dto,
  Q extends ListQuery,
  C extends string,
> {
  readonly columns: string;

  constructor(
    private readonly db: StaffDatabase,
    private readonly d: StructureDescriptor<Row, Dto, Q, C>,
  ) {
    this.columns = columnsOf(d.table);
  }

  list(token: string | undefined, rawQuery: unknown, correlation?: string): Promise<Page<Dto>> {
    return this.db.withStaff(token, correlation, async (db, context) => {
      requirePermission(context, 'catalog.read');
      const query = parseAdmin(this.d.listQuery, rawQuery);
      const cursor = query.cursor ? decodeCursor(query.cursor) : undefined;
      const where: string[] = [];
      const params: unknown[] = [];
      for (const [column, value] of this.d.filters(query)) {
        if (!value) continue;
        params.push(value);
        where.push(`${column} = $${params.length}`);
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
      const { rows } = await db.query<Row>(
        `SELECT ${this.columns} FROM ${this.d.table} ${filter}
         ORDER BY created_at ASC, id ASC LIMIT $${params.length}`,
        params,
      );
      return buildPage(rows, query.limit, this.d.toDto);
    });
  }

  get(token: string | undefined, rawId: string, correlation?: string): Promise<Dto> {
    return this.db.withStaff(token, correlation, async (db, context) => {
      requirePermission(context, 'catalog.read');
      const row = await this.findById(db, parseUuid(rawId));
      if (!row) throw notFound('NOT_FOUND');
      return this.d.toDto(row);
    });
  }

  /**
   * Creates a row. With an Idempotency-Key the id is derived from tenant, resource and key; a
   * replay returns the stored row while it is still exactly what this body creates (unchanged
   * since: version 1, not archived), else 409 REQUEST_KEY_REUSED (docs/api.md).
   */
  create<Input>(
    token: string | undefined,
    rawBody: unknown,
    rawKey: string | undefined,
    spec: CreateSpec<Row, Input>,
    correlation?: string,
  ): Promise<Dto> {
    return this.write(token, correlation, async (db, tenantId) => {
      const input = parseAdmin(spec.body, rawBody);
      const key = parseIdempotencyKey(rawKey);
      let id: string;
      if (key) {
        await acquireCreateLock(db, tenantId, this.d.resource, key);
        id = idempotentResourceId(tenantId, this.d.resource, key);
        const existing = await this.findById(db, id);
        if (existing) {
          if (
            existing.version === 1 &&
            existing.archived_at === null &&
            spec.sameAs(existing, input)
          )
            return this.d.toDto(existing);
          throw conflict('REQUEST_KEY_REUSED');
        }
      } else {
        id = randomUUID();
      }
      return this.d.toDto(await spec.insert(db, tenantId, id, input));
    });
  }

  /** Runs `fn` in a staff transaction that may change the structure of a selected tenant. */
  write<T>(
    token: string | undefined,
    correlation: string | undefined,
    fn: (db: PoolClient, tenantId: string) => Promise<T>,
  ): Promise<T> {
    return this.db.withStaff(token, correlation, async (db, context) => {
      requirePermission(context, 'structure.write');
      if (context.tenantId === null) throw notFound('NOT_FOUND');
      return fn(db, context.tenantId);
    });
  }

  /**
   * Sets `changes` on the row if it still has `version`; undefined when no row matched. Columns
   * are the service's literals, checked against the descriptor.
   */
  async applyUpdate(
    db: PoolClient,
    tenantId: string,
    id: string,
    version: number,
    changes: readonly (readonly [C, unknown])[],
  ): Promise<Row | undefined> {
    const sets: string[] = [];
    const params: unknown[] = [];
    for (const [column, value] of changes) {
      if (!this.d.updatable.includes(column)) throw new Error(`${column} is not updatable`);
      params.push(value);
      sets.push(`${column} = $${params.length}`);
    }
    params.push(tenantId, id, version);
    const { rows } = await db.query<Row>(
      `UPDATE ${this.d.table} SET ${sets.join(', ')}
       WHERE tenant_id = $${params.length - 2} AND id = $${params.length - 1}
         AND version = $${params.length}
       RETURNING ${this.columns}`,
      params,
    );
    return rows[0];
  }

  setArchived(
    token: string | undefined,
    rawId: string,
    ifMatch: string | undefined,
    archive: boolean,
    correlation?: string,
  ): Promise<Dto> {
    return this.write(token, correlation, async (db, tenantId) => {
      const row = await toggleArchived<Row>(
        db,
        this.d.table,
        tenantId,
        parseUuid(rawId),
        parseIfMatch(ifMatch),
        archive,
      );
      return this.d.toDto(row);
    });
  }

  async findById(db: PoolClient, id: string): Promise<Row | undefined> {
    const { rows } = await db.query<Row>(
      `SELECT ${this.columns} FROM ${this.d.table} WHERE id = $1`,
      [id],
    );
    return rows[0];
  }
}
