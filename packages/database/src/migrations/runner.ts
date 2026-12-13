import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import pg from 'pg';
import { MIGRATIONS_DIR } from '../paths.js';
import {
  MigrationError,
  migrationFile,
  planMigrations,
  type AppliedMigration,
  type MigrationFile,
} from './plan.js';

/** Session-level advisory lock held for a whole run, so two runners never interleave. */
const MIGRATION_LOCK = '7301946224118017';

export const MIGRATION_DEFAULTS = Object.freeze({
  /** How long to wait for another runner before giving up. */
  runnerWaitMs: 60_000,
  /** Per file: how long one statement may wait for a table lock held by the application. */
  lockTimeoutMs: 10_000,
  /** Per file: upper bound for any single statement. */
  statementTimeoutMs: 600_000,
});

export interface MigrateOptions {
  /**
   * Connection string of qr_owner (never a superuser: objects must be owned by qr_owner). It must
   * be a direct connection or a session-pooled one: the run holds a session-level advisory lock
   * and resets session state between files, which a transaction pooler (PgBouncer
   * `pool_mode=transaction`) would spread over several server connections. The runner checks
   * that the lock is held by the backend running each file and stops otherwise.
   */
  readonly connectionString: string;
  /** Defaults to packages/database/migrations. */
  readonly directory?: string;
  readonly runnerWaitMs?: number;
  readonly lockTimeoutMs?: number;
  readonly statementTimeoutMs?: number;
  readonly log?: (message: string) => void;
}

export interface MigrateResult {
  readonly applied: readonly string[];
  readonly alreadyApplied: number;
}

/**
 * Every visible entry of the directory must be a migration file. A misnamed file (`0006_x.SQL`,
 * `6_x.sql`, `0006-x.sql`) is an error rather than silently skipped, so it can never be left out
 * of a deployment unnoticed. Hidden files (`.gitkeep`, `.DS_Store`) are ignored.
 */
export async function readMigrations(directory: string = MIGRATIONS_DIR): Promise<MigrationFile[]> {
  const names = (await readdir(directory)).filter((name) => !name.startsWith('.')).sort();
  return Promise.all(
    names.map(async (name) => {
      const path = join(directory, name);
      if (!(await stat(path)).isFile()) throw new MigrationError(`${name}: not a migration file`);
      return migrationFile(name, await readFile(path, 'utf8'));
    }),
  );
}

/**
 * The runner's own table, always schema-qualified: a file may change search_path (even with a
 * plain SET that outlives it), and the record of that file is written in the same transaction.
 */
const MIGRATIONS_TABLE = 'public.schema_migrations';

const ensureTable = `CREATE TABLE IF NOT EXISTS ${MIGRATIONS_TABLE} (
  version integer PRIMARY KEY CHECK (version > 0),
  name text NOT NULL UNIQUE,
  checksum text NOT NULL CHECK (checksum ~ '^[a-f0-9]{64}$'),
  applied_at timestamptz NOT NULL DEFAULT now(),
  applied_by text NOT NULL DEFAULT current_user
)`;

async function refuseSuperuser(client: pg.Client): Promise<void> {
  const { rows } = await client.query<{ super: boolean }>(
    'SELECT rolsuper AS super FROM pg_roles WHERE rolname = current_user',
  );
  if (rows[0]?.super !== false) {
    throw new MigrationError('Run migrations as qr_owner, not as a superuser');
  }
}

/**
 * After a file ran, before its commit: the session must still be qr_owner and still hold the run's
 * lock. The scanner refuses the obvious ways to break either (sql-scan.ts); this also catches
 * dynamic SQL it cannot see, such as EXECUTE of a built string.
 */
async function assertUnchangedSession(client: pg.Client): Promise<void> {
  const { rows } = await client.query<{ same: boolean }>(
    'SELECT current_user = session_user AS same',
  );
  if (!rows[0]?.same) throw new MigrationError('the file changed the role of the session');
  // Within one transaction even a transaction pooler keeps the backend: the file released it.
  await assertSameBackend(client).catch(() => {
    throw new MigrationError('the file released the migration lock');
  });
}

