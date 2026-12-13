import { readdir, readFile } from 'node:fs/promises';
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

export interface MigrateOptions {
  /** Connection string of qr_owner (never a superuser: objects must be owned by qr_owner). */
  readonly connectionString: string;
  /** Defaults to packages/database/migrations. */
  readonly directory?: string;
  /** How long to wait for another runner before giving up. */
  readonly lockTimeoutMs?: number;
  readonly log?: (message: string) => void;
}

export interface MigrateResult {
  readonly applied: readonly string[];
  readonly alreadyApplied: number;
}

export async function readMigrations(directory: string = MIGRATIONS_DIR): Promise<MigrationFile[]> {
  const names = (await readdir(directory)).filter((name) => name.endsWith('.sql')).sort();
  return Promise.all(
    names.map(async (name) => migrationFile(name, await readFile(join(directory, name), 'utf8'))),
  );
}

const ensureTable = `CREATE TABLE IF NOT EXISTS schema_migrations (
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
 * Applies pending migrations in order, each in its own transaction together with its
 * schema_migrations record. Refuses to run if an applied file changed, disappeared or a new file
 * sorts before the last applied one.
 */
export async function migrate(options: MigrateOptions): Promise<MigrateResult> {
  const log = options.log ?? (() => undefined);
  const files = await readMigrations(options.directory);
  const client = new pg.Client({ connectionString: options.connectionString });
  await client.connect();
  try {
    await refuseSuperuser(client);
    await client.query(`SET lock_timeout = ${Math.trunc(options.lockTimeoutMs ?? 60_000)}`);
    await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK]);
    try {
      await client.query('SET lock_timeout = 0');
      await client.query(ensureTable);
      const { rows: applied } = await client.query<AppliedMigration>(
        'SELECT version, name, checksum FROM schema_migrations ORDER BY version',
      );
      const pending = planMigrations(files, applied);
      for (const file of pending) {
        await client.query('BEGIN');
        try {
          await client.query(file.sql);
          await client.query(
            'INSERT INTO schema_migrations (version, name, checksum) VALUES ($1, $2, $3)',
            [file.version, file.name, file.checksum],
          );
          await client.query('COMMIT');
        } catch (error) {
          await client.query('ROLLBACK');
          throw new MigrationError(
            `${file.name} failed: ${error instanceof Error ? error.message : String(error)}`,
          );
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
