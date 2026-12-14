import { OPTION_ID_PATTERN } from '@qr/domain';
import { ApiError, notFound } from '../errors.js';
import { listOverridesQuery, putChoiceOverrideBody } from './menu-structure-validation.js';
import { parseSlug } from './menu-validation.js';
import { parseIfMatch } from './preconditions.js';
import type { StaffDatabase } from './staff-database.js';
import { expectOneRow, requirePermission } from './staff-errors.js';
import { parseAdmin, parseUuid } from './validation.js';

export interface MenuChoiceOverrideDto {
  readonly menuId: string;
  readonly groupId: string;
  readonly choiceId: string;
  readonly priceDeltaMinor: number | null;
  readonly available: boolean | null;
  readonly version: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

interface OverrideRow {
  menu_id: string;
  group_id: string;
  choice_id: string;
  price_delta_minor: number | null;
  available: boolean | null;
  version: number;
  created_at: Date;
  updated_at: Date;
}

const COLS =
  'menu_id, group_id, choice_id, price_delta_minor, available, version, created_at, updated_at';

const toDto = (row: OverrideRow): MenuChoiceOverrideDto => ({
  menuId: row.menu_id,
  groupId: row.group_id,
  choiceId: row.choice_id,
  priceDeltaMinor: row.price_delta_minor,
  available: row.available,
  version: row.version,
  createdAt: row.created_at.toISOString(),
  updatedAt: row.updated_at.toISOString(),
});

export class MenuOverridesService {
  constructor(private readonly db: StaffDatabase) {}

  list(
    token: string | undefined,
    rawMenuId: string,
    rawQuery: unknown,
    correlation?: string,
  ): Promise<{ readonly items: readonly MenuChoiceOverrideDto[] }> {
    return this.db.withStaff(token, correlation, async (db, context) => {
      requirePermission(context, 'catalog.read');
      const menuId = parseUuid(rawMenuId, 'menuId');
      const query = parseAdmin(listOverridesQuery, rawQuery);
      if ((await db.query('SELECT 1 FROM menus WHERE id = $1', [menuId])).rowCount !== 1) {
        throw notFound('NOT_FOUND');
      }
      const params: unknown[] = [menuId];
      let filter = '';
      if (query.groupId) {
        params.push(query.groupId);
        filter = `AND group_id = $${params.length}`;
      }
      const { rows } = await db.query<OverrideRow>(
        `SELECT ${COLS} FROM menu_choice_overrides
         WHERE menu_id = $1 ${filter} ORDER BY group_id ASC, choice_id ASC`,
        params,
      );
      return { items: rows.map(toDto) };
    });
  }

  get(
    token: string | undefined,
    rawMenuId: string,
    rawGroupId: string,
    rawChoiceId: string,
    correlation?: string,
  ): Promise<MenuChoiceOverrideDto> {
    return this.db.withStaff(token, correlation, async (db, context) => {
      requirePermission(context, 'catalog.read');
      const menuId = parseUuid(rawMenuId, 'menuId');
      const groupId = parseSlug(rawGroupId, OPTION_ID_PATTERN, 'groupId');
      const choiceId = parseSlug(rawChoiceId, OPTION_ID_PATTERN, 'choiceId');
      const row = (
        await db.query<OverrideRow>(
          `SELECT ${COLS} FROM menu_choice_overrides
           WHERE menu_id = $1 AND group_id = $2 AND choice_id = $3`,
          [menuId, groupId, choiceId],
        )
      ).rows[0];
      if (!row) throw notFound('NOT_FOUND');
      return toDto(row);
    });
  }

