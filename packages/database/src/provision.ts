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
  readonly staff: string;
  readonly mailer: string;
  readonly payments: string;
  readonly hooks: string;
}

/**
 * NOLOGIN roles that own SECURITY DEFINER functions (and, for qr_identity and qr_ledger, the
 * tables of their schema).
 */
const DEFINER_ROLES = ['qr_directory', 'qr_identity', 'qr_ledger'] as const;

/** Schemas whose every object must belong to one definer role once the window closes. */
const OWNED_SCHEMAS = [
  ['identity', 'qr_identity'],
  ['ledger', 'qr_ledger'],
] as const;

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
 * Creates or updates the cluster-wide roles and opens the migration window. Safe to run again.
 *
 * - qr_owner: owns every object but schema identity and runs migrations. Not a superuser,
 *   cannot bypass RLS.
 * - qr_runtime: the guest API. Login, no BYPASSRLS, grants come from migrations.
 * - qr_worker: the cleanup job (apps/worker). Login, no BYPASSRLS; its migration grants and
 *   policies cover exactly the rows the job closes or deletes, in every tenant.
 * - qr_staff: the admin API. Login, no BYPASSRLS; sees rows only through a live staff session.
 *   The server never logs its bind parameters (session tokens and derived keys travel there),
 *   whatever the logging configuration of the cluster or the database says.
 * - qr_mailer: staff mail delivery (apps/worker, mail command). Login, no BYPASSRLS; may only
 *   claim, mark and purge rows of identity.mail_outbox through three identity functions. It is the
 *   only login role that ever reads an invitation or reset token. Parameters never logged either.
 * - qr_payments: the payments service (stage G). Login, no BYPASSRLS; verifies and advances
 *   payments and refunds in every tenant through the functions of schema ledger, and is the only
 *   login role that reads sealed provider credentials and buyer data. Parameters never logged.
 * - qr_hooks: the provider notification endpoint. Login, no BYPASSRLS; may only learn whether a
 *   payment account exists and store a raw (sealed) notification. Parameters never logged.
 * - qr_directory: NOLOGIN owner of the guest API's definer functions in schema public.
 * - qr_identity: NOLOGIN owner of schema identity and of everything in it (tables, functions,
 *   trigger functions). qr_owner holds either only while the migration window is open (below).
 * - qr_ledger: NOLOGIN owner of schema ledger (payments) and of everything in it, like
 *   qr_identity; qr_owner holds it only while the migration window is open.
 * - qr_platform: NOLOGIN, no table rights; holds the platform tooling qr_owner may execute of
 *   schema identity (create_first_owner, disable_staff_user). qr_owner inherits it permanently but
 *   may not SET ROLE to it.
 */
export async function provisionRoles(client: ClientBase, passwords: RolePasswords): Promise<void> {
  for (const secret of [
    passwords.owner,
    passwords.runtime,
    passwords.worker,
    passwords.staff,
    passwords.mailer,
    passwords.payments,
    passwords.hooks,
  ])
    if (!SECRET.test(secret)) throw new Error('Role passwords must be 32–128 letters or digits');
  const locked = 'NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS';
  await ensureRole(client, 'qr_owner', 'LOGIN ' + locked, passwords.owner);
  await ensureRole(client, 'qr_runtime', 'LOGIN ' + locked, passwords.runtime);
  await ensureRole(client, 'qr_worker', 'LOGIN ' + locked, passwords.worker);
  await ensureRole(client, 'qr_staff', 'LOGIN ' + locked, passwords.staff);
  await ensureRole(client, 'qr_mailer', 'LOGIN ' + locked, passwords.mailer);
  await ensureRole(client, 'qr_payments', 'LOGIN ' + locked, passwords.payments);
  await ensureRole(client, 'qr_hooks', 'LOGIN ' + locked, passwords.hooks);
  for (const name of [...DEFINER_ROLES, 'qr_platform'])
    await ensureRole(client, name, 'NOLOGIN ' + locked);
  await client.query('GRANT qr_platform TO qr_owner WITH INHERIT TRUE, SET FALSE');
  // Role-level settings override the server and database configuration for these sessions.
  for (const setting of ['log_parameter_max_length', 'log_parameter_max_length_on_error'])
    for (const role of ['qr_staff', 'qr_mailer', 'qr_payments', 'qr_hooks'])
      await exec(client, 'ALTER ROLE %I SET %I = 0', role, setting);
  await openMigrationWindow(client);
}

/**
 * The migration window: qr_owner may act as the definer roles while migrations run.
 *
 * - qr_identity WITH INHERIT TRUE, SET TRUE: a migration creates, replaces and alters objects of
 *   schema identity (owned by qr_identity) and hands new ones over (ALTER … OWNER needs SET).
 *   While the window is open qr_owner has every right of qr_identity, its row policies included.
 * - qr_ledger WITH INHERIT TRUE, SET TRUE: the same for schema ledger (0011_payments.sql).
 * - qr_directory WITH INHERIT FALSE, SET TRUE: only the hand-over of definer functions; its
 *   cross-tenant policies never apply to qr_owner.
 *
 * Opening needs a superuser (the platform operator, never the application or a migration), but no
 * new role passwords: `provision.js --open-migration-window` (cli/provision.ts) runs only this.
 */
export async function openMigrationWindow(client: ClientBase): Promise<void> {
  await client.query('GRANT qr_identity TO qr_owner WITH INHERIT TRUE, SET TRUE');
  await client.query('GRANT qr_ledger TO qr_owner WITH INHERIT TRUE, SET TRUE');
  await client.query('GRANT qr_directory TO qr_owner WITH INHERIT FALSE, SET TRUE');
}

