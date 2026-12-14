import type { PoolClient } from 'pg';
import { notFound } from '../errors.js';
import {
  applyChildUpdate,
  menuChildColumns,
  reorderActiveChildren,
  toggleChildArchived,
  type MenuChildTable,
} from './menu-child.js';
import { parseIfMatch } from './preconditions.js';
import type { StaffDatabase } from './staff-database.js';
import { expectOneRow, requirePermission } from './staff-errors.js';

export interface MenuChildDescriptor<Row extends object, Dto, C extends string> {
  readonly table: MenuChildTable;
  readonly parentCol: 'group_id' | 'menu_id';
  readonly idCol: 'id' | 'product_id';
  readonly parseParent: (raw: string) => string;
  readonly parseId: (raw: string) => string;
  readonly updatable: readonly C[];
  readonly toDto: (row: Row) => Dto;
  /**
   * Locks the parent before a restore when the database guard of the table locks it after the row
   * (option_choices: the group, 0003_menu.sql), so the restore takes the guard's lock order.
   */
  readonly lockParentForRestore?: (db: PoolClient, parentId: string) => Promise<void>;
}

/**
 * Shared staff-transaction, get, update, archive/restore and reorder operations for composite-keyed
 * menu child tables (`option_choices`, `menu_sections`, `menu_items`).
 */
export class MenuChildResource<Row extends object, Dto, C extends string> {
  readonly columns: string;

  constructor(
    private readonly db: StaffDatabase,
    private readonly d: MenuChildDescriptor<Row, Dto, C>,
  ) {
    this.columns = menuChildColumns(d.table);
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

  get(
    token: string | undefined,
    rawParentId: string,
    rawId: string,
    correlation?: string,
  ): Promise<Dto> {
    return this.read(token, correlation, async (db) => {
      const parentId = this.d.parseParent(rawParentId);
      const id = this.d.parseId(rawId);
      const row = (
        await db.query<Row>(
          `SELECT ${this.columns} FROM ${this.d.table} WHERE ${this.d.parentCol} = $1 AND ${this.d.idCol} = $2`,
          [parentId, id],
        )
      ).rows[0];
      if (!row) throw notFound('NOT_FOUND');
      return this.d.toDto(row);
    });
  }

  async updateRow(
    db: PoolClient,
    tenantId: string,
    parentId: string,
    id: string,
    expectedVersion: number,
    changes: readonly (readonly [C, unknown])[],
  ): Promise<Dto> {
    const updated = await applyChildUpdate<Row, C>(
      db,
      this.d.table,
      this.d.updatable,
      tenantId,
      parentId,
      id,
      expectedVersion,
      changes,
    );
    if (updated) return this.d.toDto(updated);
    const exists =
      (
        await db.query(
          `SELECT 1 FROM ${this.d.table} WHERE ${this.d.parentCol} = $1 AND ${this.d.idCol} = $2`,
          [parentId, id],
        )
      ).rowCount === 1;
    expectOneRow(0, exists);
    throw new Error(`${this.d.table} update returned no row`);
  }

  setArchived(
    token: string | undefined,
    rawParentId: string,
    rawId: string,
    ifMatch: string | undefined,
    archive: boolean,
    correlation?: string,
  ): Promise<Dto> {
    return this.write(token, correlation, async (db, tenantId) => {
      const parentId = this.d.parseParent(rawParentId);
      const id = this.d.parseId(rawId);
      const expectedVersion = parseIfMatch(ifMatch);
      if (!archive) await this.d.lockParentForRestore?.(db, parentId);
      const row = await toggleChildArchived<Row>(
        db,
        this.d.table,
        tenantId,
        parentId,
        id,
        expectedVersion,
        archive,
      );
      return this.d.toDto(row);
    });
  }

  async reorderRows(
    db: PoolClient,
    tenantId: string,
    parentId: string,
    orderedIds: readonly string[],
    sectionId?: string,
  ): Promise<{ readonly items: readonly Dto[] }> {
    const rows = await reorderActiveChildren<Row>(
      db,
      this.d.table,
      tenantId,
      parentId,
      orderedIds,
      sectionId,
    );
    return { items: rows.map(this.d.toDto) };
  }
}
