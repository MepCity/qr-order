import { randomBytes } from 'node:crypto';
import pg from 'pg';
import {
  closeMigrationWindow,
  migrate,
  openMigrationWindow,
  provisionDatabase,
} from '../../src/index.js';

/**
 * The lab (scripts/lab.mjs) provides a disposable cluster with the roles already provisioned and
 * the migration window closed: QR_TEST_SUPERUSER and QR_TEST_OWNER point at its qr_demo database,
 * QR_DEMO_DATABASE is the runtime role, QR_STAFF_DATABASE the staff role, QR_MAILER_DATABASE
 * the mail role, QR_PAYMENTS_DATABASE the payments service, QR_HOOKS_DATABASE the notification
 * endpoint and QR_WORKER_DATABASE the cleanup job. Each test file works in scratch databases of
 * its own.
 */
const superuser = process.env.QR_TEST_SUPERUSER;
const owner = process.env.QR_TEST_OWNER;
const runtime = process.env.QR_DEMO_DATABASE;
const staff = process.env.QR_STAFF_DATABASE;
const mailer = process.env.QR_MAILER_DATABASE;
const payments = process.env.QR_PAYMENTS_DATABASE;
const hooks = process.env.QR_HOOKS_DATABASE;
const worker = process.env.QR_WORKER_DATABASE;
if (
  process.env.QR_MODE !== 'local' ||
  !superuser ||
  !owner ||
  !runtime ||
  !staff ||
  !mailer ||
  !payments ||
  !hooks ||
  !worker ||
  new URL(superuser).hostname !== '127.0.0.1'
)
  throw Error('Use pnpm verify');

const at = (url: string, database: string) => {
  const target = new URL(url);
  target.pathname = '/' + database;
  return target.href;
};

export interface Scratch {
  readonly name: string;
  readonly owner: string;
  readonly runtime: string;
  readonly staff: string;
  readonly mailer: string;
  readonly payments: string;
  readonly hooks: string;
  readonly worker: string;
  readonly superuser: string;
  drop(): Promise<void>;
}

async function asSuperuser<T>(database: string, fn: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: at(superuser as string, database) });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

/** A fresh, empty database handed to qr_owner exactly like the lab's own. */
export async function scratchDatabase(): Promise<Scratch> {
  const name = 'qr_t_' + randomBytes(6).toString('hex');
  await asSuperuser('qr_demo', (client) => client.query(`CREATE DATABASE ${name}`));
  await asSuperuser(name, (client) => provisionDatabase(client, name));
  return {
    name,
    owner: at(owner as string, name),
    runtime: at(runtime as string, name),
    staff: at(staff as string, name),
    mailer: at(mailer as string, name),
    payments: at(payments as string, name),
    hooks: at(hooks as string, name),
    worker: at(worker as string, name),
    superuser: at(superuser as string, name),
    drop: () =>
      asSuperuser('qr_demo', (client) => client.query(`DROP DATABASE ${name} WITH (FORCE)`)).then(
        () => undefined,
      ),
  };
}

export async function connect(url: string): Promise<pg.Client> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  return client;
}

// Any 64-bit key works; it only has to be the same in every test file.
const WINDOW_LOCK = 72_301_446_118;

/**
 * Opens the migration window (qr_owner may become the definer roles, needed to run migrations)
 * and returns its closer. Role memberships are cluster-wide while test files run in parallel, so
 * a session-level advisory lock in the lab database admits one window at a time; whoever holds
 * the lock without a window (closedWindow) sees the production state.
 */
export async function holdMigrationWindow(open = true): Promise<() => Promise<void>> {
  const client = new pg.Client({ connectionString: at(superuser as string, 'qr_demo') });
  await client.connect();
  try {
    await client.query('SELECT pg_advisory_lock($1)', [WINDOW_LOCK]);
    if (open) await openMigrationWindow(client);
  } catch (error) {
    await client.end();
    throw error;
  }
  return async () => {
    try {
      if (open) await closeMigrationWindow(client);
    } finally {
      // Ending the session releases the lock.
      await client.end();
    }
  };
}

export async function withMigrationWindow<T>(fn: () => Promise<T>, open = true): Promise<T> {
  const close = await holdMigrationWindow(open);
  try {
    return await fn();
  } finally {
    await close();
  }
}

/**
 * Applies every migration to a scratch database, as provisioning does: in an open window. Then
 * lowers the staff scrypt cost to the test one (identity.kdf_policy; a superuser, as an operator
 * raising or lowering it would be).
 */
export async function migrateScratch(db: Scratch) {
  const result = await withMigrationWindow(() => migrate({ connectionString: db.owner }));
  await asSuperuser(db.name, (client) =>
    client.query('UPDATE identity.kdf_policy SET log_n = 10, r = 8, p = 1'),
  );
  return result;
}
