import type { PoolClient } from 'pg';
import { notFound } from '../errors.js';
import { diffOrderedLinks } from './menu-child.js';
import { expectOneRow } from './staff-errors.js';

export interface ProductOptionGroupDto {
  readonly groupId: string;
  readonly position: number;
  readonly version: number;
  readonly createdAt: string;
}

interface ProductOptionGroupRow {
  group_id: string;
  position: number;
  version: number;
  created_at: Date;
}

const LINK_COLS = 'group_id, position, version, created_at';

const toLinkDto = (row: ProductOptionGroupRow): ProductOptionGroupDto => ({
  groupId: row.group_id,
  position: row.position,
  version: row.version,
  createdAt: row.created_at.toISOString(),
});

export async function readProductOptionGroups(
  db: PoolClient,
  productId: string,
): Promise<{ readonly productVersion: number; readonly items: readonly ProductOptionGroupDto[] }> {
  const product = (
    await db.query<{ version: number }>('SELECT version FROM products WHERE id = $1', [productId])
  ).rows[0];
  if (!product) throw notFound('NOT_FOUND');
  const { rows } = await db.query<ProductOptionGroupRow>(
    `SELECT ${LINK_COLS} FROM product_option_groups
     WHERE product_id = $1 ORDER BY position ASC, group_id ASC`,
    [productId],
  );
  return { productVersion: product.version, items: rows.map(toLinkDto) };
}

/**
 * Atomically replaces the ordered list of option groups attached to `productId`, guarded by
 * If-Match on the product row. Locks the target groups (ascending id) FOR SHARE, then the product,
 * then its existing link rows (ascending group_id): the lock order of the database guard on new
 * links (option group before product, 0003_menu.sql), so the two cannot deadlock. The guard keeps
 * the limits, liveness and self-reference rules; their errors map to 409 (staff-errors.ts).
 */
export async function replaceProductOptionGroups(
  db: PoolClient,
  tenantId: string,
  productId: string,
  expectedVersion: number,
  groupIds: readonly string[],
): Promise<{ readonly productVersion: number; readonly items: readonly ProductOptionGroupDto[] }> {
  if (groupIds.length > 0) {
    const sortedGroups = [...groupIds].sort();
    const found = await db.query<{ id: string }>(
      'SELECT id FROM option_groups WHERE id = ANY($1::text[]) ORDER BY id ASC FOR SHARE',
      [sortedGroups],
    );
    if (found.rows.length !== sortedGroups.length) throw notFound('NOT_FOUND');
  }
  const product = (
    await db.query<{ version: number }>(
      'SELECT version FROM products WHERE id = $1 FOR NO KEY UPDATE',
      [productId],
    )
  ).rows[0];
  if (!product) throw notFound('NOT_FOUND');
  if (product.version !== expectedVersion) expectOneRow(0, true);

  // FOR UPDATE: these rows may be deleted, and no foreign key (no guest order) refers to them.
  const existing = (
    await db.query<{ id: string; position: number }>(
      `SELECT group_id AS id, position FROM product_option_groups
       WHERE product_id = $1 ORDER BY group_id ASC FOR UPDATE`,
      [productId],
    )
  ).rows;
  const { toDelete, toUpdate, toInsert } = diffOrderedLinks(existing, groupIds);
  if (toDelete.length > 0) {
    await db.query(
      `DELETE FROM product_option_groups
       WHERE tenant_id = $1 AND product_id = $2 AND group_id = ANY($3::text[])`,
      [tenantId, productId, toDelete],
    );
  }
  if (toUpdate.length > 0) {
    await db.query(
      `UPDATE product_option_groups AS pog SET position = v.position
       FROM unnest($1::text[], $2::int[]) AS v(group_id, position)
       WHERE pog.tenant_id = $3 AND pog.product_id = $4 AND pog.group_id = v.group_id`,
      [toUpdate.map((u) => u.id), toUpdate.map((u) => u.position), tenantId, productId],
    );
  }
  if (toInsert.length > 0) {
    await db.query(
      `INSERT INTO product_option_groups (tenant_id, product_id, group_id, position)
       SELECT $1, $2, v.group_id, v.position
       FROM unnest($3::text[], $4::int[]) AS v(group_id, position)`,
      [tenantId, productId, toInsert.map((u) => u.id), toInsert.map((u) => u.position)],
    );
  }

  // Bump the product's version so concurrent If-Match writes serialize cleanly.
  const bumped = await db.query<{ version: number }>(
    `UPDATE products SET station = station
     WHERE tenant_id = $1 AND id = $2 AND version = $3 RETURNING version`,
    [tenantId, productId, expectedVersion],
  );
  expectOneRow(bumped.rowCount, true);
  const nextVersion = bumped.rows[0]?.version;
  if (nextVersion === undefined) throw new Error('product version bump returned no row');

  const { rows } = await db.query<ProductOptionGroupRow>(
    `SELECT ${LINK_COLS} FROM product_option_groups
     WHERE product_id = $1 ORDER BY position ASC, group_id ASC`,
    [productId],
  );
  return { productVersion: nextVersion, items: rows.map(toLinkDto) };
}