  put(
    token: string | undefined,
    rawMenuId: string,
    rawGroupId: string,
    rawChoiceId: string,
    ifMatch: string | undefined,
    rawBody: unknown,
    correlation?: string,
  ): Promise<MenuChoiceOverrideDto> {
    return this.db.withStaff(token, correlation, async (db, context) => {
      requirePermission(context, 'menu.write');
      const tenantId = context.tenantId;
      if (tenantId === null) throw notFound('NOT_FOUND');
      const menuId = parseUuid(rawMenuId, 'menuId');
      const groupId = parseSlug(rawGroupId, OPTION_ID_PATTERN, 'groupId');
      const choiceId = parseSlug(rawChoiceId, OPTION_ID_PATTERN, 'choiceId');
      const expectedVersion = parseIfMatch(ifMatch, { allowZero: true });
      const input = parseAdmin(putChoiceOverrideBody, rawBody);

      if (
        (await db.query('SELECT 1 FROM menus WHERE id = $1 FOR SHARE', [menuId])).rowCount !== 1
      ) {
        throw notFound('NOT_FOUND');
      }
      if (
        (
          await db.query('SELECT 1 FROM option_choices WHERE group_id = $1 AND id = $2 FOR SHARE', [
            groupId,
            choiceId,
          ])
        ).rowCount !== 1
      ) {
        throw notFound('NOT_FOUND');
      }

      const existing = (
        await db.query<{ version: number }>(
          `SELECT version FROM menu_choice_overrides
           WHERE menu_id = $1 AND group_id = $2 AND choice_id = $3 FOR NO KEY UPDATE`,
          [menuId, groupId, choiceId],
        )
      ).rows[0];
      const currentVersion = existing ? existing.version : 0;
      if (currentVersion !== expectedVersion) throw new ApiError(412, 'VERSION_MISMATCH');

      if (!existing) {
        const inserted = await db.query<OverrideRow>(
          `INSERT INTO menu_choice_overrides
             (tenant_id, menu_id, group_id, choice_id, price_delta_minor, available)
           VALUES ($1, $2, $3, $4, $5, $6)
           ON CONFLICT (tenant_id, menu_id, group_id, choice_id) DO NOTHING
           RETURNING ${COLS}`,
          [tenantId, menuId, groupId, choiceId, input.priceDeltaMinor, input.available],
        );
        const created = inserted.rows[0];
        if (!created) throw new ApiError(412, 'VERSION_MISMATCH');
        return toDto(created);
      }
      const updated = await db.query<OverrideRow>(
        `UPDATE menu_choice_overrides
         SET price_delta_minor = $1, available = $2
         WHERE tenant_id = $3 AND menu_id = $4 AND group_id = $5 AND choice_id = $6 AND version = $7
         RETURNING ${COLS}`,
        [
          input.priceDeltaMinor,
          input.available,
          tenantId,
          menuId,
          groupId,
          choiceId,
          expectedVersion,
        ],
      );
      expectOneRow(updated.rowCount, true);
      const row = updated.rows[0];
      if (!row) throw new Error('menu choice override update returned no row');
      return toDto(row);
    });
  }

  remove(
    token: string | undefined,
    rawMenuId: string,
    rawGroupId: string,
    rawChoiceId: string,
    ifMatch: string | undefined,
    correlation?: string,
  ): Promise<void> {
    return this.db.withStaff(token, correlation, async (db, context) => {
      requirePermission(context, 'menu.write');
      const tenantId = context.tenantId;
      if (tenantId === null) throw notFound('NOT_FOUND');
      const menuId = parseUuid(rawMenuId, 'menuId');
      const groupId = parseSlug(rawGroupId, OPTION_ID_PATTERN, 'groupId');
      const choiceId = parseSlug(rawChoiceId, OPTION_ID_PATTERN, 'choiceId');
      const expectedVersion = parseIfMatch(ifMatch);

      const { rowCount } = await db.query(
        `DELETE FROM menu_choice_overrides
         WHERE tenant_id = $1 AND menu_id = $2 AND group_id = $3 AND choice_id = $4 AND version = $5`,
        [tenantId, menuId, groupId, choiceId, expectedVersion],
      );
      if (rowCount === 1) return;
      const exists =
        (
          await db.query(
            `SELECT 1 FROM menu_choice_overrides
             WHERE menu_id = $1 AND group_id = $2 AND choice_id = $3`,
            [menuId, groupId, choiceId],
          )
        ).rowCount === 1;
      expectOneRow(0, exists);
    });
  }
}
