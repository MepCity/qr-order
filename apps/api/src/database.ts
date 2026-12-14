import { Pool, type PoolClient } from 'pg';
import { hashQrToken, isQrToken } from '@qr/database';
import { isTimeZone } from '@qr/domain';
import type { DatabaseConfig } from './config.js';
import { notFound } from './errors.js';
import { describeError, type LogSink } from './logging.js';
import { loadPoint, type Point } from './point.repository.js';

/**
 * The only place in the guest API that sets the tenant context (enforced by a unit test and
 * ESLint). resolve_qr_link is a SECURITY DEFINER lookup by token hash; an unknown and a revoked
 * token both return no row and take this same path. The setting is transaction-local, so it
 * cannot follow this client back into the pool.
 */
async function scopeToTenantOf(db: PoolClient, token: string): Promise<string> {
  const scope = await db.query<{ tenant: string; point_id: string }>(
    "SELECT set_config('qr.tenant', l.tenant_id::text, true) AS tenant, l.point_id FROM resolve_qr_link($1) AS l",
    [hashQrToken(token)],
  );
  const pointId = scope.rows[0]?.point_id;
  if (!pointId) throw notFound('UNKNOWN_POINT');
  return pointId;
}

export class Database {
  private readonly pool: Pool;
  constructor(
    config: DatabaseConfig,
    private readonly log: LogSink,
  ) {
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

  /**
   * The service point behind a QR token, without a tenant context or a transaction: only
   * resolve_qr_link runs. Used by the rate limiter for clients whose address is unknown.
   */
  async pointOf(token: string): Promise<string | null> {
    if (!isQrToken(token)) return null;
    const { rows } = await this.pool.query<{ point_id: string }>(
      'SELECT point_id FROM resolve_qr_link($1)',
      [hashQrToken(token)],
    );
    return rows[0]?.point_id ?? null;
  }

  /** Readiness probe: no tenant context, touches no table. */
  async ping(): Promise<void> {
    await this.pool.query('SELECT 1');
  }

  /**
   * Runs `fn` in one transaction of its own without any tenant context: for the few lookups made
   * before a tenant is known (the return page without a session, ledger.payment_by_return, which
   * enters its payment's tenant itself for its write and is the transaction's only call).
   */
  async withoutTenant<T>(fn: (db: PoolClient) => Promise<T>): Promise<T> {
    const db = await this.pool.connect();
    let discard = false;
    try {
      await db.query('BEGIN');
      const result = await fn(db);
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

  /**
   * Runs `fn` in one transaction scoped to the tenant of the point behind QR token `token`.
   * A malformed token never reaches the database but fails exactly like an unknown one.
   */
  async atPoint<T>(token: string, fn: (db: PoolClient, p: Point) => Promise<T>): Promise<T> {
    if (!isQrToken(token)) throw notFound('UNKNOWN_POINT');
    const db = await this.pool.connect();
    let discard = false;
    try {
      await db.query('BEGIN');
      const point = await loadPoint(db, await scopeToTenantOf(db, token));
      // Ordering closes with TIME_ZONE_INVALID (orderingState); this makes the cause visible.
      if (!isTimeZone(point.branch.timeZone))
        this.log({ level: 'error', event: 'invalid_time_zone', branchId: point.branchId });
      const result = await fn(db, point);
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
