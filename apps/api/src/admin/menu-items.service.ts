import { PRODUCT_ID_PATTERN, SECTION_ID_PATTERN } from '@qr/domain';
import type { PoolClient } from 'pg';
import { notFound } from '../errors.js';
import { beginCreate, parseIdempotencyKey } from './idempotency.js';
import { MenuChildResource } from './menu-child-resource.js';
import { menuChildColumns, nextChildPosition } from './menu-child.js';
import {
  createMenuItemBody,
  reorderItemsBody,
  updateMenuItemBody,
} from './menu-structure-validation.js';
import { archivedQuery, parseSlug } from './menu-validation.js';
import { archivedPredicate } from './pagination.js';
import { parseIfMatch } from './preconditions.js';
import type { StaffDatabase } from './staff-database.js';
import { parseAdmin, parseUuid } from './validation.js';

export interface MenuItemDto {
  readonly menuId: string;
  readonly productId: string;
  readonly sectionId: string;
  readonly position: number;
  readonly priceMinor: number;
  readonly available: boolean;
  readonly version: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly archivedAt: string | null;
}

interface MenuItemRow {
  menu_id: string;
  product_id: string;
  section_id: string;
  position: number;
  price_minor: number;
  available: boolean;
  version: number;
  created_at: Date;
  updated_at: Date;
  archived_at: Date | null;
}

const COLS = menuChildColumns('menu_items');

/** Runs a query for one row (often a lock) and answers 404 when there is none. */
const requireRow = async (db: PoolClient, sql: string, params: readonly unknown[]) => {
  if ((await db.query(sql, [...params])).rowCount !== 1) throw notFound('NOT_FOUND');
};
const UPDATABLE = ['section_id', 'position', 'price_minor', 'available'] as const;
type Updatable = (typeof UPDATABLE)[number];

const toDto = (row: MenuItemRow): MenuItemDto => ({
  menuId: row.menu_id,
  productId: row.product_id,
  sectionId: row.section_id,
  position: row.position,
  priceMinor: row.price_minor,
  available: row.available,
  version: row.version,
  createdAt: row.created_at.toISOString(),
  updatedAt: row.updated_at.toISOString(),
  archivedAt: row.archived_at ? row.archived_at.toISOString() : null,
});

export class MenuItemsService {
  private readonly resource: MenuChildResource<MenuItemRow, MenuItemDto, Updatable>;

  constructor(db: StaffDatabase) {
    this.resource = new MenuChildResource(db, {
      table: 'menu_items',
      parentCol: 'menu_id',
      idCol: 'product_id',
      parseParent: (raw) => parseUuid(raw, 'menuId'),
      parseId: (raw) => parseSlug(raw, PRODUCT_ID_PATTERN, 'productId'),
      updatable: UPDATABLE,
      toDto,
    });
  }

  list(
    token: string | undefined,
    rawMenuId: string,
    rawSectionId: string,
    rawQuery: unknown,
    correlation?: string,
  ): Promise<{ readonly items: readonly MenuItemDto[] }> {
    return this.resource.read(token, correlation, async (db) => {
      const menuId = parseUuid(rawMenuId, 'menuId');
      const sectionId = parseSlug(rawSectionId, SECTION_ID_PATTERN, 'sectionId');
      const { archived } = parseAdmin(archivedQuery, rawQuery);
      await requireRow(db, 'SELECT 1 FROM menu_sections WHERE menu_id = $1 AND id = $2', [
        menuId,
        sectionId,
      ]);
      const archivedSql = archivedPredicate(archived);
      const filter = archivedSql ? `AND ${archivedSql}` : '';
      const { rows } = await db.query<MenuItemRow>(
        `SELECT ${COLS} FROM menu_items WHERE menu_id = $1 AND section_id = $2 ${filter}
         ORDER BY position ASC, product_id ASC`,
        [menuId, sectionId],
      );
      return { items: rows.map(toDto) };
    });
  }

  get(
    token: string | undefined,
    rawMenuId: string,
    rawProductId: string,
    correlation?: string,
  ): Promise<MenuItemDto> {
    return this.resource.get(token, rawMenuId, rawProductId, correlation);
  }

