import type { ClientBase } from 'pg';

/**
 * Provisioning, not a migration: creating roles and handing over a database needs a superuser
 * and differs per environment (passwords, secret store). Only local and test runs use this module;
 * production provisioning will live in infrastructure code with the same role design.
 */

const SECRET = /^[A-Za-z0-9]{32,128}$/;

export interface RolePasswords {
  readonly owner: string;
  readonly runtime: string;
  readonly worker: string;
}

async function exec(client: ClientBase, template: string, ...args: string[]): Promise<void> {
  // DDL takes no bind parameters; format() quotes identifiers (%I) and literals (%L) server-side.
  const { rows } = await client.query<{ sql: string }>(
    `SELECT format(${['$1::text', ...args.map((_, i) => '$' + (i + 2) + '::text')].join(', ')}) AS sql`,
    [template, ...args],
  );
  const sql = rows[0]?.sql;
  if (!sql) throw new Error('format() returned nothing');
  await client.query(sql);
}

async function roleExists(client: ClientBase, name: string): Promise<boolean> {
  const { rowCount } = await client.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [name]);
  return rowCount === 1;
}

async function ensureRole(client: ClientBase, name: string, attributes: string, password?: string) {
  const verb = (await roleExists(client, name)) ? 'ALTER' : 'CREATE';
  if (password === undefined) await exec(client, `${verb} ROLE %I ${attributes}`, name);
  else await exec(client, `${verb} ROLE %I ${attributes} PASSWORD %L`, name, password);
}

/**
 * Creates or updates the cluster-wide roles. Safe to run again.
 *
 * - qr_owner: owns every object and runs migrations. Not a superuser, cannot bypass RLS.
 * - qr_runtime: the guest API. Login, no BYPASSRLS, grants come from migrations.
 * - qr_directory: NOLOGIN owner of resolve_qr_link. qr_owner may SET ROLE to it to transfer the
 *   function, but does not inherit its rights (INHERIT FALSE), so its policy never applies to
 *   the owner.
 * - qr_worker: the cleanup job (apps/worker). Login, no BYPASSRLS; its migration grants and
 *   policies cover exactly the rows the job closes or deletes, in every tenant.
 * - qr_staff: NOLOGIN placeholder for the staff API (stage D).
 */
export async function provisionRoles(client: ClientBase, passwords: RolePasswords): Promise<void> {
  for (const secret of [passwords.owner, passwords.runtime, passwords.worker])
    if (!SECRET.test(secret)) throw new Error('Role passwords must be 32–128 letters or digits');
  const locked = 'NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS';
  await ensureRole(client, 'qr_owner', 'LOGIN ' + locked, passwords.owner);
  await ensureRole(client, 'qr_runtime', 'LOGIN ' + locked, passwords.runtime);
  await ensureRole(client, 'qr_worker', 'LOGIN ' + locked, passwords.worker);
  for (const name of ['qr_directory', 'qr_staff'])
    await ensureRole(client, name, 'NOLOGIN ' + locked);
  await client.query('GRANT qr_directory TO qr_owner WITH INHERIT FALSE, SET TRUE');
}

/**
 * Hands a database to qr_owner (which makes it the owner of the public schema through
 * pg_database_owner) and limits who may connect. Run while connected to that database.
 */
export async function provisionDatabase(client: ClientBase, database: string): Promise<void> {
  await exec(client, 'ALTER DATABASE %I OWNER TO qr_owner', database);
  await exec(client, 'REVOKE ALL ON DATABASE %I FROM PUBLIC', database);
  await exec(client, 'GRANT CONNECT ON DATABASE %I TO qr_runtime, qr_worker', database);
  await client.query('REVOKE CREATE ON SCHEMA public FROM PUBLIC');
}
