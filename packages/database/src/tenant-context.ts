import type { ClientBase } from 'pg';

export interface TenantContextOptions {
  /**
   * Who acts, recorded by audit triggers (settings_history.actor_id through current_actor()).
   * Unknown (null) until staff accounts exist.
   */
  readonly actorId?: string | null;
}

/**
 * Runs `fn` in one transaction scoped to `tenantId`. Owner tooling only (seed, fixtures, data
 * writers): under FORCE ROW LEVEL SECURITY even qr_owner sees and writes nothing without a
 * tenant context, so each load states which tenant it is for, explicitly and transaction-locally.
 * The actor, if given, is set the same way.
 *
 * This and scopeToTenantOf in apps/api/src/database.ts are the only places that set the context
 * (enforced by ESLint and by test/unit/tenant-context.test.ts). A migration that must touch every
 * tenant does so visibly in its own SQL file instead.
 */
export async function withTenant<T>(
  client: ClientBase,
  tenantId: string,
  fn: () => Promise<T>,
  options: TenantContextOptions = {},
): Promise<T> {
  await client.query('BEGIN');
  try {
    await client.query(
      "SELECT set_config('qr.tenant', $1::uuid::text, true), set_config('qr.actor', coalesce($2::uuid::text, ''), true)",
      [tenantId, options.actorId ?? null],
    );
    const result = await fn();
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  }
}
