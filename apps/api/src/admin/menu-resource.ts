import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { z } from 'zod';
import { conflict, notFound } from '../errors.js';
import { beginCreate, parseIdempotencyKey } from './idempotency.js';
import { decodeSlugCursor, paginatedListQuery, parseSlug } from './menu-validation.js';
import {
  archivedPredicate,
  buildPage,
  decodeCursor,
  type CursorRow,
  type Page,
} from './pagination.js';
import { parseIfMatch } from './preconditions.js';
import type { StaffDatabase } from './staff-database.js';
import { expectOneRow, requirePermission } from './staff-errors.js';
import { parseAdmin, parseUuid } from './validation.js';

export type MenuTopTable = 'products' | 'option_groups' | 'menus';

const CURSOR_TS = `to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_ts`;

const TOP_COLUMNS: Readonly<Record<MenuTopTable, string>> = {
  products: `id, name, description, tax_rate_bp, station, version, created_at, updated_at, archived_at, ${CURSOR_TS}`,
  option_groups: `id, name, min_select, max_select, version, created_at, updated_at, archived_at, ${CURSOR_TS}`,
  menus: `id, name, version, created_at, updated_at, archived_at, ${CURSOR_TS}`,
};

export function menuTopColumns(table: MenuTopTable): string {
  return TOP_COLUMNS[table];
}

export interface MenuTopRow extends CursorRow {
  readonly version: number;
  readonly created_at: Date;
  readonly updated_at: Date;
  readonly archived_at: Date | null;
}

export interface MenuResourceDescriptor<Row extends MenuTopRow, Dto, C extends string> {
  readonly table: MenuTopTable;
  readonly resource: 'products' | 'option-groups' | 'menus';
  /** UUID primary key (menus) or text slug pattern (products, option_groups). */
  readonly idKind: { readonly type: 'uuid' } | { readonly type: 'slug'; readonly pattern: RegExp };
  readonly updatable: readonly C[];
  readonly toDto: (row: Row) => Dto;
}

export interface MenuCreateSpec<Row, Input> {
  readonly body: z.ZodType<Input>;
  /** Extracts a caller-supplied slug id when supported; absent for server-generated UUIDs. */
  readonly idOf?: (input: Input) => string | undefined;
  readonly insert: (db: PoolClient, tenantId: string, id: string, input: Input) => Promise<Row>;
}

/** Shared list, get, create, update and archive of `products`, `option_groups` and `menus`. */
export class MenuResource<Row extends MenuTopRow, Dto, C extends string> {
  readonly columns: string;

  constructor(
    private readonly db: StaffDatabase,
    private readonly d: MenuResourceDescriptor<Row, Dto, C>,
  ) {
    this.columns = TOP_COLUMNS[d.table];
  }

  parseId(raw: string, field = 'id'): string {
    return this.d.idKind.type === 'uuid'
      ? parseUuid(raw, field)
      : parseSlug(raw, this.d.idKind.pattern, field);
  }

  read<T>(
    token: string | undefined,
    correlation: string | undefined,
    fn: (db: PoolClient, tenantId: string) => Promise<T>,
  ): Promise<T> {
    return this.db.withStaff(token, correlation, async (db, context) => {
      requirePermission(context, 'catalog.read');
      if (context.tenantId === null) throw notFound('NOT_FOUND');
      return fn(db, context.tenantId);
    });
  }

  write<T>(
    token: string | undefined,
    correlation: string | undefined,
    fn: (db: PoolClient, tenantId: string) => Promise<T>,
  ): Promise<T> {
    return this.db.withStaff(token, correlation, async (db, context) => {
      requirePermission(context, 'menu.write');
      if (context.tenantId === null) throw notFound('NOT_FOUND');
      return fn(db, context.tenantId);
    });
  }