/** Whether qr_owner currently holds a definer role (the window is open). */
export async function migrationWindowOpen(client: ClientBase): Promise<boolean> {
  const { rows } = await client.query<{ open: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM pg_auth_members AS m
       WHERE m.member = 'qr_owner'::regrole
         AND m.roleid IN ('qr_identity'::regrole, 'qr_directory'::regrole, 'qr_ledger'::regrole)
     ) AS open`,
  );
  return rows[0]?.open === true;
}

export class MigrationWindowError extends Error {
  constructor(readonly strays: readonly string[]) {
    super('Objects of schemas identity and ledger not owned by their role: ' + strays.join(', '));
    this.name = 'MigrationWindowError';
  }
}

/**
 * Takes the definer roles away from qr_owner after the migrations ran (debt item Q2). Always
 * revokes first; then refuses (MigrationWindowError) when a migration left an object in schema
 * identity that qr_identity does not own, or in schema ledger that qr_ledger does not own, since
 * qr_owner could still change it. Run while connected to the migrated database.
 */
export async function closeMigrationWindow(client: ClientBase): Promise<void> {
  await client.query(`REVOKE ${DEFINER_ROLES.join(', ')} FROM qr_owner`);
  const { rows } = await client.query<{ name: string }>(
    `SELECT format('%s %s', kind, name) AS name FROM (
       SELECT 'schema' AS kind, n.nspname::text AS name, n.nspowner AS owner, n.nspname AS home
       FROM pg_namespace AS n WHERE n.nspname = ANY ($1::text[])
       UNION ALL
       SELECT 'relation', c.oid::regclass::text, c.relowner, c.relnamespace::regnamespace::text
       FROM pg_class AS c WHERE c.relnamespace::regnamespace::text = ANY ($1::text[])
       UNION ALL
       SELECT 'function', p.oid::regprocedure::text, p.proowner,
              p.pronamespace::regnamespace::text
       FROM pg_proc AS p WHERE p.pronamespace::regnamespace::text = ANY ($1::text[])
       UNION ALL
       SELECT 'type', t.oid::regtype::text, t.typowner, t.typnamespace::regnamespace::text
       FROM pg_type AS t WHERE t.typnamespace::regnamespace::text = ANY ($1::text[])
     ) AS o
     JOIN unnest($1::text[], $2::text[]) AS s (schema_name, role_name) ON s.schema_name = o.home
     WHERE o.owner <> s.role_name::regrole
     ORDER BY 1`,
    [OWNED_SCHEMAS.map(([schema]) => schema), OWNED_SCHEMAS.map(([, role]) => role)],
  );
  if (rows.length > 0) throw new MigrationWindowError(rows.map((row) => row.name));
}

/**
 * Hands a database to qr_owner (which makes it the owner of the public schema through
 * pg_database_owner) and limits who may connect. Run while connected to that database.
 */
export async function provisionDatabase(client: ClientBase, database: string): Promise<void> {
  await exec(client, 'ALTER DATABASE %I OWNER TO qr_owner', database);
  await exec(client, 'REVOKE ALL ON DATABASE %I FROM PUBLIC', database);
  await exec(
    client,
    'GRANT CONNECT ON DATABASE %I TO qr_runtime, qr_worker, qr_staff, qr_mailer, qr_payments, ' +
      'qr_hooks',
    database,
  );
  await client.query('REVOKE CREATE ON SCHEMA public FROM PUBLIC');
  await installAuditGuard(client);
}

/**
 * The event trigger that keeps the audit trail attached (docs/veri-modeli.md). qr_owner owns the
 * audited tables, so it could drop or disable their `audit` trigger; outside the migration window
 * any DDL that leaves an audited table (identity.audited_tables) without an enabled `audit` trigger
 * calling a qr_identity function of schema identity is rolled back. Event triggers and their
 * functions belong to a superuser: qr_owner can neither drop nor replace them. Not covered:
 * TRUNCATE (no row triggers fire), which the trail therefore does not record.
 */
async function installAuditGuard(client: ClientBase): Promise<void> {
  await client.query('CREATE SCHEMA IF NOT EXISTS qr_guard');
  await client.query('REVOKE ALL ON SCHEMA qr_guard FROM PUBLIC');
  await client.query(`
    CREATE OR REPLACE FUNCTION qr_guard.keep_audit() RETURNS event_trigger
    LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
    AS $guard$
    DECLARE
      missing text;
    BEGIN
      IF to_regclass('identity.audited_tables') IS NULL
         OR pg_has_role('qr_owner', 'qr_identity', 'MEMBER') THEN
        RETURN;
      END IF;
      SELECT string_agg(a.table_name, ', ' ORDER BY a.table_name) INTO missing
      FROM identity.audited_tables AS a
      WHERE NOT EXISTS (
        SELECT 1 FROM pg_trigger AS t JOIN pg_proc AS p ON p.oid = t.tgfoid
        WHERE t.tgrelid = to_regclass(CASE WHEN strpos(a.table_name, '.') > 0
                                       THEN a.table_name ELSE 'public.' || a.table_name END)
          AND t.tgname = 'audit' AND t.tgenabled IN ('O', 'A')
          AND p.pronamespace = 'identity'::regnamespace AND p.proowner = 'qr_identity'::regrole
      );
      IF missing IS NOT NULL THEN
        RAISE EXCEPTION 'the audit trigger of % must stay in place', missing
          USING ERRCODE = 'insufficient_privilege';
      END IF;
    END
    $guard$`);
  await client.query('REVOKE ALL ON FUNCTION qr_guard.keep_audit() FROM PUBLIC');
  await client.query('DROP EVENT TRIGGER IF EXISTS qr_keep_audit');
  await client.query(
    'CREATE EVENT TRIGGER qr_keep_audit ON ddl_command_end EXECUTE FUNCTION qr_guard.keep_audit()',
  );
}
