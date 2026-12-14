-- Staff identity (docs/kimlik-ve-yonetim.md, step K1): accounts, memberships, sessions, the
-- authentication and audit trails, the staff row policies and the identity functions.
--
-- Trust model: the database trusts a live session only, never what the application states. A
-- staff transaction starts with identity.enter_staff(raw token); the context it establishes is
-- the raw token itself, kept in the transaction-local setting qr.staff together with a marker of
-- this transaction and the tenant pinned at that moment. Every check (identity.staff_context)
-- hashes the token again and looks the session up. set_config can put anything into qr.staff, but
-- only a raw token of a live session makes a context, and whoever holds one could call
-- enter_staff anyway. qr.tenant and qr.actor are never read for a qr_staff session.
--
-- The verifier never leaves the database: login is two calls (login_challenge returns the salt
-- and the cost, login_verify compares the key the API derived), and no function returns, and no
-- role but qr_identity may read, the stored verifier, which is SHA-256 of the derived key: a copy
-- of the table is not a set of login credentials.
--
-- Ownership: everything identity code can reach lives in schema `identity` and belongs to
-- qr_identity (NOLOGIN): the tables, the functions, the trigger functions and private copies of
-- every helper they call. Every function pins search_path to pg_catalog, pg_temp and names
-- identity objects with their schema, so no object of another role (qr_owner owns schema public)
-- is ever resolved from identity code. Identity code reads and writes no table of schema public;
-- the only links are foreign keys to public.tenants, whose checks run as that table's owner with
-- row security off. qr_owner creates all this inside the migration window and loses every right
-- on it when the window closes (provisioning, closeMigrationWindow).

-- Created by qr_owner, owned by qr_identity from the start: qr_owner works in it through its
-- window membership (INHERIT) and hands every object over at the end of this file.
CREATE SCHEMA identity AUTHORIZATION qr_identity;

-- ---------------------------------------------------------------------------------------------
-- Tables

-- Platform-level accounts: one person may work for several tenants.
CREATE TABLE identity.staff_users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- Trimmed and lower case; every lookup lowers again.
  email text NOT NULL CHECK (
    email = lower(email) AND char_length(email) BETWEEN 3 AND 254 AND email ~ '^[^@\s]+@[^@\s]+$'
  ),
  display_name text NOT NULL CHECK (btrim(display_name) <> '' AND char_length(display_name) <= 100),
  -- key = scrypt(NFC password, salt, N = 2^kdf_log_n, r, p, 32 bytes), computed by the API;
  -- verifier = SHA-256(key). The parameters are kept per account so that they can be raised.
  password_salt bytea NOT NULL CHECK (octet_length(password_salt) = 16),
  password_verifier bytea NOT NULL CHECK (octet_length(password_verifier) = 32),
  kdf_log_n smallint NOT NULL CHECK (kdf_log_n BETWEEN 10 AND 20),
  kdf_r smallint NOT NULL CHECK (kdf_r BETWEEN 1 AND 32),
  kdf_p smallint NOT NULL CHECK (kdf_p BETWEEN 1 AND 4),
  password_changed_at timestamptz NOT NULL DEFAULT now(),
  disabled_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT staff_users_email_exists UNIQUE (email),
  CONSTRAINT staff_users_kdf_memory CHECK ((1::bigint << kdf_log_n) * 128 * kdf_r <= 134217728)
);

-- The scrypt cost of new verifiers and of the decoy every unknown or disabled address gets. One
-- row; raised by a migration. An account hashed with older parameters is rehashed at its next
-- successful login.
CREATE TABLE identity.kdf_policy (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  log_n smallint NOT NULL CHECK (log_n BETWEEN 10 AND 20),
  r smallint NOT NULL CHECK (r BETWEEN 1 AND 32),
  p smallint NOT NULL CHECK (p BETWEEN 1 AND 4),
  CHECK ((1::bigint << log_n) * 128 * r <= 134217728)
);
INSERT INTO identity.kdf_policy (log_n, r, p) VALUES (17, 8, 1);

-- A person's role in one tenant. Revoking ends a membership for good; a later invitation (K4)
-- creates a new row. Writers: the identity functions only.
CREATE TABLE identity.memberships (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants (id),
  user_id uuid NOT NULL REFERENCES identity.staff_users (id),
  -- Mirrors STAFF_ROLES in @qr/domain.
  role text NOT NULL CHECK (role IN ('OWNER', 'MANAGER', 'STAFF')),
  -- Raised by identity.next_version on every change (If-Match in the staff API).
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz CHECK (revoked_at >= created_at)
);
CREATE UNIQUE INDEX memberships_active ON identity.memberships (tenant_id, user_id)
  WHERE revoked_at IS NULL;
CREATE INDEX memberships_user ON identity.memberships (user_id) WHERE revoked_at IS NULL;

-- One row per tenant with staff: every membership change locks it first, so owner checks and role
-- changes of one tenant run one after another (identity.lock_tenant).
CREATE TABLE identity.tenant_locks (
  tenant_id uuid PRIMARY KEY REFERENCES public.tenants (id)
);

-- One login. The selected tenant lives here, so the API takes the tenant from the session, never
-- from the request. Live: not revoked, seen within 12 hours, opened within 30 days.
CREATE TABLE identity.staff_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES identity.staff_users (id),
  -- SHA-256 of the 256-bit cookie token. The token itself is never stored.
  token_hash bytea NOT NULL UNIQUE CHECK (octet_length(token_hash) = 32),
  tenant_id uuid REFERENCES public.tenants (id),
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  CHECK (last_seen_at >= created_at),
  CHECK (revoked_at >= created_at)
);
CREATE INDEX staff_sessions_user ON identity.staff_sessions (user_id) WHERE revoked_at IS NULL;

-- Failed logins per address (keyed hash of the address as typed, known or not), per 15-minute
-- window. Beyond 20 failures in a window, one attempt per 3 seconds is compared; the others fail
-- without a comparison. Slows guessing at one account from any connection, never locks it.
CREATE TABLE identity.login_throttle (
  email_hash bytea PRIMARY KEY CHECK (octet_length(email_hash) = 32),
  window_started_at timestamptz NOT NULL DEFAULT now(),
  failures integer NOT NULL DEFAULT 0 CHECK (failures >= 0),
  last_failure_at timestamptz
);
CREATE INDEX login_throttle_window ON identity.login_throttle (window_started_at);

-- Platform-level authentication events, append-only. Failed logins are recorded once per address
-- and window (the first failure, and reaching the throttle), not per attempt: the counter above
-- holds the number. A failure stores a keyed hash of the address, never the address.
CREATE TABLE identity.auth_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN ('LOGIN_OK', 'LOGIN_FAILED', 'LOGIN_THROTTLED', 'LOGOUT',
    'SESSION_REVOKED', 'SESSIONS_REVOKED', 'TENANT_SWITCHED', 'PASSWORD_CHANGED',
    'PASSWORD_CHANGE_FAILED', 'PASSWORD_REHASHED', 'USER_CREATED', 'USER_DISABLED',
    -- Staff management: invitations and password resets.
    'INVITATION_ACCEPTED', 'PASSWORD_RESET_REQUESTED', 'PASSWORD_RESET')),
  user_id uuid REFERENCES identity.staff_users (id),
  session_id uuid REFERENCES identity.staff_sessions (id),
  tenant_id uuid REFERENCES public.tenants (id),
  email_hash bytea CHECK (octet_length(email_hash) = 32),
  occurred_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX auth_events_user ON identity.auth_events (user_id, occurred_at)
  WHERE user_id IS NOT NULL;

-- The key of the decoy salts and of the address hashes: without it an unknown address cannot be
-- told from a known one by recomputing its decoy salt.
CREATE TABLE identity.identity_keys (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  pepper bytea NOT NULL CHECK (octet_length(pepper) = 32)
);
INSERT INTO identity.identity_keys (pepper) VALUES (sha256(convert_to(
  gen_random_uuid()::text || gen_random_uuid()::text || gen_random_uuid()::text, 'UTF8')));

