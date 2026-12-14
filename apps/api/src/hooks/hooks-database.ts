import { Pool } from 'pg';
import type { DatabaseConfig } from '../config.js';
import { describeError, type LogSink } from '../logging.js';

export type HookRecordResult = 'STORED' | 'DUPLICATE' | 'FULL';

/**
 * The notification endpoint's own pool, as qr_hooks: it can name an account's provider and store
 * a sealed notification (ledger.hook_account, ledger.hook_record), nothing else. Each call is a
 * single statement, so its own transaction.
 */
export class HooksDatabase {
  private readonly pool: Pool;

  constructor(config: DatabaseConfig, log: LogSink) {
    this.pool = new Pool({
      connectionString: config.url,
      max: config.poolMax,
      connectionTimeoutMillis: config.connectionTimeoutMs,
      statement_timeout: config.statementTimeoutMs,
      lock_timeout: config.lockTimeoutMs,
      idle_in_transaction_session_timeout: config.idleInTransactionTimeoutMs,
      application_name: 'qr-api-hooks',
    });
    this.pool.on('error', (error) =>
      log({
        level: 'error',
        event: 'db_idle_client_error',
        pool: 'hooks',
        error: describeError(error),
      }),
    );
  }

  async onModuleDestroy(): Promise<void> {
    await this.pool.end();
  }

  /** The account's provider, or null for an id no account has. */
  async provider(accountId: string): Promise<string | null> {
    const { rows } = await this.pool.query<{ provider: string | null }>(
      'SELECT ledger.hook_account($1) AS provider',
      [accountId],
    );
    return rows[0]?.provider ?? null;
  }

  /**
   * STORED; DUPLICATE: the same notification was stored before; FULL: the account has as many
   * unprocessed notifications as it may (nothing stored, a HOOK_BACKLOG finding once a day);
   * null: unknown account.
   */
  async record(
    accountId: string,
    digest: Buffer,
    sealed: Buffer,
    keyVersion: number,
  ): Promise<HookRecordResult | null> {
    const { rows } = await this.pool.query<{ result: string | null }>(
      'SELECT ledger.hook_record($1, $2, $3, $4) AS result',
      [accountId, digest, sealed, keyVersion],
    );
    const result = rows[0]?.result ?? null;
    return result === 'STORED' || result === 'DUPLICATE' || result === 'FULL' ? result : null;
  }
}
