import type { z } from 'zod';
import {
  MenuResource,
  menuTopColumns,
  type MenuCreateSpec,
  type MenuTopRow,
} from './menu-resource.js';
import { createMenuBody, updateMenuBody } from './menu-structure-validation.js';
import type { Page } from './pagination.js';
import { parseIfMatch } from './preconditions.js';
import type { StaffDatabase } from './staff-database.js';
import { expectOneRow } from './staff-errors.js';
import { parseAdmin, parseUuid } from './validation.js';

export interface MenuDto {
  readonly id: string;
  readonly name: string;
  readonly version: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly archivedAt: string | null;
}

interface MenuRow extends MenuTopRow {
  id: string;
  name: string;
}

const COLS = menuTopColumns('menus');

const toDto = (row: MenuRow): MenuDto => ({
  id: row.id,
  name: row.name,
  version: row.version,
  createdAt: row.created_at.toISOString(),
  updatedAt: row.updated_at.toISOString(),
  archivedAt: row.archived_at ? row.archived_at.toISOString() : null,
});

const creating: MenuCreateSpec<MenuRow, z.output<typeof createMenuBody>> = {
  body: createMenuBody,
  sameAs: (row, input) => row.name === input.name,
  insert: async (db, tenantId, id, input) => {
    const { rows } = await db.query<MenuRow>(
      `INSERT INTO menus (tenant_id, id, name) VALUES ($1, $2, $3) RETURNING ${COLS}`,
      [tenantId, id, input.name],
    );
    const created = rows[0];
    if (!created) throw new Error('menu insert returned no row');
    return created;
  },
};

export class MenusService {
  private readonly resource: MenuResource<MenuRow, MenuDto, 'name'>;

  constructor(db: StaffDatabase) {
    this.resource = new MenuResource(db, {
      table: 'menus',
      resource: 'menus',
      idKind: { type: 'uuid' },
      updatable: ['name'],
      toDto,
    });
  }

  list(token: string | undefined, rawQuery: unknown, correlation?: string): Promise<Page<MenuDto>> {
    return this.resource.list(token, rawQuery, correlation);
  }

  get(token: string | undefined, rawId: string, correlation?: string): Promise<MenuDto> {
    return this.resource.get(token, rawId, correlation);
  }

  create(
    token: string | undefined,
    rawBody: unknown,
    rawKey: string | undefined,
    correlation?: string,
  ): Promise<MenuDto> {
    return this.resource.create(token, rawBody, rawKey, creating, correlation);
  }

  update(
    token: string | undefined,
    rawId: string,
    ifMatch: string | undefined,
    rawBody: unknown,
    correlation?: string,
  ): Promise<MenuDto> {
    return this.resource.write(token, correlation, async (db, tenantId) => {
      const id = parseUuid(rawId);
      const expectedVersion = parseIfMatch(ifMatch);
      const input = parseAdmin(updateMenuBody, rawBody);
      const updated = await this.resource.applyUpdate(db, tenantId, id, expectedVersion, [
        ['name', input.name],
      ]);
      if (updated) return toDto(updated);
      const exists = (await db.query('SELECT 1 FROM menus WHERE id = $1', [id])).rowCount === 1;
      expectOneRow(0, exists);
      throw new Error('menu update returned no row');
    });
  }

  archive(
    token: string | undefined,
    rawId: string,
    ifMatch: string | undefined,
    correlation?: string,
  ): Promise<MenuDto> {
    return this.resource.setArchived(token, rawId, ifMatch, true, correlation);
  }

  restore(
    token: string | undefined,
    rawId: string,
    ifMatch: string | undefined,
    correlation?: string,
  ): Promise<MenuDto> {
    return this.resource.setArchived(token, rawId, ifMatch, false, correlation);
  }
}
