import { randomUUID } from 'node:crypto';
import type { ClientBase } from 'pg';

/**
 * Staff-side visit writers. Until the staff API exists (stage D) they are used by the seed and the
 * tests; the staff API will call the same functions. Must run inside the tenant's context
 * (withTenant). AUTO visits are opened by the guest API itself, never here.
 */

/** Opens a STAFF (or STAY) visit at a point. Fails if the point already has an open visit. */
export async function openVisit(
  client: ClientBase,
  tenantId: string,
  pointId: string,
  mode: 'STAFF' | 'STAY' = 'STAFF',
): Promise<string> {
  const id = randomUUID();
  await client.query('INSERT INTO visits (tenant_id, id, point_id, mode) VALUES ($1, $2, $3, $4)', [
    tenantId,
    id,
    pointId,
    mode,
  ]);
  return id;
}

/** Closes a visit now. Its guest sessions stop working at once. False if it was not open. */
export async function closeVisit(client: ClientBase, visitId: string): Promise<boolean> {
  const { rowCount } = await client.query(
    `UPDATE visits SET closed_at = greatest(now(), last_activity_at)
     WHERE id = $1 AND closed_at IS NULL`,
    [visitId],
  );
  return rowCount === 1;
}
