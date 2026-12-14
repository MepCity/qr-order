import type { PoolClient } from 'pg';
import { conflict, notFound } from '../errors.js';
import { expectOneRow } from './staff-errors.js';

export type MenuChildTable = 'option_choices' | 'menu_sections' | 'menu_items';

interface ChildSpec {
  readonly parentCol: 'group_id' | 'menu_id';
  readonly idCol: 'id' | 'product_id';
  readonly columns: string;
}

const CHILD_SPECS: Readonly<Record<MenuChildTable, ChildSpec>> = {
  option_choices: {
    parentCol: 'group_id',
    idCol: 'id',
    columns:
      'group_id, id, name, position, price_delta_minor, product_id, available, version, created_at, updated_at, archived_at',
  },
  menu_sections: {
    parentCol: 'menu_id',
    idCol: 'id',
    columns: 'menu_id, id, position, name, version, created_at, updated_at, archived_at',
  },
  menu_items: {
    parentCol: 'menu_id',
    idCol: 'product_id',
    columns:
      'menu_id, product_id, section_id, position, price_minor, available, version, created_at, updated_at, archived_at',
  },
};

export function menuChildColumns(table: MenuChildTable): string {
  return CHILD_SPECS[table].columns;
}

export interface PositionedChild {
  readonly id: string;
  readonly position: number;
}

export interface LinkDiff {
  readonly toDelete: readonly string[];
  readonly toUpdate: readonly PositionedChild[];
  readonly toInsert: readonly PositionedChild[];
}

const byId = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Verifies `requestedIds` is an exact permutation of `currentIds`, else throws 409 ORDER_MISMATCH. */
export function checkPermutation(
  currentIds: readonly string[],
  requestedIds: readonly string[],
): void {
  if (currentIds.length !== requestedIds.length) throw conflict('ORDER_MISMATCH');
  const present = new Set(currentIds);
  const seen = new Set<string>();
  for (const id of requestedIds) {
    if (!present.has(id) || seen.has(id)) throw conflict('ORDER_MISMATCH');
    seen.add(id);
  }
}

/** Computes minimal deterministic (ascending id) position updates to apply `orderedIds`. */
export function computePositionUpdates(
  current: readonly PositionedChild[],
  orderedIds: readonly string[],
): PositionedChild[] {
  checkPermutation(
    current.map((c) => c.id),
    orderedIds,
  );
  const currentPos = new Map(current.map((c) => [c.id, c.position]));
  const updates: PositionedChild[] = [];
  for (let i = 0; i < orderedIds.length; i++) {
    const id = orderedIds[i];
    if (id !== undefined && currentPos.get(id) !== i) updates.push({ id, position: i });
  }
  return updates.sort((a, b) => byId(a.id, b.id));
}

/** Computes minimal deterministic (ascending id) delete/update/insert sets for an ordered link list. */
export function diffOrderedLinks(
  existing: readonly PositionedChild[],
  desiredIds: readonly string[],
): LinkDiff {
  const existingPos = new Map(existing.map((r) => [r.id, r.position]));
  const desiredSet = new Set(desiredIds);
  const toDelete = existing
    .map((r) => r.id)
    .filter((id) => !desiredSet.has(id))
    .sort(byId);
  const toUpdate: PositionedChild[] = [];
  const toInsert: PositionedChild[] = [];
  for (let position = 0; position < desiredIds.length; position++) {
    const id = desiredIds[position];
    if (id === undefined) continue;
    const prev = existingPos.get(id);
    if (prev === undefined) toInsert.push({ id, position });
    else if (prev !== position) toUpdate.push({ id, position });
  }
  toUpdate.sort((a, b) => byId(a.id, b.id));
  toInsert.sort((a, b) => byId(a.id, b.id));
  return { toDelete, toUpdate, toInsert };
}

/** Archives or restores one composite-keyed menu child row, distinguishing 404, 412 and 409. */
export async function toggleChildArchived<R extends object>(
  db: PoolClient,
  table: MenuChildTable,
  tenantId: string,
  parentId: string,
  id: string,
  expectedVersion: number,
  archive: boolean,
): Promise<R> {
  const { parentCol, idCol, columns } = CHILD_SPECS[table];
  const sql = archive
    ? `UPDATE ${table} SET archived_at = greatest(now(), created_at)
       WHERE tenant_id = $1 AND ${parentCol} = $2 AND ${idCol} = $3 AND version = $4
         AND archived_at IS NULL
       RETURNING ${columns}`
    : `UPDATE ${table} SET archived_at = NULL
       WHERE tenant_id = $1 AND ${parentCol} = $2 AND ${idCol} = $3 AND version = $4
         AND archived_at IS NOT NULL
       RETURNING ${columns}`;
  const { rows, rowCount } = await db.query<R>(sql, [tenantId, parentId, id, expectedVersion]);
  if (rowCount === 1 && rows[0]) return rows[0];
  const current = (
    await db.query<{ version: number }>(
      `SELECT version FROM ${table} WHERE ${parentCol} = $1 AND ${idCol} = $2`,
      [parentId, id],
    )
  ).rows[0];
  if (!current) throw notFound('NOT_FOUND');
  if (current.version !== expectedVersion) expectOneRow(0, true);
  throw conflict('CONFLICT');
}

