import { Pool, type PoolClient } from 'pg';
import type { PaymentPolicyInput } from '@qr/domain';
import type { DatabaseConfig } from './config.js';
import { notFound } from './errors.js';
import { describeError, type LogSink } from './logging.js';

export interface Point extends PaymentPolicyInput {
  tenant_id: string;
  id: string;
  label: string;
  venue: string;
  brand: string;
  currency: string;
}

/**
 * The only place that sets the tenant context (enforced by a unit test). The setting is
 * transaction-local, so it cannot follow this client back into the pool.
 */
async function scopeToTenantOf(db: PoolClient, code: string): Promise<void> {
  const scope = await db.query<{ tenant: string }>(
    "SELECT set_config('qr.tenant', tenant_for_code($1)::text, true) AS tenant",
    [code],
  );
  if (!scope.rows[0]?.tenant) throw notFound('UNKNOWN_POINT');
}

export class Database {
  private readonly pool: Pool;
  constructor(config: DatabaseConfig, log: LogSink) {
    this.pool = new Pool({
      connectionString: config.url,
      max: config.poolMax,
      connectionTimeoutMillis: config.connectionTimeoutMs,
      statement_timeout: config.statementTimeoutMs,
      lock_timeout: config.lockTimeoutMs,
      idle_in_transaction_session_timeout: config.idleInTransactionTimeoutMs,
      application_name: 'qr-api',
    });
    // An idle client can be terminated by the server. Without a listener the process would exit.
    this.pool.on('error', (error) =>
      log({ level: 'error', event: 'db_idle_client_error', error: describeError(error) }),
    );
  }

  async onModuleDestroy() {
    await this.pool.end();
  }

  /** Readiness probe: no tenant context, touches no table. */
  async ping(): Promise<void> {
    await this.pool.query('SELECT 1');
  }

  /** Runs `fn` in one transaction scoped to the tenant that owns the point `code`. */
  async atPoint<T>(code: string, fn: (db: PoolClient, p: Point) => Promise<T>): Promise<T> {
    const db = await this.pool.connect();
    let discard = false;
    try {
      await db.query('BEGIN');
      await scopeToTenantOf(db, code);
      // Unlocked read: menu, session and receipt only need a consistent statement snapshot.
      // The order transaction re-reads and locks the policy columns it relies on.
      const { rows } = await db.query<Point>(
        `SELECT p.*,v.name as venue,v.brand,v.currency FROM points p
     JOIN venues v ON v.id=p.tenant_id WHERE p.code=$1`,
        [code],
      );
      if (!rows[0]) throw notFound('UNKNOWN_POINT');
      const result = await fn(db, rows[0]);
      await db.query('COMMIT');
      return result;
    } catch (error) {
      try {
        await db.query('ROLLBACK');
      } catch {
        discard = true;
      }
      throw error;
    } finally {
      db.release(discard);
    }
  }
}
