import type { PoolClient } from 'pg';
import type { Point } from './point.repository.js';

/** Visits are opened by the seed until the visit lifecycle (stage B2) exists. */
export async function openVisitId(db: PoolClient, p: Point): Promise<string | null> {
  const { rows } = await db.query<{ id: string }>(
    'SELECT id FROM visits WHERE point_id = $1 AND closed_at IS NULL',
    [p.id],
  );
  return rows[0]?.id ?? null;
}

/**
 * Locks the guest's visit if it is still open. With a spend limit the lock is exclusive among
 * orders, so two concurrent rounds cannot both fit under the limit by reading the same total.
 */
export async function lockOpenVisit(
  db: PoolClient,
  p: Point,
  visitId: string,
  exclusive: boolean,
): Promise<boolean> {
  const { rowCount } = await db.query(
    `SELECT 1 FROM visits WHERE tenant_id = $1 AND id = $2 AND closed_at IS NULL
     ${exclusive ? 'FOR NO KEY UPDATE' : 'FOR SHARE'}`,
    [p.tenantId, visitId],
  );
  return rowCount === 1;
}

/** Sum of all rounds recorded for the visit so far, in minor units. */
export async function visitSpend(db: PoolClient, visitId: string): Promise<number> {
  const { rows } = await db.query<{ total: string }>(
    'SELECT coalesce(sum(total_minor), 0)::text AS total FROM rounds WHERE visit_id = $1',
    [visitId],
  );
  return Number(rows[0]?.total ?? 0);
}
