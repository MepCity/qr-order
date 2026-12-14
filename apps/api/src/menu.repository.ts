import {
  offeredGroups,
  type LocalizedText,
  type MenuOptionChoice,
  type MenuOptionGroup,
} from '@qr/domain';
import type { PoolClient } from 'pg';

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
  readonly taxRateBp: number;
  readonly station: string;
}

interface OptionRow {
  readonly product_id: string;
  readonly group_id: string;
  readonly group_name: LocalizedText;
  readonly min_select: number;
  readonly max_select: number;
  readonly choice_id: string | null;
  readonly choice_name: LocalizedText | null;
  readonly price_delta_minor: number | null;
  readonly available: boolean | null;
  readonly component_id: string | null;
  readonly component_station: string | null;
}

export interface Catalog {
  /** Live sections in display order; empty when only some products were asked for. */
  readonly sections: readonly MenuSectionRow[];
  /** Live items in display order. Products outside the menu, or archived, are absent. */
  readonly items: readonly MenuItemRow[];
  /** The option groups offered for each item's product; empty list without options. */
  readonly options: ReadonlyMap<string, MenuOptionGroup[]>;
}

/**
 * One menu's sections, items and option groups, read in ONE statement so all of it comes from a
 * single snapshot: under READ COMMITTED two statements could see a price from before and an
 * option delta from after a concurrent commit (the same reason loadPoint reads settings and the
 * menu binding together). Not locked: an order is charged at this snapshot, which the guest
 * confirmed through expectedUnitMinor; a change committed afterwards applies to later rounds.
 *
 * Archived rows are invisible to guests: an item needs a live item, section and product. Option
 * groups come in the product's order with live choices in display order; archived groups and
 * choices are left out; the menu's overrides are applied field by field (applyChoiceOverride in
 * @qr/domain, here in SQL); a choice whose component product is archived is unavailable; an
 * optional group without a live choice is dropped (offeredGroups). Ties are broken by id.
 *
 * A product stopped at the point's branch (branch_stock_outs, 0009_operations.sql) is unavailable
 * there, as an item and as a set menu component; the menu itself may be shared with branches
 * that still sell it.
 *
 * `productIds` limits the read to those products (an order); null reads the whole menu.
 */
export async function loadCatalog(
  db: PoolClient,
  menuId: string,
  branchId: string,
  productIds: readonly string[] | null,
): Promise<Catalog> {
  const ids = productIds ? [...new Set(productIds)] : null;
  const { rows } = await db.query<{
    sections: MenuSectionRow[];
    items: MenuItemRow[];
    options: OptionRow[];
  }>(
    `WITH stopped AS (
       SELECT so.product_id FROM branch_stock_outs so
       WHERE so.branch_id = $3 AND (so.until IS NULL OR so.until > now())
     ), item AS (
       SELECT i.product_id AS "productId", i.section_id AS "sectionId", i.position, p.name,
              p.description, i.price_minor AS "priceMinor",
              i.available AND i.product_id NOT IN (SELECT product_id FROM stopped) AS available,
              p.tax_rate_bp AS "taxRateBp", p.station
       FROM menu_items i
       JOIN menu_sections s ON (s.tenant_id, s.menu_id, s.id) = (i.tenant_id, i.menu_id, i.section_id)
         AND s.archived_at IS NULL
       JOIN products p ON (p.tenant_id, p.id) = (i.tenant_id, i.product_id) AND p.archived_at IS NULL
       WHERE i.menu_id = $1 AND i.archived_at IS NULL
         AND ($2::text[] IS NULL OR i.product_id = ANY ($2::text[]))
     ), opt AS (
       SELECT pog.product_id, pog.position AS group_position, g.id AS group_id,
              g.name AS group_name, g.min_select, g.max_select,
              c.position AS choice_position, c.id AS choice_id, c.name AS choice_name,
              coalesce(o.price_delta_minor, c.price_delta_minor) AS price_delta_minor,
              coalesce(o.available, c.available) AND cp.archived_at IS NULL
                AND (cp.id IS NULL OR cp.id NOT IN (SELECT product_id FROM stopped)) AS available,
              cp.id AS component_id, cp.station AS component_station
       FROM product_option_groups pog
       JOIN option_groups g ON (g.tenant_id, g.id) = (pog.tenant_id, pog.group_id)
         AND g.archived_at IS NULL
       LEFT JOIN option_choices c ON (c.tenant_id, c.group_id) = (g.tenant_id, g.id)
         AND c.archived_at IS NULL
       LEFT JOIN products cp ON (cp.tenant_id, cp.id) = (c.tenant_id, c.product_id)
       LEFT JOIN menu_choice_overrides o
         ON (o.tenant_id, o.menu_id, o.group_id, o.choice_id) = (c.tenant_id, $1, c.group_id, c.id)
       WHERE pog.product_id IN (SELECT "productId" FROM item)
     )
     SELECT
       (SELECT coalesce(jsonb_agg(jsonb_build_object('id', ms.id, 'name', ms.name)
                  ORDER BY ms.position, ms.id), '[]')
        FROM menu_sections ms
        WHERE $2::text[] IS NULL AND ms.menu_id = $1 AND ms.archived_at IS NULL) AS sections,
       (SELECT coalesce(jsonb_agg(to_jsonb(item) - 'position' ORDER BY item.position, item."productId"), '[]')
        FROM item) AS items,
       (SELECT coalesce(jsonb_agg(to_jsonb(opt) ORDER BY opt.product_id, opt.group_position,
                  opt.group_id, opt.choice_position, opt.choice_id), '[]')
        FROM opt) AS options`,
    [menuId, ids, branchId],
  );
  const row = rows[0];
  if (!row) throw new Error('Catalog query returned no row');
  return {
    sections: row.sections,
    items: row.items,
    options: groupOptions(row.items, row.options),
  };
}

function groupOptions(
  items: readonly MenuItemRow[],
  rows: readonly OptionRow[],
): Map<string, MenuOptionGroup[]> {
  type Building = Omit<MenuOptionGroup, 'choices'> & { choices: MenuOptionChoice[] };
  const groups = new Map<string, Map<string, Building>>();
  for (const row of rows) {
    let byGroup = groups.get(row.product_id);
    if (!byGroup) groups.set(row.product_id, (byGroup = new Map<string, Building>()));
    let group = byGroup.get(row.group_id);
    if (!group) {
      group = {
        id: row.group_id,
        name: row.group_name,
        min: row.min_select,
        max: row.max_select,
        choices: [],
      };
      byGroup.set(row.group_id, group);
    }
    // A group without a live choice comes back as one row with NULL choice columns.
    if (row.choice_id === null || row.choice_name === null) continue;
    group.choices.push({
      id: row.choice_id,
      name: row.choice_name,
      priceDeltaMinor: row.price_delta_minor ?? 0,
      available: row.available === true,
      productId: row.component_id,
      station: row.component_station,
    });
  }
  return new Map(
    items.map((item) => [
      item.productId,
      offeredGroups([...(groups.get(item.productId)?.values() ?? [])]),
    ]),
  );
}
