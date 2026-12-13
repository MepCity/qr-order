import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { provisionDatabase } from '../../src/index.js';

/**
 * The lab (scripts/lab.mjs) provides a disposable cluster with the roles already provisioned:
 * QR_TEST_SUPERUSER and QR_TEST_OWNER point at its qr_demo database, QR_DEMO_DATABASE is the
 * runtime role. Each test file works in scratch databases of its own.
 */
const superuser = process.env.QR_TEST_SUPERUSER;
const owner = process.env.QR_TEST_OWNER;
const runtime = process.env.QR_DEMO_DATABASE;
if (
  process.env.QR_MODE !== 'local' ||
  !superuser ||
  !owner ||
  !runtime ||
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
