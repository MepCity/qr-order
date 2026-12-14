import { Pool, type PoolClient } from 'pg';
import { isStaffToken } from '@qr/database';
import type { StaffRole } from '@qr/domain';
import type { DatabaseConfig } from '../config.js';
import { unauthorized } from '../errors.js';
import { staffError } from './staff-errors.js';
import { describeError, type LogSink } from '../logging.js';

/** The staff context identity.enter_staff established: who, through which session, in which tenant. */
export interface StaffContext {
  readonly sessionId: string;
  readonly userId: string;
  readonly tenantId: string | null;
  readonly role: StaffRole | null;
}

const ENTER_STAFF = 'SELECT * FROM identity.enter_staff($1, $2)';
const ENTER_STAFF_PASSIVE = 'SELECT * FROM identity.enter_staff_passive($1, $2)';

interface ContextRow {
  session_id: string;
  user_id: string;
  tenant_id: string | null;
  role: StaffRole | null;
}

/**
 * The admin API's connection to PostgreSQL, as qr_staff. The database trusts nothing this
 * process says about tenant or user: every staff transaction starts with enter_staff(raw token),
 * which hashes the token inside the database and derives the context from the live session row
 * (docs/kararlar.md). The token is a statement parameter, never part of the SQL text, and the
 * qr_staff role logs no parameter values (provisioning sets log_parameter_max_length = 0).
 */
export class StaffDatabase {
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
      application_name: 'qr-admin',
    });
    this.pool.on('error', (error) =>
      log({ level: 'error', event: 'db_idle_client_error', error: describeError(error) }),
    );
  }

  async onModuleDestroy() {
    await this.pool.end();
  }

  /** One statement without a staff context: the login steps only. */
  async anonymous<T extends object>(sql: string, params: unknown[]): Promise<T[]> {
    try {
      return (await this.pool.query<T>(sql, params)).rows;
    } catch (error) {
      throw staffError(error);
    }
  }

  /**
   * Runs `fn` in one transaction in the staff context of session token `token`. A missing token is
   * SESSION_REQUIRED; a malformed, unknown, expired or revoked one, or one of a disabled user, is
   * SESSION_INVALID. `correlation` (the request id) is recorded with every audit row. The tenant
   * is pinned for the whole transaction, whatever another request selects meanwhile. Database
   * errors leave through staffError (staff-errors.ts), the pool's one SQLSTATE → HTTP mapping.
   *
   * A route under /v1/admin/ is written as:
   *   withStaff(token, requestId, async (db, context) => {
   *     requirePermission(context, 'menu.write');
   *     … parameterised statements on db …
   *   })
   */
  withStaff<T>(
    token: string | undefined,
    correlation: string | undefined,
    fn: (db: PoolClient, context: StaffContext) => Promise<T>,
  ): Promise<T> {
    return this.run(ENTER_STAFF, token, correlation, fn);
  }

  /**
   * withStaff for the live stream only (docs/kararlar.md 48): the same session checks through
   * identity.enter_staff_passive, which does not record the session as seen (an open stream alone
   * never keeps a session alive) and makes the transaction read-only (nothing can be changed in
   * it). Every other route uses withStaff: only real staff requests keep a session alive.
   */
  withStaffPassive<T>(
    token: string | undefined,
    correlation: string | undefined,
    fn: (db: PoolClient, context: StaffContext) => Promise<T>,
  ): Promise<T> {
    return this.run(ENTER_STAFF_PASSIVE, token, correlation, fn);
  }

  private async run<T>(
    enter: string,
    token: string | undefined,
    correlation: string | undefined,
    fn: (db: PoolClient, context: StaffContext) => Promise<T>,
  ): Promise<T> {
    if (token === undefined) throw unauthorized('SESSION_REQUIRED');
    if (!isStaffToken(token)) throw unauthorized('SESSION_INVALID');
    const db = await this.pool.connect();
    let discard = false;
    try {
      await db.query('BEGIN');
      const { rows } = await db.query<ContextRow>(enter, [token, correlation ?? null]);
      const row = rows[0];
      if (!row) throw unauthorized('SESSION_INVALID');
      const result = await fn(db, {
        sessionId: row.session_id,
        userId: row.user_id,
        tenantId: row.tenant_id,
        role: row.role,
      });
      await db.query('COMMIT');
      return result;
    } catch (error) {
      try {
        await db.query('ROLLBACK');
      } catch {
        discard = true;
      }
      throw staffError(error);
    } finally {
      db.release(discard);
    }
  }
}
