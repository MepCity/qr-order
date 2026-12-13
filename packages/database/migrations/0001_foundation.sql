-- Helpers used by row-level security policies and CHECK constraints.
--
-- Every migration runs as qr_owner inside one transaction (see src/migrations/runner.ts).
-- Roles are created by provisioning, never by a migration.

-- The tenant a transaction is scoped to. Only two helpers ever set it: scopeToTenantOf in
-- apps/api/src/database.ts (guest API) and withTenant in packages/database/src/tenant-context.ts
-- (owner tooling: seed, fixtures). Unset means no tenant: every policy then matches no row.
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

-- 1 to 20 distinct, well-formed locales.
CREATE FUNCTION is_locale_list(tags text[]) RETURNS boolean
LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path = pg_catalog
AS $$
  SELECT cardinality(tags) BETWEEN 1 AND 20
     AND NOT EXISTS (SELECT 1 FROM unnest(tags) AS tag WHERE tag IS NULL OR NOT public.is_locale(tag))
     AND (SELECT count(DISTINCT tag) FROM unnest(tags) AS tag) = cardinality(tags)
$$;
