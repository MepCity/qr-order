-- Access for the roles created by provisioning (src/provision.ts):
--   qr_runtime    guest API: reads catalogue and settings, opens AUTO visits and records their
--                 activity, inserts sessions, rounds, lines and their selections (the database
--                 writes the event)
--   qr_worker     cleanup job (apps/worker): closes idle AUTO visits and deletes expired, unused
--                 sessions across tenants, nothing else
--   qr_directory  NOLOGIN; owns the two cross-tenant lookups (resolve_qr_link, guest_has_rounds)
--                 and may read exactly the columns they need, nothing else
--   qr_staff      staff API (stage D): its grants and policies are in 0006_identity.sql
--   qr_identity   NOLOGIN; owns the identity tables and functions (0006_identity.sql)
--
-- Every INSERT and UPDATE grant is column-level: columns the server decides (created_at,
-- opened_at, expires_at, attempts, processed_at, …) keep their defaults and cannot be chosen.
-- No role is granted `version` (next_row_version sets it on every write anyway).
--
-- No function is executable by PUBLIC (default privileges in 0001_foundation.sql); each one is
-- granted below to the roles that call it, directly or through a policy they are subject to.
-- Trigger functions need no grant: PostgreSQL does not check EXECUTE when a trigger fires.
REVOKE ALL ON FUNCTION current_tenant(), current_actor(), is_locale(text),
  is_localized_text(jsonb), is_locale_list(text[]), touch_updated_at(), next_row_version(),
  keep_branch(), keep_brand(), hold_ancestors(uuid, uuid, uuid, uuid), hierarchy_live_parent(),
  reject_change(), idle_deadline(timestamptz, integer), settings_next_version(),
  settings_record_history(), visits_activity_forward(), visits_hold_hierarchy(),
  branches_currency_guard(), hierarchy_archive_guard(), round_admission(),
  round_total_matches_lines(),
  line_selection_admission(), round_submitted_event(), is_localized_text_within(jsonb, integer),
  menu_read_committed(text), hold_menu(uuid, uuid), hold_menu_section(uuid, uuid, text),
  hold_product(uuid, text), menu_sections_live_parent(), menu_items_live_parent(),
  option_choices_guard(), product_option_groups_guard(), option_groups_selections_guard(),
  menu_choice_overrides_live_parent(), menu_bindings_live_parent(), menus_archive_guard()
  FROM PUBLIC;
-- Every tenant_scope policy calls current_tenant(), so each role subject to one needs it.
GRANT EXECUTE ON FUNCTION current_tenant() TO qr_runtime, qr_worker, qr_directory;
GRANT EXECUTE ON FUNCTION idle_deadline(timestamptz, integer) TO qr_runtime, qr_worker;

-- QR token -> (tenant, point). The guest API calls this before any tenant context exists and
-- uses the result to set it (scopeToTenantOf in apps/api/src/database.ts). Unknown and revoked
-- tokens take the same path and both return no row.
--
-- With FORCE ROW LEVEL SECURITY the owner cannot read qr_links without a tenant context, so
-- the function is owned by qr_directory, whose only rights are this column-level SELECT and the
-- policy below. qr_owner may SET ROLE to qr_directory (needed to hand it the function) but does
-- not inherit its privileges, so the policy does not apply to the owner.
GRANT SELECT (tenant_id, point_id, token_hash, revoked_at) ON qr_links TO qr_directory;
CREATE POLICY directory_lookup ON qr_links FOR SELECT TO qr_directory USING (true);

