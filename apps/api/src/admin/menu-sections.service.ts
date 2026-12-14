import { randomUUID } from 'node:crypto';
import { canonicalJson, SECTION_ID_PATTERN, type LocalizedText } from '@qr/domain';
import { conflict, notFound } from '../errors.js';
import { acquireCreateLock, idempotentResourceId, parseIdempotencyKey } from './idempotency.js';
import { MenuChildResource } from './menu-child-resource.js';
import { menuChildColumns, nextChildPosition } from './menu-child.js';
import {
  createSectionBody,
  reorderSectionsBody,
  updateSectionBody,
} from './menu-structure-validation.js';
import { archivedQuery, parseSlug } from './menu-validation.js';
import { archivedPredicate } from './pagination.js';
import { parseIfMatch } from './preconditions.js';
import type { StaffDatabase } from './staff-database.js';
import { parseAdmin, parseUuid } from './validation.js';

export interface MenuSectionDto {
  readonly menuId: string;
  readonly id: string;
  readonly name: LocalizedText;
  readonly position: number;
  readonly version: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly archivedAt: string | null;
}

interface MenuSectionRow {
  menu_id: string;
  id: string;
  name: LocalizedText;
  position: number;
  version: number;
  created_at: Date;
  updated_at: Date;
  archived_at: Date | null;
}

const COLS = menuChildColumns('menu_sections');
const UPDATABLE = ['name', 'position'] as const;
type Updatable = (typeof UPDATABLE)[number];

const toDto = (row: MenuSectionRow): MenuSectionDto => ({
  menuId: row.menu_id,
  id: row.id,
  name: row.name,
  position: row.position,
  version: row.version,
  createdAt: row.created_at.toISOString(),
  updatedAt: row.updated_at.toISOString(),
  archivedAt: row.archived_at ? row.archived_at.toISOString() : null,
});

export class MenuSectionsService {
  private readonly resource: MenuChildResource<MenuSectionRow, MenuSectionDto, Updatable>;

  constructor(db: StaffDatabase) {
    this.resource = new MenuChildResource(db, {
      table: 'menu_sections',
      parentCol: 'menu_id',
      idCol: 'id',
      parseParent: (raw) => parseUuid(raw, 'menuId'),
      parseId: (raw) => parseSlug(raw, SECTION_ID_PATTERN, 'sectionId'),
      updatable: UPDATABLE,
      toDto,
    });
  }

  list(
    token: string | undefined,
    rawMenuId: string,
    rawQuery: unknown,
    correlation?: string,
  ): Promise<{ readonly items: readonly MenuSectionDto[] }> {
    return this.resource.read(token, correlation, async (db) => {
      const menuId = parseUuid(rawMenuId, 'menuId');
      const { archived } = parseAdmin(archivedQuery, rawQuery);
      if ((await db.query('SELECT 1 FROM menus WHERE id = $1', [menuId])).rowCount !== 1) {
        throw notFound('NOT_FOUND');
      }
      const archivedSql = archivedPredicate(archived);
      const filter = archivedSql ? `AND ${archivedSql}` : '';
      const { rows } = await db.query<MenuSectionRow>(
        `SELECT ${COLS} FROM menu_sections WHERE menu_id = $1 ${filter}
         ORDER BY position ASC, id ASC`,
        [menuId],
      );
      return { items: rows.map(toDto) };
    });
  }

  get(
    token: string | undefined,
    rawMenuId: string,
    rawSectionId: string,
    correlation?: string,
  ): Promise<MenuSectionDto> {
    return this.resource.get(token, rawMenuId, rawSectionId, correlation);
  }

