import { unsatisfiedGroups, type SelectableGroup } from '@qr/domain';
import type { PoolClient } from 'pg';

/**
 * Whether option rules keep a product from being ordered, for the admin reads. The database lets a
 * required group lose its last sellable choice (an archive, a sold-out flag, an archived component
 * product): guests then see the product as not orderable (isOrderable in @qr/domain). The panel
 * shows the same answer before a guest does, from the same rule (unsatisfiedGroups).
 *
 * Tenant-wide view: live linked groups, live choices, a choice sellable when it is available and
 * its component product (if any) is not archived. Per-menu overrides (availability at one branch)
 * are not applied; a menu can still make a product unorderable where it overrides a choice.
 */
export interface ProductReadiness {
  readonly orderable: boolean;
  /** Required groups with fewer sellable choices than their minimum, in the product's order. */
  readonly unsatisfiedGroupIds: readonly string[];
}

export interface GroupReadiness {
  /** Live choices a guest could select now. */
  readonly sellableChoices: number;
  /** Whether a product offering only this group could be ordered (sellable choices >= min). */
  readonly satisfiable: boolean;
}

interface GroupRow {
  readonly owner_id: string;
  readonly id: string;
  readonly min_select: number;
  readonly max_select: number;
  readonly choice_ids: string[];
  readonly sellable: boolean[];
}

const GROUP_STATE = `g.id, g.min_select, g.max_select,
  coalesce(array_agg(c.id ORDER BY c.position, c.id) FILTER (WHERE c.id IS NOT NULL), '{}') AS choice_ids,
  coalesce(array_agg(c.available AND cp.archived_at IS NULL ORDER BY c.position, c.id)
    FILTER (WHERE c.id IS NOT NULL), '{}') AS sellable`;

const CHOICES = `LEFT JOIN option_choices AS c ON c.group_id = g.id AND c.archived_at IS NULL
  LEFT JOIN products AS cp ON cp.id = c.product_id`;

const toGroup = (row: GroupRow): SelectableGroup => ({
  id: row.id,
  min: row.min_select,
  max: row.max_select,
  choices: row.choice_ids.map((id, i) => ({
    id,
    priceDeltaMinor: 0,
    available: row.sellable[i] === true,
  })),
});

/** The readiness of each product in `productIds` (one query for a whole page). */
export async function productReadiness(
  db: PoolClient,
  productIds: readonly string[],
): Promise<Map<string, ProductReadiness>> {
  const { rows } = await db.query<GroupRow>(
    `SELECT l.product_id AS owner_id, ${GROUP_STATE}
     FROM product_option_groups AS l
     JOIN option_groups AS g ON g.id = l.group_id AND g.archived_at IS NULL
     ${CHOICES}
     WHERE l.product_id = ANY($1::text[])
     GROUP BY l.product_id, l.position, g.id, g.min_select, g.max_select
     ORDER BY l.product_id, l.position, g.id`,
    [productIds],
  );
  const groups = new Map<string, SelectableGroup[]>();
  for (const row of rows) {
    const list = groups.get(row.owner_id) ?? [];
    list.push(toGroup(row));
    groups.set(row.owner_id, list);
  }
  const result = new Map<string, ProductReadiness>();
  for (const id of productIds) {
    const unsatisfied = unsatisfiedGroups(groups.get(id) ?? []).map((g) => g.id);
    result.set(id, { orderable: unsatisfied.length === 0, unsatisfiedGroupIds: unsatisfied });
  }
  return result;
}

/** The readiness of each group in `groupIds`. */
export async function groupReadiness(
  db: PoolClient,
  groupIds: readonly string[],
): Promise<Map<string, GroupReadiness>> {
  const { rows } = await db.query<GroupRow>(
    `SELECT g.id AS owner_id, ${GROUP_STATE}
     FROM option_groups AS g
     ${CHOICES}
     WHERE g.id = ANY($1::text[])
     GROUP BY g.id, g.min_select, g.max_select`,
    [groupIds],
  );
  const result = new Map<string, GroupReadiness>();
  for (const row of rows) {
    const group = toGroup(row);
    result.set(row.id, {
      sellableChoices: group.choices.filter((c) => c.available).length,
      satisfiable: unsatisfiedGroups([group]).length === 0,
    });
  }
  return result;
}
