import { ApiError, notFound } from '../errors.js';
import {
  listBindingsQuery,
  parseBindingScope,
  putMenuBindingBody,
  type MenuBindingLevel,
  type MenuBindingScope,
} from './menu-structure-validation.js';
import { parseIfMatch } from './preconditions.js';
import { lockChainForWrite } from './settings-chain.js';
import type { StaffDatabase } from './staff-database.js';
import { expectOneRow, requirePermission } from './staff-errors.js';
import { parseAdmin, parseUuid } from './validation.js';

export interface MenuBindingDto {
  readonly scope: MenuBindingScope;
  readonly scopeId: string;
  readonly menuId: string;
  readonly version: number;
  readonly createdAt: string;
}

interface MenuBindingRow {
  scope_type: MenuBindingLevel;
  scope_id: string;
  menu_id: string;
  version: number;
  created_at: Date;
}

const COLS = 'scope_type, scope_id, menu_id, version, created_at';

const LEVEL_TO_SCOPE: Readonly<Record<MenuBindingLevel, MenuBindingScope>> = {
  BRANCH: 'branch',
  AREA: 'area',
  POINT: 'point',
};

const toDto = (row: MenuBindingRow): MenuBindingDto => ({
  scope: LEVEL_TO_SCOPE[row.scope_type],
  scopeId: row.scope_id,
  menuId: row.menu_id,
  version: row.version,
  createdAt: row.created_at.toISOString(),
});

export class MenuBindingsService {
  constructor(private readonly db: StaffDatabase) {}

  list(
    token: string | undefined,
    rawQuery: unknown,
    correlation?: string,
  ): Promise<{ readonly items: readonly MenuBindingDto[] }> {
    return this.db.withStaff(token, correlation, async (db, context) => {
      requirePermission(context, 'catalog.read');
      const query = parseAdmin(listBindingsQuery, rawQuery);
      const where: string[] = [];
      const params: unknown[] = [];
      if (query.scope) {
        params.push(parseBindingScope(query.scope).level);
        where.push(`scope_type = $${params.length}`);
      }
      if (query.scopeId) {
        params.push(query.scopeId);
        where.push(`scope_id = $${params.length}`);
      }
      if (query.menuId) {
        params.push(query.menuId);
        where.push(`menu_id = $${params.length}`);
      }
      const filter = where.length ? `WHERE ${where.join(' AND ')}` : '';
      const { rows } = await db.query<MenuBindingRow>(
        `SELECT ${COLS} FROM menu_bindings ${filter} ORDER BY scope_type ASC, scope_id ASC`,
        params,
      );
      return { items: rows.map(toDto) };
    });
  }

  get(
    token: string | undefined,
    rawScope: string,
    rawId: string,
    correlation?: string,
  ): Promise<MenuBindingDto> {
    return this.db.withStaff(token, correlation, async (db, context) => {
      requirePermission(context, 'catalog.read');
      const { level } = parseBindingScope(rawScope);
      const id = parseUuid(rawId);
      const row = (
        await db.query<MenuBindingRow>(
          `SELECT ${COLS} FROM menu_bindings WHERE scope_type = $1 AND scope_id = $2`,
          [level, id],
        )
      ).rows[0];
      if (!row) throw notFound('NOT_FOUND');
      return toDto(row);
    });
  }

  put(
    token: string | undefined,
    rawScope: string,
    rawId: string,
    ifMatch: string | undefined,
    rawBody: unknown,
    correlation?: string,
  ): Promise<MenuBindingDto> {
    return this.db.withStaff(token, correlation, async (db, context) => {
      requirePermission(context, 'menu.write');
      const tenantId = context.tenantId;
      if (tenantId === null) throw notFound('NOT_FOUND');
      const { level } = parseBindingScope(rawScope);
      const id = parseUuid(rawId);
      const expectedVersion = parseIfMatch(ifMatch, { allowZero: true });
      const { menuId } = parseAdmin(putMenuBindingBody, rawBody);

      // Follow lockNode/bindMenu: lock ancestors FOR SHARE, target node FOR NO KEY UPDATE, menu FOR SHARE.
      await lockChainForWrite(db, level, id, tenantId);
      if (
        (await db.query('SELECT 1 FROM menus WHERE id = $1 FOR SHARE', [menuId])).rowCount !== 1
      ) {
        throw notFound('NOT_FOUND');
      }

      const existing = (
        await db.query<{ version: number }>(
          'SELECT version FROM menu_bindings WHERE scope_type = $1 AND scope_id = $2',
          [level, id],
        )
      ).rows[0];
      const currentVersion = existing ? existing.version : 0;
      if (currentVersion !== expectedVersion) throw new ApiError(412, 'VERSION_MISMATCH');

      if (!existing) {
        const inserted = await db.query<MenuBindingRow>(
          `INSERT INTO menu_bindings (tenant_id, scope_type, scope_id, menu_id)
           VALUES ($1, $2, $3, $4) RETURNING ${COLS}`,
          [tenantId, level, id, menuId],
        );
        const created = inserted.rows[0];
        if (!created) throw new Error('menu binding insert returned no row');
        return toDto(created);
      }
      const updated = await db.query<MenuBindingRow>(
        `UPDATE menu_bindings SET menu_id = $1
         WHERE tenant_id = $2 AND scope_type = $3 AND scope_id = $4 AND version = $5
         RETURNING ${COLS}`,
        [menuId, tenantId, level, id, expectedVersion],
      );
      expectOneRow(updated.rowCount, true);
      const row = updated.rows[0];
      if (!row) throw new Error('menu binding update returned no row');
      return toDto(row);
    });
  }

  remove(
    token: string | undefined,
    rawScope: string,
    rawId: string,
    ifMatch: string | undefined,
    correlation?: string,
  ): Promise<void> {
    return this.db.withStaff(token, correlation, async (db, context) => {
      requirePermission(context, 'menu.write');
      const tenantId = context.tenantId;
      if (tenantId === null) throw notFound('NOT_FOUND');
      const { level } = parseBindingScope(rawScope);
      const id = parseUuid(rawId);
      const expectedVersion = parseIfMatch(ifMatch);

      await lockChainForWrite(db, level, id, tenantId);
      const { rowCount } = await db.query(
        `DELETE FROM menu_bindings
         WHERE tenant_id = $1 AND scope_type = $2 AND scope_id = $3 AND version = $4`,
        [tenantId, level, id, expectedVersion],
      );
      if (rowCount === 1) return;
      const exists =
        (
          await db.query('SELECT 1 FROM menu_bindings WHERE scope_type = $1 AND scope_id = $2', [
            level,
            id,
          ])
        ).rowCount === 1;
      expectOneRow(0, exists);
    });
  }
}