/** Fails unless the backend serving this statement is the one holding the run's lock. */
async function assertSameBackend(client: pg.Client): Promise<void> {
  const { rows } = await client.query<{ held: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM pg_locks
       WHERE locktype = 'advisory' AND pid = pg_backend_pid() AND granted AND objsubid = 1
         AND ((classid::bigint << 32) | objid::bigint) = $1::bigint
     ) AS held`,
    [MIGRATION_LOCK],
  );
  if (!rows[0]?.held) {
    throw new MigrationError(
      'The migration lock is not held by this server connection. Connect directly or through a ' +
        'session pooler, not a transaction pooler (PgBouncer pool_mode=transaction).',
    );
  }
}

const millis = (value: number | undefined, fallback: number, name: string) => {
  const ms = value ?? fallback;
  if (!Number.isSafeInteger(ms) || ms < 1) throw new MigrationError(`${name} must be positive`);
  return ms;
};

/**
 * Applies pending migrations in order, each in its own transaction together with its
 * schema_migrations record and with its own lock and statement timeouts. Refuses to run if an
 * applied file changed, disappeared or a new file sorts before the last applied one. Session
 * state a file may have changed (SET without LOCAL, a role) is reset before the next file.
 */
export async function migrate(options: MigrateOptions): Promise<MigrateResult> {
  const log = options.log ?? (() => undefined);
  const d = MIGRATION_DEFAULTS;
  const wait = millis(options.runnerWaitMs, d.runnerWaitMs, 'runnerWaitMs');
  const lockTimeout = millis(options.lockTimeoutMs, d.lockTimeoutMs, 'lockTimeoutMs');
  const statementTimeout = millis(
    options.statementTimeoutMs,
    d.statementTimeoutMs,
    'statementTimeoutMs',
  );
  const files = await readMigrations(options.directory);
  const client = new pg.Client({ connectionString: options.connectionString });
  await client.connect();
  try {
    await refuseSuperuser(client);
    // SET takes no bind parameters; every interpolated value here is a validated integer.
    await client.query(`SET lock_timeout = ${wait}`);
    await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK]);
    try {
      await client.query('RESET lock_timeout');
      await assertSameBackend(client);
      await client.query(ensureTable);
      const { rows: applied } = await client.query<AppliedMigration>(
        `SELECT version, name, checksum FROM ${MIGRATIONS_TABLE} ORDER BY version`,
      );
      const pending = planMigrations(files, applied);
      for (const file of pending) {
        await client.query('BEGIN');
        try {
          await assertSameBackend(client);
          await client.query(`SET LOCAL lock_timeout = ${lockTimeout}`);
          await client.query(`SET LOCAL statement_timeout = ${statementTimeout}`);
          await client.query(file.sql);
          await assertUnchangedSession(client);
          await client.query(
            `INSERT INTO ${MIGRATIONS_TABLE} (version, name, checksum) VALUES ($1, $2, $3)`,
            [file.version, file.name, file.checksum],
          );
          await client.query('COMMIT');
        } catch (error) {
          await client.query('ROLLBACK');
          throw new MigrationError(
            `${file.name} failed: ${error instanceof Error ? error.message : String(error)}`,
          );
        } finally {
          // A plain SET (or SET ROLE) inside a file outlives its transaction; the next file must
          // start from the connection defaults.
          await client.query('RESET ALL');
          await client.query('RESET ROLE');
        }
        log('applied ' + file.name);
      }
      return { applied: pending.map((file) => file.name), alreadyApplied: applied.length };
    } finally {
      await client.query('SELECT pg_advisory_unlock($1)', [MIGRATION_LOCK]);
    }
  } finally {
    await client.end();
  }
}