/** Updates allowed columns on a composite-keyed menu child row if its version matches. */
export async function applyChildUpdate<R extends object, C extends string>(
  db: PoolClient,
  table: MenuChildTable,
  allowed: readonly C[],
  tenantId: string,
  parentId: string,
  id: string,
  expectedVersion: number,
  changes: readonly (readonly [C, unknown])[],
): Promise<R | undefined> {
  const { parentCol, idCol, columns } = CHILD_SPECS[table];
  const sets: string[] = [];
  const params: unknown[] = [];
  for (const [column, value] of changes) {
    if (!allowed.includes(column)) throw new Error(`${column} is not updatable`);
    params.push(value);
    sets.push(`${column} = $${params.length}`);
  }
  params.push(tenantId, parentId, id, expectedVersion);
  const { rows } = await db.query<R>(
    `UPDATE ${table} SET ${sets.join(', ')}
     WHERE tenant_id = $${params.length - 3} AND ${parentCol} = $${params.length - 2}
       AND ${idCol} = $${params.length - 1} AND version = $${params.length}
     RETURNING ${columns}`,
    params,
  );
  return rows[0];
}

/**
 * Atomically reorders active children of one parent (or section for `menu_items`). Locks active
 * child rows in ascending id order to prevent deadlocks, validates the permutation, writes only
 * changed positions, and returns the ordered rows. FOR NO KEY UPDATE, not FOR UPDATE: position is
 * no key, and a guest order holds FOR KEY SHARE on the choices it references (line_selections'
 * foreign key), which FOR UPDATE would wait for and block.
 */
export async function reorderActiveChildren<R extends object>(
  db: PoolClient,
  table: MenuChildTable,
  tenantId: string,
  parentId: string,
  orderedIds: readonly string[],
  sectionId?: string,
): Promise<R[]> {
  const { parentCol, idCol, columns } = CHILD_SPECS[table];
  const scopeSql =
    table === 'menu_items' && sectionId !== undefined
      ? `${parentCol} = $1 AND section_id = $2`
      : `${parentCol} = $1`;
  const scopeParams =
    table === 'menu_items' && sectionId !== undefined ? [parentId, sectionId] : [parentId];
  const { rows: current } = await db.query<PositionedChild>(
    `SELECT ${idCol} AS id, position FROM ${table}
     WHERE ${scopeSql} AND archived_at IS NULL ORDER BY ${idCol} ASC FOR NO KEY UPDATE`,
    scopeParams,
  );
  const updates = computePositionUpdates(current, orderedIds);
  if (updates.length > 0) {
    const updateParams = [
      updates.map((u) => u.id),
      updates.map((u) => u.position),
      tenantId,
      ...scopeParams,
    ];
    const whereScope =
      table === 'menu_items' && sectionId !== undefined
        ? `t.${parentCol} = $4 AND t.section_id = $5`
        : `t.${parentCol} = $4`;
    await db.query(
      `UPDATE ${table} AS t SET position = v.position
       FROM unnest($1::text[], $2::int[]) AS v(id, position)
       WHERE t.tenant_id = $3 AND ${whereScope} AND t.${idCol} = v.id`,
      updateParams,
    );
  }
  const { rows } = await db.query<R>(
    `SELECT ${columns} FROM ${table}
     WHERE ${scopeSql} AND archived_at IS NULL ORDER BY position ASC, ${idCol} ASC`,
    scopeParams,
  );
  return rows;
}

/** Default append position for a newly created child, called after locking the parent row. */
export async function nextChildPosition(
  db: PoolClient,
  table: MenuChildTable,
  parentId: string,
  sectionId?: string,
): Promise<number> {
  const { parentCol } = CHILD_SPECS[table];
  if (table === 'menu_items' && sectionId !== undefined) {
    const { rows } = await db.query<{ next: number }>(
      'SELECT coalesce(max(position) + 1, 0) AS next FROM menu_items WHERE menu_id = $1 AND section_id = $2',
      [parentId, sectionId],
    );
    return rows[0]?.next ?? 0;
  }
  const { rows } = await db.query<{ next: number }>(
    `SELECT coalesce(max(position) + 1, 0) AS next FROM ${table} WHERE ${parentCol} = $1`,
    [parentId],
  );
  return rows[0]?.next ?? 0;
}