  list(token: string | undefined, rawQuery: unknown, correlation?: string): Promise<Page<Dto>> {
    return this.read(token, correlation, (db) =>
      this.listPage(db, parseAdmin(paginatedListQuery, rawQuery)),
    );
  }

  /**
   * One keyset page in (created_at, id) order. `nameContains` keeps the rows with a name (any
   * language) containing it, case-insensitively: products only, within the tenant's rows (the
   * tenant prefix of the primary key bounds the scan, 0003_menu.sql).
   */
  async listPage(
    db: PoolClient,
    query: z.output<typeof paginatedListQuery>,
    nameContains?: string,
  ): Promise<Page<Dto>> {
    const cursor = query.cursor
      ? this.d.idKind.type === 'uuid'
        ? decodeCursor(query.cursor)
        : decodeSlugCursor(query.cursor, this.d.idKind.pattern)
      : undefined;
    const where: string[] = [];
    const params: unknown[] = [];
    const archivedSql = archivedPredicate(query.archived);
    if (archivedSql) where.push(archivedSql);
    if (nameContains !== undefined && this.d.table === 'products') {
      params.push(nameContains);
      where.push(
        `EXISTS (SELECT 1 FROM jsonb_each_text(name) AS e
                 WHERE strpos(lower(e.value), lower($${params.length})) > 0)`,
      );
    }
    if (cursor) {
      params.push(cursor.createdAt, cursor.id);
      const cast = this.d.idKind.type === 'uuid' ? 'uuid' : 'text';
      where.push(
        `(created_at, id) > ($${params.length - 1}::timestamptz, $${params.length}::${cast})`,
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
  }

  get(token: string | undefined, rawId: string, correlation?: string): Promise<Dto> {
    return this.read(token, correlation, async (db) => {
      const row = await this.findById(db, this.parseId(rawId));
      if (!row) throw notFound('NOT_FOUND');
      return this.d.toDto(row);
    });
  }

  create<Input>(
    token: string | undefined,
    rawBody: unknown,
    rawKey: string | undefined,
    spec: MenuCreateSpec<Row, Input>,
    correlation?: string,
  ): Promise<Dto> {
    return this.write(token, correlation, async (db, tenantId) => {
      const input = parseAdmin(spec.body, rawBody);
      const key = parseIdempotencyKey(rawKey);
      const request = await beginCreate(db, tenantId, this.d.resource, key, {
        params: {},
        body: input,
      });
      if (request.replay !== undefined) {
        const replayed = await this.findById(db, request.replay);
        if (!replayed) throw notFound('NOT_FOUND');
        return this.d.toDto(replayed);
      }
      // A slug that exists is 409 CONFLICT (unique violation), with or without a key.
      const id = spec.idOf?.(input) ?? randomUUID();
      const created = await spec.insert(db, tenantId, id, input);
      await request.record(id);
      return this.d.toDto(created);
    });
  }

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
      const id = this.parseId(rawId);
      const expectedVersion = parseIfMatch(ifMatch);
      const sql = archive
        ? `UPDATE ${this.d.table} SET archived_at = greatest(now(), created_at)
           WHERE tenant_id = $1 AND id = $2 AND version = $3 AND archived_at IS NULL
           RETURNING ${this.columns}`
        : `UPDATE ${this.d.table} SET archived_at = NULL
           WHERE tenant_id = $1 AND id = $2 AND version = $3 AND archived_at IS NOT NULL
           RETURNING ${this.columns}`;
      const { rows, rowCount } = await db.query<Row>(sql, [tenantId, id, expectedVersion]);
      if (rowCount === 1 && rows[0]) return this.d.toDto(rows[0]);
      const current = (
        await db.query<{ version: number }>(`SELECT version FROM ${this.d.table} WHERE id = $1`, [
          id,
        ])
      ).rows[0];
      if (!current) throw notFound('NOT_FOUND');
      if (current.version !== expectedVersion) expectOneRow(0, true);
      throw conflict('CONFLICT');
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