  create(
    token: string | undefined,
    rawMenuId: string,
    rawBody: unknown,
    rawKey: string | undefined,
    correlation?: string,
  ): Promise<MenuSectionDto> {
    return this.resource.write(token, correlation, async (db, tenantId) => {
      const menuId = parseUuid(rawMenuId, 'menuId');
      const input = parseAdmin(createSectionBody, rawBody);
      const key = parseIdempotencyKey(rawKey);
      const scope = `menu-sections:${menuId}`;
      let id: string;
      if (key) {
        await acquireCreateLock(db, tenantId, scope, key);
        id = input.id ?? idempotentResourceId(tenantId, scope, key);
        const existing = (
          await db.query<MenuSectionRow>(
            `SELECT ${COLS} FROM menu_sections WHERE menu_id = $1 AND id = $2`,
            [menuId, id],
          )
        ).rows[0];
        if (existing) {
          const same =
            existing.version === 1 &&
            existing.archived_at === null &&
            canonicalJson(existing.name) === canonicalJson(input.name) &&
            (input.position === undefined || existing.position === input.position);
          if (same) return toDto(existing);
          throw conflict('REQUEST_KEY_REUSED');
        }
      } else {
        id = input.id ?? randomUUID();
      }
      if (
        (await db.query('SELECT 1 FROM menus WHERE id = $1 FOR NO KEY UPDATE', [menuId]))
          .rowCount !== 1
      ) {
        throw notFound('NOT_FOUND');
      }
      const position = input.position ?? (await nextChildPosition(db, 'menu_sections', menuId));
      const { rows } = await db.query<MenuSectionRow>(
        `INSERT INTO menu_sections (tenant_id, menu_id, id, position, name)
         VALUES ($1, $2, $3, $4, $5) RETURNING ${COLS}`,
        [tenantId, menuId, id, position, JSON.stringify(input.name)],
      );
      const created = rows[0];
      if (!created) throw new Error('menu section insert returned no row');
      return toDto(created);
    });
  }

  update(
    token: string | undefined,
    rawMenuId: string,
    rawSectionId: string,
    ifMatch: string | undefined,
    rawBody: unknown,
    correlation?: string,
  ): Promise<MenuSectionDto> {
    return this.resource.write(token, correlation, async (db, tenantId) => {
      const menuId = parseUuid(rawMenuId, 'menuId');
      const sectionId = parseSlug(rawSectionId, SECTION_ID_PATTERN, 'sectionId');
      const expectedVersion = parseIfMatch(ifMatch);
      const input = parseAdmin(updateSectionBody, rawBody);
      const changes: (readonly [Updatable, unknown])[] = [];
      if (input.name !== undefined) changes.push(['name', JSON.stringify(input.name)]);
      if (input.position !== undefined) changes.push(['position', input.position]);
      return this.resource.updateRow(db, tenantId, menuId, sectionId, expectedVersion, changes);
    });
  }

  archive(
    token: string | undefined,
    rawMenuId: string,
    rawSectionId: string,
    ifMatch: string | undefined,
    correlation?: string,
  ): Promise<MenuSectionDto> {
    return this.resource.setArchived(token, rawMenuId, rawSectionId, ifMatch, true, correlation);
  }

  restore(
    token: string | undefined,
    rawMenuId: string,
    rawSectionId: string,
    ifMatch: string | undefined,
    correlation?: string,
  ): Promise<MenuSectionDto> {
    return this.resource.setArchived(token, rawMenuId, rawSectionId, ifMatch, false, correlation);
  }

  reorder(
    token: string | undefined,
    rawMenuId: string,
    rawBody: unknown,
    correlation?: string,
  ): Promise<{ readonly items: readonly MenuSectionDto[] }> {
    return this.resource.write(token, correlation, async (db, tenantId) => {
      const menuId = parseUuid(rawMenuId, 'menuId');
      const { sectionIds } = parseAdmin(reorderSectionsBody, rawBody);
      if (
        (await db.query('SELECT 1 FROM menus WHERE id = $1 FOR SHARE', [menuId])).rowCount !== 1
      ) {
        throw notFound('NOT_FOUND');
      }
      return this.resource.reorderRows(db, tenantId, menuId, sectionIds);
    });
  }
}
