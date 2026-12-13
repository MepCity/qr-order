import type { SettingsLevel } from '@qr/domain';
import type { ClientBase } from 'pg';

/** The node a writer changes and the ancestors it inherits from. */
export interface NodeChain {
  readonly tenant: string;
  readonly branch?: string | undefined;
  readonly area?: string | undefined;
}

/**
 * The locking protocol of owner and (later) staff writers that change what a node inherits:
 * settings documents (putSettings) and menu bindings (bindMenu).
 *
 * The node itself is locked FOR NO KEY UPDATE and every ancestor FOR SHARE. Two writers on the
 * same node queue up, and a writer below waits for a writer above (and vice versa), so a child's
 * write-time validation always sees the parent document that will be in force when it commits:
 * no write skew between a parent tightening and a child being written against the old parent.
 *
 * Guest orders take none of these locks. They read the whole chain in one statement and compare
 * the settings version (see loadPoint in apps/api), so a writer never waits for orders and an
 * order never mixes two versions of the chain.
 */
export async function lockNode(
  client: ClientBase,
  level: SettingsLevel,
  scopeId: string,
  tenantId: string,
): Promise<NodeChain> {
  const one = async <T extends object>(sql: string, params: unknown[]): Promise<T> => {
    const { rows } = await client.query<T>(sql, params);
    if (!rows[0]) throw new Error(`${level} ${scopeId} not found in this tenant`);
    return rows[0];
  };
  switch (level) {
    case 'TENANT':
      await one('SELECT id FROM tenants WHERE id = $1 FOR NO KEY UPDATE', [scopeId]);
      return { tenant: tenantId };
    case 'BRANCH':
      await one('SELECT id FROM tenants WHERE id = $1 FOR SHARE', [tenantId]);
      await one('SELECT id FROM branches WHERE id = $1 FOR NO KEY UPDATE', [scopeId]);
      return { tenant: tenantId };
    case 'AREA': {
      const { branch_id } = await one<{ branch_id: string }>(
        'SELECT branch_id FROM areas WHERE id = $1',
        [scopeId],
      );
      await one('SELECT id FROM tenants WHERE id = $1 FOR SHARE', [tenantId]);
      await one('SELECT id FROM branches WHERE id = $1 FOR SHARE', [branch_id]);
      await one('SELECT id FROM areas WHERE id = $1 FOR NO KEY UPDATE', [scopeId]);
      return { tenant: tenantId, branch: branch_id };
    }
    case 'POINT': {
      const point = await one<{ branch_id: string; area_id: string | null }>(
        'SELECT branch_id, area_id FROM service_points WHERE id = $1',
        [scopeId],
      );
      await one('SELECT id FROM tenants WHERE id = $1 FOR SHARE', [tenantId]);
      await one('SELECT id FROM branches WHERE id = $1 FOR SHARE', [point.branch_id]);
      if (point.area_id) await one('SELECT id FROM areas WHERE id = $1 FOR SHARE', [point.area_id]);
      // Re-read under the lock: the point may have moved between areas meanwhile.
      const locked = await one<{ branch_id: string; area_id: string | null }>(
        'SELECT branch_id, area_id FROM service_points WHERE id = $1 FOR NO KEY UPDATE',
        [scopeId],
      );
      if (locked.branch_id !== point.branch_id || locked.area_id !== point.area_id)
        throw new Error(`POINT ${scopeId} moved while being written; retry`);
      return { tenant: tenantId, branch: locked.branch_id, area: locked.area_id ?? undefined };
    }
  }
}
