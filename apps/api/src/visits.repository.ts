import { randomUUID } from 'node:crypto';
import type { ResolvedSettings } from '@qr/domain';
import type { PoolClient } from 'pg';
import { notFound } from './errors.js';
import type { Point } from './point.repository.js';

/**
 * A visit a guest can use: not closed and, for an AUTO visit, not idle past its deadline. An idle
 * AUTO visit is unusable at once, whether or not the cleanup job or a later scan has closed it yet.
 */
const USABLE = `closed_at IS NULL
  AND (idle_minutes IS NULL OR idle_deadline(last_activity_at, idle_minutes) > now())`;

/** The database refused a visit because the point or a node above it is archived. */
const isArchivedPoint = (error: unknown) =>
  typeof error === 'object' &&
  error !== null &&
  (error as { code?: unknown }).code === '23514' &&
  (error as { constraint?: unknown }).constraint === 'visits_live_point';

/** The usable visit at the point, if any. Read-only (menu). */
export async function usableVisitId(db: PoolClient, p: Point): Promise<string | null> {
  const { rows } = await db.query<{ id: string }>(
    `SELECT id FROM visits WHERE point_id = $1 AND ${USABLE}`,
    [p.id],
  );
  return rows[0]?.id ?? null;
}

/**
 * The visit a new guest session joins. Activity is a session opened or a round placed; both move
 * last_activity_at. Steps, each one statement:
 *
 * 1. An AUTO visit at the point that went idle is closed, at the moment it became idle, so it no
 *    longer blocks the "one open visit per point" index.
 * 2. With resolved mode AUTO a new visit is inserted unless one is open. Two phones scanning at
 *    the same moment both reach this insert; the unique index lets one win and the other waits
 *    for it and inserts nothing (ON CONFLICT DO NOTHING), so both join the same visit.
 * 3. The open visit is touched and returned. STAFF and STAY points only ever get here with a
 *    visit staff opened; without one the point is closed (null).
 *
 * Lock order (0004_ordering.sql, visits_hold_hierarchy): step 1 locks the idle visit row, step 2
 * holds the point, its area, branch and brand FOR SHARE. Visit before hierarchy, like every
 * writer; one that locked a hierarchy row first and then a visit could deadlock against this.
 * When the point or a node above it was archived after loadPoint read it, the database refuses
 * the new visit (visits_live_point) and the point answers like an unknown one.
 */
export async function joinVisit(
  db: PoolClient,
  p: Point,
  visit: ResolvedSettings['visit'],
): Promise<string | null> {
  await db.query(
    `UPDATE visits SET closed_at = idle_deadline(last_activity_at, idle_minutes)
     WHERE point_id = $1 AND closed_at IS NULL AND mode = 'AUTO'
       AND idle_deadline(last_activity_at, idle_minutes) <= now()`,
    [p.id],
  );
  if (visit.mode === 'AUTO')
    await db
      .query(
        `INSERT INTO visits (tenant_id, id, point_id, mode, idle_minutes)
         VALUES ($1, $2, $3, 'AUTO', $4)
         ON CONFLICT (tenant_id, point_id) WHERE closed_at IS NULL DO NOTHING`,
        [p.tenantId, randomUUID(), p.id, visit.idleMinutes],
      )
      .catch((error: unknown) => {
        throw isArchivedPoint(error) ? notFound('UNKNOWN_POINT') : error;
      });
  const { rows } = await db.query<{ id: string }>(
    `UPDATE visits SET last_activity_at = greatest(last_activity_at, clock_timestamp())
     WHERE point_id = $1 AND ${USABLE} RETURNING id`,
    [p.id],
  );
  return rows[0]?.id ?? null;
}

/**
 * Records an order as activity on the guest's visit, if the visit is still usable. The row lock
 * this takes serialises the rounds of one visit until commit, so two rounds can never both fit
 * under the spend limit by reading the same total, and staff or the cleanup job closing the
 * visit either waits for the round or makes it fail.
 */
export async function touchVisit(db: PoolClient, visitId: string): Promise<boolean> {
  const { rowCount } = await db.query(
    `UPDATE visits SET last_activity_at = greatest(last_activity_at, clock_timestamp())
     WHERE id = $1 AND ${USABLE}`,
    [visitId],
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
