import type { LocalizedText } from '@qr/domain';
import type { PoolClient } from 'pg';
import type { Point } from './point.repository.js';

/**
 * The menu bound most specifically to the point: point, then area, then branch. A binding to an
 * archived menu is skipped, so the next less specific binding applies.
 */
export async function boundMenuId(db: PoolClient, p: Point): Promise<string | null> {
  const { rows } = await db.query<{ menu_id: string }>(
    `SELECT b.menu_id FROM menu_bindings b
     JOIN menus m ON (m.tenant_id, m.id) = (b.tenant_id, b.menu_id) AND m.archived_at IS NULL
     WHERE (b.scope_type = 'POINT' AND b.scope_id = $1)
        OR (b.scope_type = 'AREA' AND b.scope_id = $2::uuid)
        OR (b.scope_type = 'BRANCH' AND b.scope_id = $3)
     ORDER BY CASE b.scope_type WHEN 'POINT' THEN 0 WHEN 'AREA' THEN 1 ELSE 2 END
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

/**
 * Archived rows are invisible to guests: an item is shown only if the item, its section and its
 * product are all live.
 */
const LIVE_ITEMS = `menu_items i
  JOIN menu_sections s ON (s.tenant_id, s.menu_id, s.id) = (i.tenant_id, i.menu_id, i.section_id)
    AND s.archived_at IS NULL
  JOIN products p ON (p.tenant_id, p.id) = (i.tenant_id, i.product_id) AND p.archived_at IS NULL`;

/** Sections and items in display order; ties are broken by id so the order is stable. */
export async function loadMenu(db: PoolClient, menuId: string) {
  const sections = await db.query<MenuSectionRow>(
    `SELECT id, name FROM menu_sections WHERE menu_id = $1 AND archived_at IS NULL
     ORDER BY position, id`,
    [menuId],
  );
  const items = await db.query<MenuItemRow>(
    `SELECT i.product_id AS "productId", i.section_id AS "sectionId", p.name, p.description,
            i.price_minor AS "priceMinor", i.available
     FROM ${LIVE_ITEMS}
     WHERE i.menu_id = $1 AND i.archived_at IS NULL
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
 * Prices, availability, names and tax rates of the ordered products in one menu, in one
 * statement. Not locked: the round is charged at this snapshot, which the guest confirmed
 * (expectedUnitMinor); a price change committed afterwards applies to later rounds. Products
 * outside the menu, or archived, are simply absent.
 */
export async function pricedItems(
  db: PoolClient,
  menuId: string,
  productIds: readonly string[],
): Promise<Map<string, PricedProduct>> {
  const { rows } = await db.query<PricedProduct & { product_id: string }>(
    `SELECT i.product_id, i.price_minor, i.available, p.name, p.tax_rate_bp
     FROM ${LIVE_ITEMS}
     WHERE i.menu_id = $1 AND i.archived_at IS NULL AND i.product_id = ANY ($2::text[])`,
    [menuId, [...new Set(productIds)]],
  );
  return new Map(rows.map((row) => [row.product_id, row]));
}
