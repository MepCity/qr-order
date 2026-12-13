import type { LocalizedText } from '@qr/domain';
import type { PoolClient } from 'pg';
import type { Point } from './point.repository.js';

/** The menu bound most specifically to the point: point, then area, then branch. */
export async function boundMenuId(db: PoolClient, p: Point): Promise<string | null> {
  const { rows } = await db.query<{ menu_id: string }>(
    `SELECT menu_id FROM menu_bindings
     WHERE (scope_type = 'POINT' AND scope_id = $1)
        OR (scope_type = 'AREA' AND scope_id = $2::uuid)
        OR (scope_type = 'BRANCH' AND scope_id = $3)
     ORDER BY CASE scope_type WHEN 'POINT' THEN 0 WHEN 'AREA' THEN 1 ELSE 2 END
     LIMIT 1`,
    [p.id, p.areaId, p.branchId],
  );
  return rows[0]?.menu_id ?? null;
}

export interface MenuSectionRow {
  readonly id: string;
  readonly name: LocalizedText;
}

export interface MenuItemRow {
  readonly productId: string;
  readonly sectionId: string;
  readonly name: LocalizedText;
  readonly description: LocalizedText | null;
  readonly priceMinor: number;
  readonly available: boolean;
}

/** Sections and items in display order; ties are broken by id so the order is stable. */
export async function loadMenu(db: PoolClient, menuId: string) {
  const sections = await db.query<MenuSectionRow>(
    'SELECT id, name FROM menu_sections WHERE menu_id = $1 ORDER BY position, id',
    [menuId],
  );
  const items = await db.query<MenuItemRow>(
    `SELECT i.product_id AS "productId", i.section_id AS "sectionId", p.name, p.description,
            i.price_minor AS "priceMinor", i.available
     FROM menu_items i
     JOIN products p ON (p.tenant_id, p.id) = (i.tenant_id, i.product_id)
     WHERE i.menu_id = $1
     ORDER BY i.position, i.product_id`,
    [menuId],
  );
  return { sections: sections.rows, items: items.rows };
}

export interface PricedProduct {
  readonly price_minor: number;
  readonly available: boolean;
  readonly name: LocalizedText;
  readonly tax_rate_bp: number;
}

/**
 * Locks the ordered items of one menu until commit, so a price or availability change waits for
 * this order or is seen by it. Products outside the menu are simply absent.
 */
export async function lockMenuItems(
  db: PoolClient,
  menuId: string,
  productIds: readonly string[],
): Promise<Map<string, PricedProduct>> {
  const { rows } = await db.query<PricedProduct & { product_id: string }>(
    `SELECT i.product_id, i.price_minor, i.available, p.name, p.tax_rate_bp
     FROM menu_items i
     JOIN products p ON (p.tenant_id, p.id) = (i.tenant_id, i.product_id)
     WHERE i.menu_id = $1 AND i.product_id = ANY ($2::text[])
     FOR SHARE OF i`,
    [menuId, [...new Set(productIds)]],
  );
  return new Map(rows.map((row) => [row.product_id, row]));
}