  create(
    token: string | undefined,
    rawMenuId: string,
    rawSectionId: string,
    rawBody: unknown,
    rawKey: string | undefined,
    correlation?: string,
  ): Promise<MenuItemDto> {
    return this.resource.write(token, correlation, async (db, tenantId) => {
      const menuId = parseUuid(rawMenuId, 'menuId');
      const sectionId = parseSlug(rawSectionId, SECTION_ID_PATTERN, 'sectionId');
      const input = parseAdmin(createMenuItemBody, rawBody);
      const key = parseIdempotencyKey(rawKey);
      const request = await beginCreate(db, tenantId, 'menu-items', key, {
        params: { menuId, sectionId },
        body: input,
      });
      if (request.replay !== undefined) {
        const replayed = (
          await db.query<MenuItemRow>(
            `SELECT ${COLS} FROM menu_items WHERE menu_id = $1 AND product_id = $2`,
            [menuId, request.replay],
          )
        ).rows[0];
        if (!replayed) throw notFound('NOT_FOUND');
        return toDto(replayed);
      }
      // The menu, the section, then the product: the documented order (docs/kararlar.md 18) and
      // that of the database guard (0003_menu.sql hold_menu, hold_menu_section, hold_product).
      await requireRow(db, 'SELECT 1 FROM menus WHERE id = $1 FOR SHARE', [menuId]);
      await requireRow(
        db,
        'SELECT 1 FROM menu_sections WHERE menu_id = $1 AND id = $2 FOR NO KEY UPDATE',
        [menuId, sectionId],
      );
      await requireRow(db, 'SELECT 1 FROM products WHERE id = $1 FOR SHARE', [input.productId]);
      const position =
        input.position ?? (await nextChildPosition(db, 'menu_items', menuId, sectionId));
      const { rows } = await db.query<MenuItemRow>(
        `INSERT INTO menu_items
           (tenant_id, menu_id, product_id, section_id, position, price_minor, available)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING ${COLS}`,
        [tenantId, menuId, input.productId, sectionId, position, input.priceMinor, input.available],
      );
      const created = rows[0];
      if (!created) throw new Error('menu item insert returned no row');
      await request.record(input.productId);
      return toDto(created);
    });
  }

  update(
    token: string | undefined,
    rawMenuId: string,
    rawProductId: string,
    ifMatch: string | undefined,
    rawBody: unknown,
    correlation?: string,
  ): Promise<MenuItemDto> {
    return this.resource.write(token, correlation, async (db, tenantId) => {
      const menuId = parseUuid(rawMenuId, 'menuId');
      const productId = parseSlug(rawProductId, PRODUCT_ID_PATTERN, 'productId');
      const expectedVersion = parseIfMatch(ifMatch);
      const input = parseAdmin(updateMenuItemBody, rawBody);
      if (input.sectionId !== undefined) {
        const current = (
          await db.query<{ section_id: string }>(
            'SELECT section_id FROM menu_items WHERE menu_id = $1 AND product_id = $2',
            [menuId, productId],
          )
        ).rows[0];
        if (!current) throw notFound('NOT_FOUND');
        // Lock touched sections in ascending id order before updating the item (parent -> child).
        const sections = [...new Set([current.section_id, input.sectionId])].sort();
        const found = await db.query<{ id: string }>(
          'SELECT id FROM menu_sections WHERE menu_id = $1 AND id = ANY($2::text[]) ORDER BY id ASC FOR NO KEY UPDATE',
          [menuId, sections],
        );
        if (found.rows.length !== sections.length) throw notFound('NOT_FOUND');
      }
      const changes: (readonly [Updatable, unknown])[] = [];
      if (input.sectionId !== undefined) changes.push(['section_id', input.sectionId]);
      if (input.position !== undefined) changes.push(['position', input.position]);
      if (input.priceMinor !== undefined) changes.push(['price_minor', input.priceMinor]);
      if (input.available !== undefined) changes.push(['available', input.available]);
      return this.resource.updateRow(db, tenantId, menuId, productId, expectedVersion, changes);
    });
  }

  archive(
    token: string | undefined,
    rawMenuId: string,
    rawProductId: string,
    ifMatch: string | undefined,
    correlation?: string,
  ): Promise<MenuItemDto> {
    return this.resource.setArchived(token, rawMenuId, rawProductId, ifMatch, true, correlation);
  }

  restore(
    token: string | undefined,
    rawMenuId: string,
    rawProductId: string,
    ifMatch: string | undefined,
    correlation?: string,
  ): Promise<MenuItemDto> {
    return this.resource.setArchived(token, rawMenuId, rawProductId, ifMatch, false, correlation);
  }

  reorder(
    token: string | undefined,
    rawMenuId: string,
    rawSectionId: string,
    rawBody: unknown,
    correlation?: string,
  ): Promise<{ readonly items: readonly MenuItemDto[] }> {
    return this.resource.write(token, correlation, async (db, tenantId) => {
      const menuId = parseUuid(rawMenuId, 'menuId');
      const sectionId = parseSlug(rawSectionId, SECTION_ID_PATTERN, 'sectionId');
      const { productIds } = parseAdmin(reorderItemsBody, rawBody);
      await requireRow(db, 'SELECT 1 FROM menu_sections WHERE menu_id = $1 AND id = $2 FOR SHARE', [
        menuId,
        sectionId,
      ]);
      return this.resource.reorderRows(db, tenantId, menuId, productIds, sectionId);
    });
  }
}