-- Tenant-level trail of every change to a management table, written by identity.audit_change,
-- append-only. before/after hold audited columns only (identity.audited_tables).
CREATE TABLE identity.audit_log (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id),
  id bigint GENERATED ALWAYS AS IDENTITY,
  -- The staff user of the live session, else what owner tooling stated (qr.actor).
  actor_id uuid,
  -- Who acted, when there is no person (identity.actor_kind): STAFF a live staff session, GUEST
  -- the guest API, SYSTEM a service of the platform (the payments service rejecting a round
  -- whose payment failed, stage G; the cleanup job), TOOL owner tooling and everything else.
  -- A SYSTEM entry never names a person, whatever qr.actor says.
  actor_kind text NOT NULL CHECK (actor_kind IN ('STAFF', 'GUEST', 'SYSTEM', 'TOOL')),
  session_id uuid,
  action text NOT NULL CHECK (action IN ('INSERT', 'UPDATE', 'DELETE')),
  entity text NOT NULL CHECK (entity ~ '^[a-z][a-z_]{0,62}$'),
  -- The primary key without the tenant, parts joined by ':'.
  entity_id text NOT NULL CHECK (char_length(entity_id) BETWEEN 1 AND 300),
  before jsonb CHECK (jsonb_typeof(before) = 'object'),
  after jsonb CHECK (jsonb_typeof(after) = 'object'),
  -- The request id of the admin API call (X-Request-Id), when there was one.
  correlation_id text CHECK (correlation_id ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$'),
  occurred_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX audit_log_entity ON identity.audit_log (tenant_id, entity, entity_id);

-- Which public tables are audited and which of their columns the trail records. An allow-list:
-- a column is recorded only when listed in `audited`; `unaudited` names the ones left out on
-- purpose (secrets, the tenant, touch timestamps). A schema test fails when a column of an audited
-- table is in neither list. The provisioning event trigger (qr_guard) refuses, outside the
-- migration window, any DDL that leaves one of these tables without its enabled audit trigger.
CREATE TABLE identity.audited_tables (
  table_name text PRIMARY KEY,
  key_columns text[] NOT NULL,
  audited text[] NOT NULL,
  unaudited text[] NOT NULL,
  CHECK (key_columns <@ audited AND NOT audited && unaudited)
);
INSERT INTO identity.audited_tables (table_name, key_columns, audited, unaudited) VALUES
  ('brands', '{id}', '{id,name,theme,version,created_at,archived_at}',
    '{tenant_id,updated_at}'),
  ('branches', '{id}',
    '{id,brand_id,name,currency,time_zone,locales,default_locale,version,created_at,archived_at}',
    '{tenant_id,updated_at}'),
  ('areas', '{id}', '{id,branch_id,name,version,created_at,archived_at}',
    '{tenant_id,updated_at}'),
  ('service_points', '{id}',
    '{id,branch_id,area_id,kind,label,version,created_at,archived_at}', '{tenant_id,updated_at}'),
  -- The token hash is a bearer credential's digest: never in the trail.
  ('qr_links', '{id}', '{id,point_id,version,created_at,revoked_at}', '{tenant_id,token_hash}'),
  ('settings', '{scope_type,scope_id}',
    '{scope_type,scope_id,document,version,created_at,branch_id,area_id,point_id}',
    '{tenant_id,updated_at}'),
  ('products', '{id}',
    '{id,name,description,tax_rate_bp,station,version,created_at,archived_at}',
    '{tenant_id,updated_at}'),
  ('menus', '{id}', '{id,name,version,created_at,archived_at}', '{tenant_id,updated_at}'),
  ('menu_sections', '{menu_id,id}',
    '{menu_id,id,position,name,version,created_at,archived_at}', '{tenant_id,updated_at}'),
  ('menu_items', '{menu_id,product_id}',
    '{menu_id,product_id,section_id,position,price_minor,available,version,created_at,archived_at}',
    '{tenant_id,updated_at}'),
  ('menu_bindings', '{scope_type,scope_id}',
    '{scope_type,scope_id,menu_id,branch_id,area_id,point_id,version,created_at}',
    '{tenant_id}'),
  ('option_groups', '{id}',
    '{id,name,min_select,max_select,version,created_at,archived_at}', '{tenant_id,updated_at}'),
  ('option_choices', '{group_id,id}',
    '{group_id,id,name,position,price_delta_minor,product_id,available,version,created_at,'
    'archived_at}',
    '{tenant_id,updated_at}'),
  ('product_option_groups', '{product_id,group_id}',
    '{product_id,group_id,position,version,created_at}', '{tenant_id}'),
  ('menu_choice_overrides', '{menu_id,group_id,choice_id}',
    '{menu_id,group_id,choice_id,price_delta_minor,available,version,created_at}',
    '{tenant_id,updated_at}');

-- ---------------------------------------------------------------------------------------------
-- Private helpers. Copies of the shared helpers of schema public, so that no identity trigger or
-- function runs code another role can replace.

CREATE FUNCTION identity.touch_updated_at() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END
$$;

CREATE FUNCTION identity.reject_change() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE = 'insufficient_privilege';
END
$$;

CREATE FUNCTION identity.next_version() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  NEW.version := OLD.version + 1;
  RETURN NEW;
END
$$;

CREATE TRIGGER touch BEFORE UPDATE ON identity.memberships
  FOR EACH ROW EXECUTE FUNCTION identity.touch_updated_at();
CREATE TRIGGER version BEFORE UPDATE ON identity.memberships
  FOR EACH ROW EXECUTE FUNCTION identity.next_version();
CREATE TRIGGER append_only BEFORE UPDATE OR DELETE ON identity.auth_events
  FOR EACH ROW EXECUTE FUNCTION identity.reject_change();
CREATE TRIGGER append_only_truncate BEFORE TRUNCATE ON identity.auth_events
  FOR EACH STATEMENT EXECUTE FUNCTION identity.reject_change();
CREATE TRIGGER append_only BEFORE UPDATE OR DELETE ON identity.audit_log
  FOR EACH ROW EXECUTE FUNCTION identity.reject_change();
CREATE TRIGGER append_only_truncate BEFORE TRUNCATE ON identity.audit_log
  FOR EACH STATEMENT EXECUTE FUNCTION identity.reject_change();

-- Equality of two byte strings that always compares every byte: the time taken does not depend
-- on where they differ.
CREATE FUNCTION identity.bytes_equal(a bytea, b bytea) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  diff integer := 0;
BEGIN
  IF a IS NULL OR b IS NULL OR octet_length(a) <> octet_length(b) THEN
    RETURN false;
  END IF;
  FOR i IN 0 .. octet_length(a) - 1 LOOP
    diff := diff | (get_byte(a, i) # get_byte(b, i));
  END LOOP;
  RETURN diff = 0;
END
$$;

-- The stored form of a session token: SHA-256 of the 43-character base64url token, or NULL for
-- anything that is not one.
CREATE FUNCTION identity.token_hash(token text) RETURNS bytea
LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE WHEN token ~ '^[A-Za-z0-9_-]{43}$' THEN sha256(convert_to(token, 'UTF8')) END
$$;

-- Identifies the current transaction of this backend. qr.staff carries it next to the token, so
-- a value that outlived its transaction (set without is_local) makes no context. PARALLEL
-- RESTRICTED like everything that depends on it: a parallel worker has another backend pid.
CREATE FUNCTION identity.context_marker() RETURNS text
LANGUAGE sql STABLE PARALLEL RESTRICTED SET search_path = pg_catalog, pg_temp
AS $$
  SELECT pg_backend_pid()::text || '.'
    || (extract(epoch FROM transaction_timestamp()) * 1000000)::bigint::text
$$;

-- Idle 12 hours, absolute 30 days (docs/kimlik-ve-yonetim.md).
CREATE FUNCTION identity.session_live(created_at timestamptz, last_seen_at timestamptz,
  revoked_at timestamptz) RETURNS boolean
LANGUAGE sql STABLE PARALLEL SAFE SET search_path = pg_catalog, pg_temp
AS $$
  SELECT revoked_at IS NULL
     AND last_seen_at > now() - interval '12 hours'
     AND created_at > now() - interval '30 days'
$$;

-- Mirrors `can` in @qr/domain (a schema test compares the two for every role and action).
CREATE FUNCTION identity.permits(role text, action text) RETURNS boolean
LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path = pg_catalog, pg_temp
AS $$
  SELECT coalesce(CASE action
    WHEN 'catalog.read' THEN role IN ('OWNER', 'MANAGER', 'STAFF')
    WHEN 'orders.read' THEN role IN ('OWNER', 'MANAGER', 'STAFF')
    WHEN 'structure.write' THEN role IN ('OWNER', 'MANAGER')
    WHEN 'settings.write' THEN role IN ('OWNER', 'MANAGER')
    WHEN 'menu.write' THEN role IN ('OWNER', 'MANAGER')
    WHEN 'staff.manage' THEN role = 'OWNER'
    WHEN 'audit.read' THEN role = 'OWNER'
  END, false)
$$;

-- The keyed digest behind decoy salts, decoy verifiers and address hashes.
CREATE FUNCTION identity.digest(purpose text, value text) RETURNS bytea
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT sha256(k.pepper || convert_to(purpose || ':' || value, 'UTF8'))
  FROM identity.identity_keys AS k
$$;

CREATE FUNCTION identity.kdf_policy() RETURNS TABLE (kdf_log_n integer, kdf_r integer,
  kdf_p integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$ SELECT k.log_n::integer, k.r::integer, k.p::integer FROM identity.kdf_policy AS k $$;

-- The request id enter_staff recorded, for the audit trail; anything malformed is dropped.
CREATE FUNCTION identity.correlation() RETURNS text
LANGUAGE sql STABLE PARALLEL RESTRICTED SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE WHEN current_setting('qr.correlation', true) ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$'
    THEN current_setting('qr.correlation', true) END
$$;

-- ---------------------------------------------------------------------------------------------
-- The staff context

-- The live session of this transaction and the role it holds in the tenant pinned by enter_staff
-- (or switch_staff_tenant), or no row. qr.staff is `token/marker/tenant`. tenant_id and role are
-- NULL while no tenant is selected or the membership is gone. The pinned tenant keeps a
-- transaction in one tenant even when the session selects another one meanwhile; it must still be
-- an active membership of the session's user.
CREATE FUNCTION identity.staff_context()
RETURNS TABLE (session_id uuid, user_id uuid, tenant_id uuid, role text)
LANGUAGE sql STABLE PARALLEL RESTRICTED SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT s.id, s.user_id, m.tenant_id, m.role
  FROM (SELECT current_setting('qr.staff', true) AS v) AS q
  JOIN identity.staff_sessions AS s
    ON s.token_hash = identity.token_hash(split_part(q.v, '/', 1))
  JOIN identity.staff_users AS u ON u.id = s.user_id
  LEFT JOIN identity.memberships AS m
    ON m.user_id = s.user_id AND m.revoked_at IS NULL
   AND m.tenant_id::text = split_part(q.v, '/', 3)
  WHERE split_part(q.v, '/', 2) = identity.context_marker()
    AND u.disabled_at IS NULL
    AND identity.session_live(s.created_at, s.last_seen_at, s.revoked_at)
$$;

CREATE FUNCTION identity.current_staff() RETURNS uuid
LANGUAGE sql STABLE PARALLEL RESTRICTED SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$ SELECT c.user_id FROM identity.staff_context() AS c $$;

CREATE FUNCTION identity.current_session() RETURNS uuid
LANGUAGE sql STABLE PARALLEL RESTRICTED SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$ SELECT c.session_id FROM identity.staff_context() AS c $$;

CREATE FUNCTION identity.staff_tenant() RETURNS uuid
LANGUAGE sql STABLE PARALLEL RESTRICTED SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$ SELECT c.tenant_id FROM identity.staff_context() AS c $$;

CREATE FUNCTION identity.staff_role() RETURNS text
LANGUAGE sql STABLE PARALLEL RESTRICTED SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$ SELECT c.role FROM identity.staff_context() AS c $$;

-- Whether the staff of this transaction may perform `action` in its tenant. Policies call it as
-- `(SELECT identity.staff_allows(…))`, so it runs once per statement, not once per row.
CREATE FUNCTION identity.staff_allows(action text) RETURNS boolean
LANGUAGE sql STABLE PARALLEL RESTRICTED SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$ SELECT identity.permits((SELECT c.role FROM identity.staff_context() AS c), action) $$;

-- Every tenant the user of the live session is an active member of (the tenants policy shows
-- their names, for choosing one).
CREATE FUNCTION identity.member_tenants() RETURNS SETOF uuid
LANGUAGE sql STABLE PARALLEL RESTRICTED SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT m.tenant_id
  FROM identity.staff_context() AS c
  JOIN identity.memberships AS m ON m.user_id = c.user_id AND m.revoked_at IS NULL
$$;

-- In a staff session (session user qr_staff) the tenant comes from the live session only: qr.tenant
-- is ignored, a forged one included. Every other role keeps the transaction setting and never
-- reaches identity code. PL/pgSQL plans a branch only when it runs, so those roles need no right
-- on schema identity.
CREATE OR REPLACE FUNCTION public.current_tenant() RETURNS uuid
LANGUAGE plpgsql STABLE PARALLEL RESTRICTED SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF session_user = 'qr_staff' THEN
    RETURN identity.staff_tenant();
  END IF;
  RETURN NULLIF(current_setting('qr.tenant', true), '')::uuid;
END
$$;

-- The same rule for the actor of settings_history.
CREATE OR REPLACE FUNCTION public.current_actor() RETURNS uuid
LANGUAGE plpgsql STABLE PARALLEL RESTRICTED SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF session_user = 'qr_staff' THEN
    RETURN identity.current_staff();
  END IF;
  RETURN NULLIF(current_setting('qr.actor', true), '')::uuid;
END
$$;

-- Opens the staff context of this transaction from the raw cookie token and returns it, or no row
-- for an unknown, expired, revoked or disabled session (the context is then empty). Pins the
-- session's selected tenant for the rest of the transaction. Shared by enter_staff and
-- enter_staff_passive; granted to nobody.
CREATE FUNCTION identity.open_staff_context(token text, correlation text)
RETURNS TABLE (session_id uuid, user_id uuid, tenant_id uuid, role text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  ctx record;
  selected uuid;
BEGIN
  PERFORM set_config('qr.staff', '', true);
  PERFORM set_config('qr.correlation', '', true);
  IF identity.token_hash(token) IS NULL THEN
    RETURN;
  END IF;
  SELECT s.tenant_id INTO selected FROM identity.staff_sessions AS s
  WHERE s.token_hash = identity.token_hash(token);
  PERFORM set_config('qr.staff',
    token || '/' || identity.context_marker() || '/' || coalesce(selected::text, ''), true);
  SELECT c.session_id, c.user_id, c.tenant_id, c.role INTO ctx FROM identity.staff_context() AS c;
  IF NOT FOUND THEN
    PERFORM set_config('qr.staff', '', true);
    RETURN;
  END IF;
  IF correlation ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$' THEN
    PERFORM set_config('qr.correlation', correlation, true);
  END IF;
  RETURN QUERY SELECT ctx.session_id, ctx.user_id, ctx.tenant_id, ctx.role;
END
$$;

-- The staff context of a request (identity.open_staff_context). Records when the session was last
-- seen, at most every five minutes, and never waits for that: a session row locked by another
-- transaction is simply not touched this time. Only this keeps a session from going idle.
CREATE FUNCTION identity.enter_staff(token text, correlation text)
RETURNS TABLE (session_id uuid, user_id uuid, tenant_id uuid, role text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  ctx record;
BEGIN
  SELECT * INTO ctx FROM identity.open_staff_context(token, correlation) AS c;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  UPDATE identity.staff_sessions AS s SET last_seen_at = now()
  WHERE s.id = (
    SELECT x.id FROM identity.staff_sessions AS x
    WHERE x.id = ctx.session_id AND x.last_seen_at < now() - interval '5 minutes'
    FOR UPDATE SKIP LOCKED
  );
  RETURN QUERY SELECT ctx.session_id, ctx.user_id, ctx.tenant_id, ctx.role;
END
$$;

-- The same context with the same checks, for a live stream re-reading the feed (docs/kararlar.md
-- 48): it does not record the session as seen, so an open stream alone never keeps a session
-- alive, and it makes the rest of the transaction read-only, so the context cannot be used to
-- change anything. It widens nothing: whoever holds the token may call enter_staff anyway.
CREATE FUNCTION identity.enter_staff_passive(token text, correlation text)
RETURNS TABLE (session_id uuid, user_id uuid, tenant_id uuid, role text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM set_config('transaction_read_only', 'on', true);
  RETURN QUERY SELECT * FROM identity.open_staff_context(token, correlation);
END
$$;

-- ---------------------------------------------------------------------------------------------
-- Login

-- Step 1: the salt and cost to derive the key with. An unknown or disabled address gets a decoy
-- salt that is stable per address (so asking twice cannot tell) and the current policy cost, the
-- one every new or rehashed account has. The caller chooses nothing.
CREATE FUNCTION identity.login_challenge(email text)
RETURNS TABLE (salt bytea, kdf_log_n integer, kdf_r integer, kdf_p integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT coalesce(u.password_salt,
           substring(identity.digest('decoy-salt', e.address) FROM 1 FOR 16)),
         coalesce(u.kdf_log_n::integer, k.log_n::integer), coalesce(u.kdf_r::integer, k.r::integer),
         coalesce(u.kdf_p::integer, k.p::integer)
  FROM (SELECT lower(btrim(email)) AS address) AS e
  CROSS JOIN identity.kdf_policy AS k
  LEFT JOIN identity.staff_users AS u ON u.email = e.address AND u.disabled_at IS NULL
$$;

-- Step 2: compares SHA-256 of the key the API derived with the stored verifier in constant time
-- (unknown and disabled addresses against a decoy, so every path does the same work) and, on a
-- match, opens a new session for `token` (generated by the API, stored hashed). A user with
-- exactly one tenant has it selected. `rehash` says the account was hashed with another cost than
-- the policy's: the API then calls rehash_staff_password in the new session. Throttled per
-- address (identity.login_throttle). Returns no row on failure.
CREATE FUNCTION identity.login_verify(email text, derived bytea, token text)
RETURNS TABLE (session_id uuid, user_id uuid, tenant_id uuid, rehash boolean)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  address text := lower(btrim(email));
  address_hash bytea := identity.digest('email', lower(btrim(email)));
  account identity.staff_users%ROWTYPE;
  policy identity.kdf_policy%ROWTYPE;
  throttle identity.login_throttle%ROWTYPE;
  matches boolean;
  chosen uuid;
  opened uuid;
BEGIN
  -- Forget windows that ended, a few rows per call, so failures cannot pile up.
  DELETE FROM identity.login_throttle AS t
  WHERE t.email_hash IN (
    SELECT x.email_hash FROM identity.login_throttle AS x
    WHERE x.window_started_at < now() - interval '15 minutes' LIMIT 5
    FOR UPDATE SKIP LOCKED
  );
  INSERT INTO identity.login_throttle AS t (email_hash) VALUES (address_hash)
  ON CONFLICT (email_hash) DO NOTHING;
  SELECT * INTO throttle FROM identity.login_throttle AS t
  WHERE t.email_hash = address_hash FOR UPDATE;
  IF throttle.window_started_at < now() - interval '15 minutes' THEN
    UPDATE identity.login_throttle AS t
    SET window_started_at = now(), failures = 0, last_failure_at = NULL
    WHERE t.email_hash = address_hash
    RETURNING * INTO throttle;
  END IF;
  IF throttle.failures >= 20 AND throttle.last_failure_at > now() - interval '3 seconds' THEN
    RETURN;
  END IF;
  SELECT * INTO account FROM identity.staff_users AS u
  WHERE u.email = address AND u.disabled_at IS NULL;
  matches := identity.bytes_equal(
    coalesce(account.password_verifier, identity.digest('decoy-verifier', address)),
    sha256(coalesce(derived, '')));
  IF NOT matches OR account.id IS NULL OR identity.token_hash(token) IS NULL THEN
    UPDATE identity.login_throttle AS t
    SET failures = t.failures + 1, last_failure_at = now()
    WHERE t.email_hash = address_hash
    RETURNING * INTO throttle;
    IF throttle.failures IN (1, 20) THEN
      INSERT INTO identity.auth_events (kind, user_id, email_hash)
      VALUES (CASE throttle.failures WHEN 1 THEN 'LOGIN_FAILED' ELSE 'LOGIN_THROTTLED' END,
        account.id, address_hash);
    END IF;
    RETURN;
  END IF;
  DELETE FROM identity.login_throttle AS t WHERE t.email_hash = address_hash;
  SELECT * INTO policy FROM identity.kdf_policy;
  SELECT CASE WHEN count(*) = 1 THEN (array_agg(m.tenant_id))[1] END INTO chosen
  FROM identity.memberships AS m WHERE m.user_id = account.id AND m.revoked_at IS NULL;
  INSERT INTO identity.staff_sessions (user_id, token_hash, tenant_id)
  VALUES (account.id, identity.token_hash(token), chosen)
  RETURNING id INTO opened;
  INSERT INTO identity.auth_events (kind, user_id, session_id, tenant_id)
  VALUES ('LOGIN_OK', account.id, opened, chosen);
  RETURN QUERY SELECT opened, account.id, chosen,
    (account.kdf_log_n, account.kdf_r, account.kdf_p) IS DISTINCT FROM
      (policy.log_n, policy.r, policy.p);
END
$$;

-- Right after a login that reported `rehash`: the API derived the key again with a fresh salt and
-- the policy cost (identity.kdf_policy). The current key is checked once more, so only someone who
-- knows the password changes the verifier; other sessions stay.
CREATE FUNCTION identity.rehash_staff_password(current_key bytea, new_salt bytea, new_key bytea)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  ctx record;
  stored bytea;
  policy identity.kdf_policy%ROWTYPE;
BEGIN
  SELECT * INTO ctx FROM identity.staff_context() AS c;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  SELECT u.password_verifier INTO stored FROM identity.staff_users AS u WHERE u.id = ctx.user_id
  FOR NO KEY UPDATE;
  IF NOT identity.bytes_equal(stored, sha256(coalesce(current_key, ''))) THEN
    RETURN false;
  END IF;
  SELECT * INTO policy FROM identity.kdf_policy;
  UPDATE identity.staff_users
  SET password_salt = new_salt, password_verifier = sha256(new_key), kdf_log_n = policy.log_n,
      kdf_r = policy.r, kdf_p = policy.p
  WHERE id = ctx.user_id;
  INSERT INTO identity.auth_events (kind, user_id, session_id, tenant_id)
  VALUES ('PASSWORD_REHASHED', ctx.user_id, ctx.session_id, ctx.tenant_id);
  RETURN true;
END
$$;

-- ---------------------------------------------------------------------------------------------
-- Session functions: each acts on the session of the current staff context only.

CREATE FUNCTION identity.end_staff_session() RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  ctx record;
BEGIN
  SELECT * INTO ctx FROM identity.staff_context() AS c;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  UPDATE identity.staff_sessions SET revoked_at = now() WHERE id = ctx.session_id;
  INSERT INTO identity.auth_events (kind, user_id, session_id, tenant_id)
  VALUES ('LOGOUT', ctx.user_id, ctx.session_id, ctx.tenant_id);
  RETURN true;
END
$$;

CREATE FUNCTION identity.list_staff_sessions()
RETURNS TABLE (id uuid, tenant_id uuid, created_at timestamptz, last_seen_at timestamptz,
  expires_at timestamptz, current boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT s.id, s.tenant_id, s.created_at, s.last_seen_at,
         least(s.last_seen_at + interval '12 hours', s.created_at + interval '30 days'),
         s.id = c.session_id
  FROM identity.staff_context() AS c
  JOIN identity.staff_sessions AS s ON s.user_id = c.user_id
  WHERE identity.session_live(s.created_at, s.last_seen_at, s.revoked_at)
  ORDER BY s.created_at DESC, s.id
$$;

-- Ends one live session of the current user (the current one included). False if there is none.
CREATE FUNCTION identity.revoke_staff_session(target uuid) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  ctx record;
BEGIN
  SELECT * INTO ctx FROM identity.staff_context() AS c;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  UPDATE identity.staff_sessions AS s SET revoked_at = now()
  WHERE s.id = target AND s.user_id = ctx.user_id
    AND identity.session_live(s.created_at, s.last_seen_at, s.revoked_at);
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  INSERT INTO identity.auth_events (kind, user_id, session_id, tenant_id)
  VALUES ('SESSION_REVOKED', ctx.user_id, target, ctx.tenant_id);
  RETURN true;
END
$$;

-- Ends every other live session of the current user; returns how many.
CREATE FUNCTION identity.revoke_other_staff_sessions() RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  ctx record;
  ended integer;
BEGIN
  SELECT * INTO ctx FROM identity.staff_context() AS c;
  IF NOT FOUND THEN
    RETURN 0;
  END IF;
  UPDATE identity.staff_sessions SET revoked_at = now()
  WHERE user_id = ctx.user_id AND id <> ctx.session_id AND revoked_at IS NULL;
  GET DIAGNOSTICS ended = ROW_COUNT;
  INSERT INTO identity.auth_events (kind, user_id, session_id, tenant_id)
  VALUES ('SESSIONS_REVOKED', ctx.user_id, ctx.session_id, ctx.tenant_id);
  RETURN ended;
END
$$;

-- Selects another tenant for the current session, if the user is an active member of it, and
-- pins it for the rest of this transaction.
CREATE FUNCTION identity.switch_staff_tenant(target uuid) RETURNS TABLE (tenant_id uuid, role text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  ctx record;
  granted text;
BEGIN
  SELECT * INTO ctx FROM identity.staff_context() AS c;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  SELECT m.role INTO granted FROM identity.memberships AS m
  WHERE m.tenant_id = target AND m.user_id = ctx.user_id AND m.revoked_at IS NULL;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  UPDATE identity.staff_sessions AS s SET tenant_id = target WHERE s.id = ctx.session_id;
  PERFORM set_config('qr.staff', split_part(current_setting('qr.staff', true), '/', 1) || '/'
    || identity.context_marker() || '/' || target::text, true);
  INSERT INTO identity.auth_events (kind, user_id, session_id, tenant_id)
  VALUES ('TENANT_SWITCHED', ctx.user_id, ctx.session_id, target);
  RETURN QUERY SELECT target, granted;
END
$$;

-- Who the current user is, for GET /v1/admin/auth/me.
CREATE FUNCTION identity.staff_profile()
RETURNS TABLE (user_id uuid, email text, display_name text, session_id uuid, tenant_id uuid,
  role text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT u.id, u.email, u.display_name, c.session_id, c.tenant_id, c.role
  FROM identity.staff_context() AS c JOIN identity.staff_users AS u ON u.id = c.user_id
$$;

-- The user's active memberships. Tenant names are read through public.tenants, whose staff policy
-- shows member tenants (identity code reads no public table).
CREATE FUNCTION identity.staff_memberships() RETURNS TABLE (tenant_id uuid, role text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT m.tenant_id, m.role
  FROM identity.staff_context() AS c
  JOIN identity.memberships AS m ON m.user_id = c.user_id AND m.revoked_at IS NULL
  ORDER BY m.tenant_id
$$;

-- ---------------------------------------------------------------------------------------------
-- Password change: the API derives the current key with the user's own salt and cost and a new key
-- with a fresh salt and the policy cost (both from staff_password_challenge); the database checks
-- the current one in constant time, stores the new verifier and ends every other session.

CREATE FUNCTION identity.staff_password_challenge()
RETURNS TABLE (salt bytea, kdf_log_n integer, kdf_r integer, kdf_p integer, next_log_n integer,
  next_r integer, next_p integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT u.password_salt, u.kdf_log_n::integer, u.kdf_r::integer, u.kdf_p::integer,
         k.log_n::integer, k.r::integer, k.p::integer
  FROM identity.staff_context() AS c
  JOIN identity.staff_users AS u ON u.id = c.user_id
  CROSS JOIN identity.kdf_policy AS k
$$;

CREATE FUNCTION identity.change_staff_password(current_key bytea, new_salt bytea, new_key bytea)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  ctx record;
  stored bytea;
  policy identity.kdf_policy%ROWTYPE;
BEGIN
  SELECT * INTO ctx FROM identity.staff_context() AS c;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  SELECT u.password_verifier INTO stored FROM identity.staff_users AS u WHERE u.id = ctx.user_id
  FOR NO KEY UPDATE;
  IF NOT identity.bytes_equal(stored, sha256(coalesce(current_key, ''))) THEN
    INSERT INTO identity.auth_events (kind, user_id, session_id, tenant_id)
    VALUES ('PASSWORD_CHANGE_FAILED', ctx.user_id, ctx.session_id, ctx.tenant_id);
    RETURN false;
  END IF;
  SELECT * INTO policy FROM identity.kdf_policy;
  UPDATE identity.staff_users
  SET password_salt = new_salt, password_verifier = sha256(new_key), kdf_log_n = policy.log_n,
      kdf_r = policy.r, kdf_p = policy.p, password_changed_at = now()
  WHERE id = ctx.user_id;
  UPDATE identity.staff_sessions SET revoked_at = now()
  WHERE user_id = ctx.user_id AND id <> ctx.session_id AND revoked_at IS NULL;
  INSERT INTO identity.auth_events (kind, user_id, session_id, tenant_id)
  VALUES ('PASSWORD_CHANGED', ctx.user_id, ctx.session_id, ctx.tenant_id);
  RETURN true;
END
$$;

-- ---------------------------------------------------------------------------------------------
-- Membership invariants, enforced for every writer by the triggers below:
--   * a tenant keeps at least one active OWNER (membership not revoked, user not disabled);
--   * in a staff transaction nobody changes or revokes their own membership;
--   * in a staff transaction only a current OWNER of the tenant changes memberships.
--
-- Every membership change first locks the tenant's row in identity.tenant_locks, then checks.
-- Two owners demoting each other, or one granting OWNER while being demoted, queue on that lock;
-- the second checks again after the first committed and fails. That second check needs a fresh
-- snapshot, which only READ COMMITTED gives, so a membership change is refused under any other
-- isolation level. set_member_role and revoke_member take the tenant lock before touching a
-- membership row; disabling a user locks the user row, then the tenant locks in tenant order.

CREATE FUNCTION identity.lock_tenant(tenant uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'memberships can only change under READ COMMITTED'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'memberships_owner_read_committed';
  END IF;
  INSERT INTO identity.tenant_locks (tenant_id) VALUES (tenant) ON CONFLICT DO NOTHING;
  PERFORM 1 FROM identity.tenant_locks AS l WHERE l.tenant_id = tenant FOR UPDATE;
END
$$;

CREATE FUNCTION identity.keep_an_owner(tenant uuid, leaving uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM identity.memberships AS m JOIN identity.staff_users AS u ON u.id = m.user_id
    WHERE m.tenant_id = tenant AND m.role = 'OWNER' AND m.revoked_at IS NULL
      AND u.disabled_at IS NULL AND m.user_id <> leaving
  ) THEN
    RAISE EXCEPTION 'a tenant keeps at least one active owner'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'memberships_last_owner';
  END IF;
END
$$;

CREATE FUNCTION identity.membership_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  subject identity.memberships%ROWTYPE;
  actor uuid;
  actor_role text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    subject := OLD;
  ELSE
    subject := NEW;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF (NEW.tenant_id, NEW.user_id) IS DISTINCT FROM (OLD.tenant_id, OLD.user_id) THEN
      RAISE EXCEPTION 'a membership keeps its tenant and user'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'memberships_fixed';
    END IF;
    IF OLD.revoked_at IS NOT NULL THEN
      RAISE EXCEPTION 'a revoked membership is final'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'memberships_revoked_final';
    END IF;
  END IF;
  -- First the lock, then every check: each statement below sees what committed before it.
  PERFORM identity.lock_tenant(subject.tenant_id);
  actor := identity.current_staff();
  -- The one change of one's own membership: joining a tenant with a usable invitation addressed
  -- to oneself, for its role (identity.join_invitation, 0007_staff_admin.sql). Nobody else may.
  IF actor IS NOT NULL AND TG_OP = 'INSERT' AND subject.user_id = actor AND EXISTS (
    SELECT 1 FROM identity.invitations AS i
    JOIN identity.staff_users AS u ON u.id = actor AND u.email = i.email
    WHERE i.tenant_id = subject.tenant_id AND i.role = subject.role
      AND identity.invitation_usable(i)
  ) THEN
    RETURN NEW;
  END IF;
  IF actor IS NOT NULL THEN
    IF subject.user_id = actor THEN
      RAISE EXCEPTION 'nobody changes their own membership'
        USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'memberships_not_self';
    END IF;
    -- Read after the lock: an owner demoted meanwhile no longer changes anyone.
    SELECT m.role INTO actor_role FROM identity.memberships AS m
    JOIN identity.staff_users AS u ON u.id = m.user_id AND u.disabled_at IS NULL
    WHERE m.tenant_id = subject.tenant_id AND m.user_id = actor AND m.revoked_at IS NULL;
    IF actor_role IS DISTINCT FROM 'OWNER' THEN
      RAISE EXCEPTION 'only an owner changes memberships'
        USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'memberships_owner_by_owner';
    END IF;
  END IF;
  IF TG_OP <> 'INSERT' AND OLD.role = 'OWNER' AND OLD.revoked_at IS NULL
     AND (TG_OP = 'DELETE' OR NEW.role <> 'OWNER' OR NEW.revoked_at IS NOT NULL) THEN
    PERFORM identity.keep_an_owner(OLD.tenant_id, OLD.user_id);
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER guard BEFORE INSERT OR UPDATE OR DELETE ON identity.memberships
  FOR EACH ROW EXECUTE FUNCTION identity.membership_guard();

-- Disabling a user passes the last-owner check in every tenant they own (in tenant order, so two
-- disables never wait for each other in opposite order).
CREATE FUNCTION identity.staff_user_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  owned uuid;
BEGIN
  IF OLD.disabled_at IS NULL AND NEW.disabled_at IS NOT NULL THEN
    FOR owned IN
      SELECT m.tenant_id FROM identity.memberships AS m
      WHERE m.user_id = NEW.id AND m.role = 'OWNER' AND m.revoked_at IS NULL
      ORDER BY m.tenant_id
    LOOP
      PERFORM identity.lock_tenant(owned);
      PERFORM identity.keep_an_owner(owned, NEW.id);
    END LOOP;
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER guard BEFORE UPDATE OF disabled_at ON identity.staff_users
  FOR EACH ROW EXECUTE FUNCTION identity.staff_user_guard();

-- A disabled user's sessions all end.
CREATE FUNCTION identity.staff_user_disabled() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  UPDATE identity.staff_sessions SET revoked_at = now()
  WHERE user_id = NEW.id AND revoked_at IS NULL;
  RETURN NULL;
END
$$;
CREATE TRIGGER sessions_end AFTER UPDATE OF disabled_at ON identity.staff_users
  FOR EACH ROW WHEN (OLD.disabled_at IS NULL AND NEW.disabled_at IS NOT NULL)
  EXECUTE FUNCTION identity.staff_user_disabled();

-- Tells the API, at commit, whose live streams to check again now instead of at their next
-- re-validation (docs/kararlar.md 48): `session:<id>` when a session ends (logout, revocation,
-- password change, disabled user) or selects another tenant, `user:<id>` when a membership of
-- the user is revoked or changes its role. Ids only; the API re-validates each stream with its own
-- session, so a notification can trigger a check but never decides anything.
CREATE FUNCTION identity.session_changed() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF TG_TABLE_NAME = 'staff_sessions' THEN
    PERFORM pg_notify('qr_staff_session', 'session:' || NEW.id::text);
  ELSE
    PERFORM pg_notify('qr_staff_session', 'user:' || NEW.user_id::text);
  END IF;
  RETURN NULL;
END
$$;
CREATE TRIGGER stream_check AFTER UPDATE OF revoked_at, tenant_id ON identity.staff_sessions
  FOR EACH ROW WHEN (OLD.revoked_at IS NULL AND NEW.revoked_at IS NOT NULL
    OR OLD.tenant_id IS DISTINCT FROM NEW.tenant_id)
  EXECUTE FUNCTION identity.session_changed();
CREATE TRIGGER stream_check AFTER UPDATE OF revoked_at, role ON identity.memberships
  FOR EACH ROW WHEN (OLD.revoked_at IS NULL AND NEW.revoked_at IS NOT NULL
    OR OLD.role IS DISTINCT FROM NEW.role)
  EXECUTE FUNCTION identity.session_changed();

-- Membership changes by an OWNER in the staff context (the API checks first, the database again;
-- the trigger checks once more after taking the tenant lock). With `expected_version` (If-Match in
-- the staff API) a membership changed meanwhile is refused (memberships_version). False: no active
-- membership of `target` in the tenant. Assigning the role it already has is a no-op.
CREATE FUNCTION identity.set_member_role(target uuid, new_role text,
  expected_version integer DEFAULT NULL) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  ctx record;
  current_version integer;
  current_role_name text;
BEGIN
  SELECT * INTO ctx FROM identity.staff_context() AS c;
  IF NOT FOUND OR NOT identity.permits(ctx.role, 'staff.manage') THEN
    RAISE EXCEPTION 'managing staff needs an owner' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM identity.lock_tenant(ctx.tenant_id);
  SELECT m.version, m.role INTO current_version, current_role_name
  FROM identity.memberships AS m
  WHERE m.tenant_id = ctx.tenant_id AND m.user_id = target AND m.revoked_at IS NULL;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  IF expected_version IS NOT NULL AND expected_version <> current_version THEN
    RAISE EXCEPTION 'the membership changed meanwhile'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'memberships_version';
  END IF;
  -- The same role again changes nothing: no new version, no audit row.
  IF current_role_name = new_role THEN
    RETURN true;
  END IF;
  -- "role" quoted: the migration scanner reads an unquoted `SET role` as a role change.
  UPDATE identity.memberships SET "role" = new_role
  WHERE tenant_id = ctx.tenant_id AND user_id = target AND revoked_at IS NULL;
  RETURN FOUND;
END
$$;

CREATE FUNCTION identity.revoke_member(target uuid, expected_version integer DEFAULT NULL)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  ctx record;
  current_version integer;
BEGIN
  SELECT * INTO ctx FROM identity.staff_context() AS c;
  IF NOT FOUND OR NOT identity.permits(ctx.role, 'staff.manage') THEN
    RAISE EXCEPTION 'managing staff needs an owner' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM identity.lock_tenant(ctx.tenant_id);
  SELECT m.version INTO current_version FROM identity.memberships AS m
  WHERE m.tenant_id = ctx.tenant_id AND m.user_id = target AND m.revoked_at IS NULL;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  IF expected_version IS NOT NULL AND expected_version <> current_version THEN
    RAISE EXCEPTION 'the membership changed meanwhile'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'memberships_version';
  END IF;
  UPDATE identity.memberships SET revoked_at = now()
  WHERE tenant_id = ctx.tenant_id AND user_id = target AND revoked_at IS NULL;
  RETURN FOUND;
END
$$;

-- ---------------------------------------------------------------------------------------------
-- Platform tooling (qr_owner): the first OWNER of a tenant (pnpm staff:create) and disabling an
-- account. Self-registration does not exist. An address that already has an account is refused
-- (staff_users_email_exists): joining a second tenant is an invitation (K4), and nothing here may
-- touch an existing account's password.

CREATE FUNCTION identity.create_first_owner(tenant uuid, email text, display_name text,
  salt bytea, key bytea) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  created uuid;
  policy identity.kdf_policy%ROWTYPE;
BEGIN
  PERFORM identity.lock_tenant(tenant);
  IF EXISTS (SELECT 1 FROM identity.memberships AS m
             WHERE m.tenant_id = tenant AND m.revoked_at IS NULL) THEN
    RAISE EXCEPTION 'the tenant already has staff; invite instead'
      USING ERRCODE = 'unique_violation', CONSTRAINT = 'memberships_first_owner';
  END IF;
  IF EXISTS (SELECT 1 FROM identity.staff_users AS u
             WHERE u.email = lower(btrim(create_first_owner.email))) THEN
    RAISE EXCEPTION 'an account with this address exists; invite it instead'
      USING ERRCODE = 'unique_violation', CONSTRAINT = 'staff_users_email_exists';
  END IF;
  SELECT * INTO policy FROM identity.kdf_policy;
  INSERT INTO identity.staff_users
    (email, display_name, password_salt, password_verifier, kdf_log_n, kdf_r, kdf_p)
  VALUES (lower(btrim(create_first_owner.email)), btrim(create_first_owner.display_name), salt,
    sha256(key), policy.log_n, policy.r,
    policy.p)
  RETURNING id INTO created;
  INSERT INTO identity.memberships (tenant_id, user_id, role) VALUES (tenant, created, 'OWNER');
  INSERT INTO identity.auth_events (kind, user_id, tenant_id)
  VALUES ('USER_CREATED', created, tenant);
  RETURN created;
END
$$;

CREATE FUNCTION identity.disable_staff_user(target uuid) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  UPDATE identity.staff_users SET disabled_at = now() WHERE id = target AND disabled_at IS NULL;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  INSERT INTO identity.auth_events (kind, user_id) VALUES ('USER_DISABLED', target);
  RETURN true;
END
$$;

-- ---------------------------------------------------------------------------------------------
-- Audit trail: one row per changed row of an audited table, whoever writes it. Records only the
-- columns identity.audited_tables lists as audited; an UPDATE records the changed ones.

-- The kind of actor of this statement (audit_log.actor_kind), from the live staff session and
-- the login role, never from a setting the caller could choose.
CREATE FUNCTION identity.actor_kind(staff uuid) RETURNS text
LANGUAGE sql STABLE PARALLEL RESTRICTED SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE
    WHEN staff IS NOT NULL THEN 'STAFF'
    WHEN session_user = 'qr_runtime' THEN 'GUEST'
    WHEN session_user IN ('qr_payments', 'qr_hooks', 'qr_worker', 'qr_mailer') THEN 'SYSTEM'
    ELSE 'TOOL' END
$$;

-- Tables of schema public are listed by name, those of schema ledger (stage G,
-- 0011_payments.sql) as `ledger.<table>`; the entity is the table name either way.
CREATE FUNCTION identity.audit_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  config identity.audited_tables%ROWTYPE;
  old_row jsonb;
  new_row jsonb;
  subject jsonb;
  shown text[];
  key text;
  actor uuid;
  kind text;
BEGIN
  SELECT * INTO config FROM identity.audited_tables AS a
  WHERE a.table_name = CASE TG_TABLE_SCHEMA WHEN 'public' THEN TG_TABLE_NAME
                                            WHEN 'ledger' THEN 'ledger.' || TG_TABLE_NAME END;
  IF NOT FOUND THEN
    RAISE EXCEPTION '%.% is not an audited table', TG_TABLE_SCHEMA, TG_TABLE_NAME;
  END IF;
  IF TG_OP <> 'INSERT' THEN
    old_row := to_jsonb(OLD);
  END IF;
  IF TG_OP <> 'DELETE' THEN
    new_row := to_jsonb(NEW);
  END IF;
  subject := coalesce(new_row, old_row);
  SELECT string_agg(subject ->> k, ':' ORDER BY ord) INTO key
  FROM unnest(config.key_columns) WITH ORDINALITY AS c(k, ord);
  IF TG_OP = 'UPDATE' THEN
    SELECT coalesce(array_agg(k), '{}') INTO shown FROM unnest(config.audited) AS k
    WHERE new_row -> k IS DISTINCT FROM old_row -> k;
  ELSE
    shown := config.audited;
  END IF;
  old_row := (SELECT coalesce(jsonb_object_agg(k, old_row -> k), '{}')
              FROM unnest(shown) AS k WHERE old_row ? k);
  new_row := (SELECT coalesce(jsonb_object_agg(k, new_row -> k), '{}')
              FROM unnest(shown) AS k WHERE new_row ? k);
  actor := identity.current_staff();
  kind := identity.actor_kind(actor);
  IF actor IS NULL AND session_user <> 'qr_staff' AND kind <> 'SYSTEM' THEN
    actor := NULLIF(current_setting('qr.actor', true), '')::uuid;
  END IF;
  INSERT INTO identity.audit_log (tenant_id, actor_id, actor_kind, session_id, action, entity,
    entity_id, before, after, correlation_id)
  VALUES ((subject ->> 'tenant_id')::uuid, actor, kind, identity.current_session(), TG_OP,
          TG_TABLE_NAME, key,
          CASE WHEN TG_OP = 'INSERT' THEN NULL ELSE old_row END,
          CASE WHEN TG_OP = 'DELETE' THEN NULL ELSE new_row END,
          identity.correlation());
  RETURN NULL;
END
$$;

DO $$
DECLARE
  audited record;
BEGIN
  FOR audited IN SELECT table_name FROM identity.audited_tables ORDER BY table_name LOOP
    EXECUTE format('CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.%I '
      'FOR EACH ROW EXECUTE FUNCTION identity.audit_change()', audited.table_name);
  END LOOP;
END
$$;

-- Role changes and revocations are tenant events too: identity tables with an entry named
-- `identity.<table>` are written to the same trail by audit_identity, from that entry's allow-list.
-- The actor is the staff user of the live session only (identity code never reads qr.actor).
INSERT INTO identity.audited_tables (table_name, key_columns, audited, unaudited)
VALUES ('identity.memberships', '{user_id}', '{user_id,role,created_at,revoked_at}',
  '{id,tenant_id,version,updated_at}');
CREATE FUNCTION identity.audit_identity() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  config identity.audited_tables%ROWTYPE;
  old_row jsonb;
  new_row jsonb;
  subject jsonb;
  shown text[];
  key text;
BEGIN
  SELECT * INTO config FROM identity.audited_tables AS a
  WHERE a.table_name = TG_TABLE_SCHEMA || '.' || TG_TABLE_NAME AND TG_TABLE_SCHEMA = 'identity';
  IF NOT FOUND THEN
    RAISE EXCEPTION '%.% is not an audited table', TG_TABLE_SCHEMA, TG_TABLE_NAME;
  END IF;
  IF TG_OP <> 'INSERT' THEN
    old_row := to_jsonb(OLD);
  END IF;
  IF TG_OP <> 'DELETE' THEN
    new_row := to_jsonb(NEW);
  END IF;
  subject := coalesce(new_row, old_row);
  SELECT string_agg(subject ->> k, ':' ORDER BY ord) INTO key
  FROM unnest(config.key_columns) WITH ORDINALITY AS c(k, ord);
  IF TG_OP = 'UPDATE' THEN
    SELECT coalesce(array_agg(k), '{}') INTO shown FROM unnest(config.audited) AS k
    WHERE new_row -> k IS DISTINCT FROM old_row -> k;
  ELSE
    shown := config.audited;
  END IF;
  INSERT INTO identity.audit_log (tenant_id, actor_id, actor_kind, session_id, action, entity,
    entity_id, before, after, correlation_id)
  VALUES ((subject ->> 'tenant_id')::uuid, identity.current_staff(),
          identity.actor_kind(identity.current_staff()), identity.current_session(), TG_OP,
          TG_TABLE_NAME, key,
          CASE WHEN TG_OP = 'INSERT' THEN NULL ELSE
            (SELECT coalesce(jsonb_object_agg(k, old_row -> k), '{}') FROM unnest(shown) AS k) END,
          CASE WHEN TG_OP = 'DELETE' THEN NULL ELSE
            (SELECT coalesce(jsonb_object_agg(k, new_row -> k), '{}') FROM unnest(shown) AS k) END,
          identity.correlation());
  RETURN NULL;
END
$$;
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON identity.memberships
  FOR EACH ROW EXECUTE FUNCTION identity.audit_identity();

-- ---------------------------------------------------------------------------------------------
-- Row-level security of the identity tables: only qr_identity, through its functions; the OWNER
-- of the pinned tenant reads its audit trail.

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['staff_users', 'kdf_policy', 'memberships', 'tenant_locks',
    'staff_sessions', 'login_throttle', 'auth_events', 'identity_keys', 'audit_log',
    'audited_tables']
  LOOP
    EXECUTE format(
      'ALTER TABLE identity.%I ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY identity_only ON identity.%I TO qr_identity '
      'USING (true) WITH CHECK (true)', t);
  END LOOP;
END
$$;
CREATE POLICY staff_reads ON identity.audit_log FOR SELECT TO qr_staff
  USING (tenant_id = (SELECT identity.staff_tenant())
    AND (SELECT identity.staff_allows('audit.read')));

-- ---------------------------------------------------------------------------------------------
-- qr_staff on schema public: the admin API. Reads its tenant's management tables, orders for staff
-- reading and the settings history; writes only where identity.permits allows the role, column by
-- column like qr_runtime. No guest write path (visits, guests, rounds, lines, outbox).
--
-- Every table keeps its tenant_scope policy (permissive, for every role); the RESTRICTIVE policies
-- below bound qr_staff whatever else is ever added. Each calls its functions in a sub-select, so
-- they run once per statement (an InitPlan), not once per row.

GRANT SELECT (id, name, payment_capabilities, created_at, updated_at) ON tenants TO qr_staff;
-- UPDATE (updated_at) only lets writers lock the tenant row (lockNode); the policy refuses any
-- real update.
GRANT UPDATE (updated_at) ON tenants TO qr_staff;
-- The name of every tenant the user belongs to, for choosing one; the pinned tenant's row as any
-- other table's.
CREATE POLICY staff_member_tenants ON tenants FOR SELECT TO qr_staff
  USING (id IN (SELECT identity.member_tenants()));
CREATE POLICY staff_reads ON tenants AS RESTRICTIVE FOR SELECT TO qr_staff
  USING ((id = (SELECT identity.staff_tenant()) AND (SELECT identity.staff_allows('catalog.read')))
    OR id IN (SELECT identity.member_tenants()));
CREATE POLICY staff_locks ON tenants AS RESTRICTIVE FOR UPDATE TO qr_staff
  USING (id = (SELECT identity.staff_tenant())
    AND ((SELECT identity.staff_allows('settings.write'))
      OR (SELECT identity.staff_allows('menu.write'))))
  WITH CHECK (false);

GRANT SELECT ON brands, branches, areas, service_points, settings, settings_history, products,
  menus, menu_sections, menu_items, menu_bindings, option_groups, option_choices,
  product_option_groups, menu_choice_overrides, visits, rounds, lines, line_selections TO qr_staff;
-- The token hash of a QR link is not for staff eyes: the raw token is shown once, at creation.
GRANT SELECT (tenant_id, id, point_id, version, created_at, revoked_at) ON qr_links TO qr_staff;

GRANT INSERT (tenant_id, id, name, theme, archived_at), UPDATE (name, theme, archived_at)
  ON brands TO qr_staff;
GRANT INSERT (tenant_id, id, brand_id, name, currency, time_zone, locales, default_locale,
  archived_at), UPDATE (name, currency, time_zone, locales, default_locale, archived_at)
  ON branches TO qr_staff;
GRANT INSERT (tenant_id, id, branch_id, name, archived_at), UPDATE (name, archived_at)
  ON areas TO qr_staff;
GRANT INSERT (tenant_id, id, branch_id, area_id, kind, label, archived_at),
  UPDATE (area_id, kind, label, archived_at) ON service_points TO qr_staff;
GRANT INSERT (tenant_id, id, point_id, token_hash), UPDATE (revoked_at) ON qr_links TO qr_staff;
GRANT INSERT (tenant_id, scope_type, scope_id, document), UPDATE (document), DELETE
  ON settings TO qr_staff;
GRANT INSERT (tenant_id, id, name, description, tax_rate_bp, station, archived_at),
  UPDATE (name, description, tax_rate_bp, station, archived_at) ON products TO qr_staff;
GRANT INSERT (tenant_id, id, name, archived_at), UPDATE (name, archived_at) ON menus TO qr_staff;
GRANT INSERT (tenant_id, menu_id, id, position, name, archived_at),
  UPDATE (position, name, archived_at) ON menu_sections TO qr_staff;
GRANT INSERT (tenant_id, menu_id, product_id, section_id, position, price_minor, available,
  archived_at), UPDATE (section_id, position, price_minor, available, archived_at)
  ON menu_items TO qr_staff;
GRANT INSERT (tenant_id, scope_type, scope_id, menu_id), UPDATE (menu_id), DELETE
  ON menu_bindings TO qr_staff;
GRANT INSERT (tenant_id, id, name, min_select, max_select, archived_at),
  UPDATE (name, min_select, max_select, archived_at) ON option_groups TO qr_staff;
GRANT INSERT (tenant_id, group_id, id, name, position, price_delta_minor, product_id, available,
  archived_at), UPDATE (name, position, price_delta_minor, product_id, available, archived_at)
  ON option_choices TO qr_staff;
GRANT INSERT (tenant_id, product_id, group_id, position), UPDATE (position), DELETE
  ON product_option_groups TO qr_staff;
GRANT INSERT (tenant_id, menu_id, group_id, choice_id, price_delta_minor, available),
  UPDATE (price_delta_minor, available), DELETE ON menu_choice_overrides TO qr_staff;

DO $$
DECLARE
  entry record;
  scope constant text := 'tenant_id = (SELECT identity.staff_tenant())';
BEGIN
  FOR entry IN
    SELECT * FROM (VALUES
      ('brands', 'catalog.read', 'structure.write'),
      ('branches', 'catalog.read', 'structure.write'),
      ('areas', 'catalog.read', 'structure.write'),
      ('service_points', 'catalog.read', 'structure.write'),
      ('qr_links', 'catalog.read', 'structure.write'),
      ('settings', 'catalog.read', 'settings.write'),
      ('settings_history', 'catalog.read', NULL),
      ('products', 'catalog.read', 'menu.write'),
      ('menus', 'catalog.read', 'menu.write'),
      ('menu_sections', 'catalog.read', 'menu.write'),
      ('menu_items', 'catalog.read', 'menu.write'),
      ('menu_bindings', 'catalog.read', 'menu.write'),
      ('option_groups', 'catalog.read', 'menu.write'),
      ('option_choices', 'catalog.read', 'menu.write'),
      ('product_option_groups', 'catalog.read', 'menu.write'),
      ('menu_choice_overrides', 'catalog.read', 'menu.write'),
      ('visits', 'orders.read', NULL),
      ('rounds', 'orders.read', NULL),
      ('lines', 'orders.read', NULL),
      ('line_selections', 'orders.read', NULL)
    ) AS t(name, reads, writes)
  LOOP
    EXECUTE format(
      'CREATE POLICY staff_reads ON public.%I AS RESTRICTIVE FOR SELECT TO qr_staff '
      'USING (%s AND (SELECT identity.staff_allows(%L)))', entry.name, scope, entry.reads);
    -- Tables staff only read get write bounds too: a later grant cannot open them by mistake.
    EXECUTE format(
      'CREATE POLICY staff_inserts ON public.%I AS RESTRICTIVE FOR INSERT TO qr_staff '
      'WITH CHECK (%s AND (SELECT identity.staff_allows(%L)))', entry.name, scope,
      coalesce(entry.writes, 'none'));
    EXECUTE format(
      'CREATE POLICY staff_updates ON public.%I AS RESTRICTIVE FOR UPDATE TO qr_staff '
      'USING (%s AND (SELECT identity.staff_allows(%L))) '
      'WITH CHECK (%s AND (SELECT identity.staff_allows(%L)))',
      entry.name, scope, coalesce(entry.writes, 'none'), scope, coalesce(entry.writes, 'none'));
    EXECUTE format(
      'CREATE POLICY staff_deletes ON public.%I AS RESTRICTIVE FOR DELETE TO qr_staff '
      'USING (%s AND (SELECT identity.staff_allows(%L)))', entry.name, scope,
      coalesce(entry.writes, 'none'));
  END LOOP;
END
$$;

-- qr_staff: the CHECK constraints of the tables it writes and the tenant of its policies.
GRANT EXECUTE ON FUNCTION public.current_tenant(), public.is_locale(text),
  public.is_localized_text(jsonb), public.is_localized_text_within(jsonb, integer),
  public.is_locale_list(text[]) TO qr_staff;

-- ---------------------------------------------------------------------------------------------
-- Hand-over: every object of schema identity to qr_identity, then the rights of the other roles,
-- granted by qr_identity. Nothing is executable by PUBLIC.

DO $$
DECLARE
  object record;
BEGIN
  FOR object IN
    SELECT c.oid::regclass AS name FROM pg_catalog.pg_class AS c
    WHERE c.relnamespace = 'identity'::regnamespace AND c.relkind IN ('r', 'p')
  LOOP
    EXECUTE format('ALTER TABLE %s OWNER TO qr_identity', object.name);
  END LOOP;
  FOR object IN
    SELECT p.oid::regprocedure AS name FROM pg_catalog.pg_proc AS p
    WHERE p.pronamespace = 'identity'::regnamespace
  LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO qr_identity', object.name);
  END LOOP;
END
$$;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA identity FROM PUBLIC;
REVOKE ALL ON ALL TABLES IN SCHEMA identity FROM PUBLIC;

GRANT USAGE ON SCHEMA identity TO qr_staff, qr_owner, qr_platform;
-- qr_staff: the API's calls and its policies.
GRANT EXECUTE ON FUNCTION identity.staff_context(), identity.staff_tenant(), identity.staff_role(),
  identity.staff_allows(text), identity.current_staff(), identity.member_tenants(),
  identity.kdf_policy(), identity.enter_staff(text, text), identity.enter_staff_passive(text, text),
  identity.login_challenge(text),
  identity.login_verify(text, bytea, text), identity.rehash_staff_password(bytea, bytea, bytea),
  identity.end_staff_session(),
  identity.list_staff_sessions(), identity.revoke_staff_session(uuid),
  identity.revoke_other_staff_sessions(), identity.switch_staff_tenant(uuid),
  identity.staff_profile(), identity.staff_memberships(), identity.staff_password_challenge(),
  identity.change_staff_password(bytea, bytea, bytea),
  identity.set_member_role(uuid, text, integer), identity.revoke_member(uuid, integer) TO qr_staff;
GRANT SELECT ON identity.audit_log TO qr_staff;
-- qr_owner: current_tenant()/current_actor() inside its definer triggers (settings history)
-- during staff transactions.
GRANT EXECUTE ON FUNCTION identity.staff_tenant(), identity.current_staff() TO qr_owner;
-- qr_platform (inherited by qr_owner): platform tooling.
GRANT EXECUTE ON FUNCTION identity.kdf_policy(),
  identity.create_first_owner(uuid, text, text, bytea, bytea), identity.disable_staff_user(uuid)
  TO qr_platform;
