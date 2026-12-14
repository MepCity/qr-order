-- Helpers used by row-level security policies, CHECK constraints and triggers.
--
-- Every migration runs as qr_owner inside one transaction (see src/migrations/runner.ts).
-- Roles are created by provisioning, never by a migration.

-- PostgreSQL lets PUBLIC execute every new function. Here no function is executable by anyone but
-- its owner unless 0005_access.sql grants it to a role by name.
ALTER DEFAULT PRIVILEGES FOR ROLE qr_owner REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;

-- The tenant a transaction is scoped to. Only two helpers ever set it: scopeToTenantOf in
-- apps/api/src/database.ts (guest API) and withTenant in packages/database/src/tenant-context.ts
-- (owner tooling: seed, fixtures). Unset means no tenant: every policy then matches no row.
-- 0006_identity.sql replaces it: in a staff transaction the tenant comes from the live staff
-- session, and a qr_staff connection never gets it from the setting.
CREATE FUNCTION current_tenant() RETURNS uuid
LANGUAGE sql STABLE PARALLEL SAFE
AS $$ SELECT NULLIF(pg_catalog.current_setting('qr.tenant', true), '')::uuid $$;

-- Mirrors LOCALE_PATTERN in @qr/domain.
CREATE FUNCTION is_locale(tag text) RETURNS boolean
LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path = pg_catalog
AS $$ SELECT tag ~ '^[a-z]{2,3}(-[A-Z]{2})?$' $$;

-- A non-empty JSON object of locale -> non-blank string. Mirrors isLocalizedText in @qr/domain.
-- Whether the branch default locale is present depends on which branches use the text, which a
-- CHECK cannot see; the writers enforce that rule (packages/database/src/tenant-writer.ts).
CREATE FUNCTION is_localized_text(doc jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path = pg_catalog
AS $$
  SELECT CASE WHEN jsonb_typeof(doc) = 'object' AND doc <> '{}'::jsonb THEN NOT EXISTS (
    SELECT 1 FROM jsonb_each(doc) AS entry
    WHERE NOT public.is_locale(entry.key)
       OR jsonb_typeof(entry.value) <> 'string'
       OR btrim(entry.value #>> '{}') = ''
  ) ELSE false END
$$;

-- A localized text with bounds: at most 20 languages (MENU_LIMITS.maxLocales and
-- STRUCTURE_LIMITS.maxLocales in @qr/domain), each value at most max_length code points.
CREATE FUNCTION is_localized_text_within(doc jsonb, max_length integer) RETURNS boolean
LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path = pg_catalog
AS $$
  SELECT CASE WHEN public.is_localized_text(doc) THEN
    (SELECT count(*) <= 20 AND coalesce(max(char_length(entry.value)), 0) <= max_length
     FROM jsonb_each_text(doc) AS entry)
  ELSE false END
$$;

-- 1 to 20 distinct, well-formed locales.
CREATE FUNCTION is_locale_list(tags text[]) RETURNS boolean
LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path = pg_catalog
AS $$
  SELECT cardinality(tags) BETWEEN 1 AND 20
     AND NOT EXISTS (SELECT 1 FROM unnest(tags) AS tag WHERE tag IS NULL OR NOT public.is_locale(tag))
     AND (SELECT count(DISTINCT tag) FROM unnest(tags) AS tag) = cardinality(tags)
$$;

-- updated_at is maintained by this trigger on every catalogue and hierarchy table, so no writer
-- (owner tooling today, the staff API later) can forget or forge it.
CREATE FUNCTION touch_updated_at() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END
$$;

-- Optimistic concurrency for management edits: every management-editable table carries
-- `version`, which the stage D admin API compares with If-Match (412 VERSION_MISMATCH). The
-- database sets it on every write, never the writer: 1 on insert, one more on every update,
-- whatever the statement itself wrote into the column. settings has its own (settings_next_version).
CREATE FUNCTION next_row_version() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.version := 1;
  ELSE
    NEW.version := OLD.version + 1;
  END IF;
  RETURN NEW;
END
$$;

-- The actor of a change, for audit trails (settings_history). Set transaction-locally by withTenant
-- (packages/database/src/tenant-context.ts) for owner tooling. 0006_identity.sql replaces it: in a
-- staff transaction the actor is the staff user of the live session, never the setting.
CREATE FUNCTION current_actor() RETURNS uuid
LANGUAGE sql STABLE PARALLEL SAFE
AS $$ SELECT NULLIF(pg_catalog.current_setting('qr.actor', true), '')::uuid $$;

-- Append-only tables (settings_history) reject every change after insert, the owner's included.
CREATE FUNCTION reject_change() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog
AS $$
BEGIN
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE = 'insufficient_privilege';
END
$$;

-- When an AUTO visit stops being usable: idle_minutes after its last activity. STAFF and STAY
-- visits have no idle time (NULL) and never expire by themselves.
CREATE FUNCTION idle_deadline(last_activity_at timestamptz, idle_minutes integer)
RETURNS timestamptz
LANGUAGE sql STABLE PARALLEL SAFE SET search_path = pg_catalog
AS $$ SELECT last_activity_at + make_interval(mins => idle_minutes) $$;