CREATE FUNCTION resolve_qr_link(hash bytea) RETURNS TABLE (tenant_id uuid, point_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog
AS $$
  SELECT link.tenant_id, link.point_id FROM public.qr_links AS link
  WHERE link.token_hash = hash AND link.revoked_at IS NULL
$$;
REVOKE ALL ON FUNCTION resolve_qr_link(bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION resolve_qr_link(bytea) TO qr_runtime;
-- A new owner needs CREATE on the schema at the moment of the transfer only.
GRANT CREATE ON SCHEMA public TO qr_directory;
ALTER FUNCTION resolve_qr_link(bytea) OWNER TO qr_directory;
REVOKE CREATE ON SCHEMA public FROM qr_directory;

-- ---------------------------------------------------------------------------------------------
-- qr_runtime
--
-- No row locks on the hierarchy. An order reads the point, its chain and every settings document
-- in one statement (loadPoint in apps/api/src/point.repository.ts), so the resolved settings and
-- their version always come from one snapshot, and the client's version is compared against that
-- snapshot. The visit row is the only row an order writes to besides its own inserts; that write
-- serialises the rounds of one visit (spend limit). Hence no UPDATE grant on tenants, branches,
-- areas, points, menu items or options, and no FOR SHARE/FOR UPDATE on them.
GRANT SELECT ON tenants, brands, branches, areas, service_points, settings, products, menus,
  menu_sections, menu_items, menu_bindings, option_groups, option_choices, product_option_groups,
  menu_choice_overrides, visits, guests, rounds, lines, line_selections TO qr_runtime;

GRANT INSERT (tenant_id, id, point_id, mode, idle_minutes) ON visits TO qr_runtime;
GRANT UPDATE (last_activity_at, closed_at) ON visits TO qr_runtime;
-- The guest API opens AUTO visits only; STAFF and STAY visits are opened by staff.
CREATE POLICY runtime_opens_auto ON visits AS RESTRICTIVE FOR INSERT TO qr_runtime
  WITH CHECK (mode = 'AUTO');
-- It records activity on open visits and may close an AUTO visit only once it is idle, at the
-- moment it became idle. The activity_forward trigger (0004_ordering.sql) keeps last_activity_at
-- monotonic and never later than clock_timestamp(), so it needs no check here; a check against
-- the clock would fail every request on a visit after the server clock stepped back. Activity is
-- stamped with clock_timestamp(), not now(): concurrent requests on one visit queue on its row
-- lock, and the one that waited re-evaluates the new value after the other committed.
CREATE POLICY runtime_touches_open ON visits AS RESTRICTIVE FOR UPDATE TO qr_runtime
  USING (closed_at IS NULL)
  WITH CHECK (
    closed_at IS NULL OR (
      mode = 'AUTO'
      AND closed_at = idle_deadline(last_activity_at, idle_minutes)
      AND closed_at <= now()
    )
  );

GRANT INSERT (tenant_id, id, visit_id, token_hash) ON guests TO qr_runtime;
-- Branch, area and point label are filled in from the point by round_admission, and the
-- ROUND_SUBMITTED event is written by round_submitted_event: the guest API can choose none of
-- them and has no right on outbox. It sends the currency the guest confirmed, which
-- round_admission accepts only when it is the branch currency.
GRANT INSERT (tenant_id, id, visit_id, guest_id, point_id, menu_id, currency, request_key,
  fingerprint, payment_method, settings_version, settings, state, total_minor, note)
  ON rounds TO qr_runtime;
GRANT INSERT (tenant_id, round_id, position, product_id, name, base_minor, unit_minor,
  tax_rate_bp, station, quantity, note) ON lines TO qr_runtime;
GRANT INSERT (tenant_id, round_id, line_position, position, group_id, choice_id, group_name,
  choice_name, price_delta_minor, product_id, station) ON line_selections TO qr_runtime;

-- ---------------------------------------------------------------------------------------------
-- qr_worker
--
-- The cleanup job works across tenants without a tenant context and without BYPASSRLS. Each
-- permissive policy below admits exactly the rows the job may touch; the RESTRICTIVE twin keeps
-- that bound even if the worker set a tenant context (tenant_scope would otherwise admit every
-- row of that tenant).
GRANT SELECT (tenant_id, id, mode, idle_minutes, last_activity_at, closed_at) ON visits
  TO qr_worker;
GRANT UPDATE (closed_at) ON visits TO qr_worker;
CREATE POLICY worker_reads_auto ON visits FOR SELECT TO qr_worker USING (mode = 'AUTO');
CREATE POLICY worker_reads_auto_only ON visits AS RESTRICTIVE FOR SELECT TO qr_worker
  USING (mode = 'AUTO');
CREATE POLICY worker_closes_idle ON visits FOR UPDATE TO qr_worker
  USING (mode = 'AUTO' AND closed_at IS NULL AND idle_deadline(last_activity_at, idle_minutes) <= now())
  WITH CHECK (closed_at = idle_deadline(last_activity_at, idle_minutes));
CREATE POLICY worker_closes_idle_only ON visits AS RESTRICTIVE FOR UPDATE TO qr_worker
  USING (mode = 'AUTO' AND closed_at IS NULL AND idle_deadline(last_activity_at, idle_minutes) <= now())
  WITH CHECK (closed_at = idle_deadline(last_activity_at, idle_minutes));

-- UPDATE (expires_at) exists only so the job can lock the rows it is about to delete
-- (FOR UPDATE SKIP LOCKED needs UPDATE privilege); the restrictive policy refuses every real
-- update.
GRANT SELECT (tenant_id, id, expires_at) ON guests TO qr_worker;
GRANT UPDATE (expires_at), DELETE ON guests TO qr_worker;
CREATE POLICY worker_sees_expired ON guests FOR SELECT TO qr_worker USING (expires_at < now());
CREATE POLICY worker_locks_expired ON guests FOR UPDATE TO qr_worker
  USING (expires_at < now()) WITH CHECK (false);
CREATE POLICY worker_deletes_expired ON guests FOR DELETE TO qr_worker USING (expires_at < now());
CREATE POLICY worker_expired_only ON guests AS RESTRICTIVE FOR ALL TO qr_worker
  USING (expires_at < now()) WITH CHECK (false);

-- Whether a session still owns rounds, one session at a time: the worker cannot read rounds, so
-- it can neither list them nor learn which tenants have any. The answer comes from a definer
-- function owned by qr_directory, which may read exactly (tenant_id, guest_id) of rounds.
GRANT SELECT (tenant_id, guest_id) ON rounds TO qr_directory;
CREATE POLICY directory_round_owners ON rounds FOR SELECT TO qr_directory USING (true);

CREATE FUNCTION guest_has_rounds(tenant uuid, guest uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog
AS $$
  SELECT EXISTS (SELECT 1 FROM public.rounds AS r WHERE r.tenant_id = tenant AND r.guest_id = guest)
$$;
REVOKE ALL ON FUNCTION guest_has_rounds(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION guest_has_rounds(uuid, uuid) TO qr_worker;
GRANT CREATE ON SCHEMA public TO qr_directory;
ALTER FUNCTION guest_has_rounds(uuid, uuid) OWNER TO qr_directory;
REVOKE CREATE ON SCHEMA public FROM qr_directory;
