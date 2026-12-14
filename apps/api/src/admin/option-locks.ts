import type { PoolClient } from 'pg';
import { notFound } from '../errors.js';

/**
 * Locks an option group FOR NO KEY UPDATE, or answers 404 when it does not exist. Every choice
 * write the database guard checks (a choice becoming live or getting another component product,
 * 0003_menu.sql) takes this lock first: the guard takes it too, and taking it before the choice
 * row keeps the lock order "group, then choice, then product" of the other choice writers.
 */
export async function lockOptionGroup(db: PoolClient, groupId: string): Promise<void> {
  const { rowCount } = await db.query(
    'SELECT 1 FROM option_groups WHERE id = $1 FOR NO KEY UPDATE',
    [groupId],
  );
  if (rowCount !== 1) throw notFound('NOT_FOUND');
}
