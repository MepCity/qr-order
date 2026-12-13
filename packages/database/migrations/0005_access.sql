-- Access for the roles created by provisioning (src/provision.ts):
--   qr_runtime    guest API: reads catalogue and settings, opens AUTO visits and records their
--                 activity, inserts sessions, rounds, lines and ROUND_SUBMITTED events
--   qr_worker     cleanup job (apps/worker): closes idle AUTO visits and deletes expired, unused
--                 sessions across tenants, nothing else
--   qr_directory  NOLOGIN; owns resolve_qr_link and may read qr_links across tenants, nothing else
--   qr_staff      NOLOGIN placeholder for the staff API (stage D): no grants yet
--
-- Every INSERT and UPDATE grant is column-level: columns the server decides (created_at,
-- opened_at, expires_at, attempts, processed_at, …) keep their defaults and cannot be chosen.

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
-- areas, points or menu items, and no FOR SHARE/FOR UPDATE on them.
GRANT SELECT ON tenants, brands, branches, areas, service_points, settings, products, menus,
  menu_sections, menu_items, menu_bindings, visits, guests, rounds, lines TO qr_runtime;

GRANT INSERT (tenant_id, id, point_id, mode, idle_minutes) ON visits TO qr_runtime;
GRANT UPDATE (last_activity_at, closed_at) ON visits TO qr_runtime;
-- The guest API opens AUTO visits only; STAFF and STAY visits are opened by staff.
CREATE POLICY runtime_opens_auto ON visits AS RESTRICTIVE FOR INSERT TO qr_runtime
  WITH CHECK (mode = 'AUTO');
-- It records activity on open visits and may close an AUTO visit only once it is idle, at the
-- moment it became idle. Activity is stamped with clock_timestamp(), not now() or
-- statement_timestamp(): concurrent requests on one visit queue on its row lock, and the one that
-- waited re-evaluates the new value after the other committed. With a timestamp fixed before the
-- wait, the stamp written by the other request would already lie in this request's "future" and
-- fail this check; a transaction that began before a first scan opened the visit would move
-- last_activity_at before opened_at.
CREATE POLICY runtime_touches_open ON visits AS RESTRICTIVE FOR UPDATE TO qr_runtime
  USING (closed_at IS NULL)
  WITH CHECK (
    last_activity_at <= clock_timestamp()
    AND (closed_at IS NULL OR (
      mode = 'AUTO'
      AND closed_at = idle_deadline(last_activity_at, idle_minutes)
      AND closed_at <= now()
    ))
  );

GRANT INSERT (tenant_id, id, visit_id, token_hash) ON guests TO qr_runtime;
GRANT INSERT (tenant_id, id, visit_id, guest_id, branch_id, area_id, point_id, point_label,
  menu_id, currency, request_key, fingerprint, payment_method, settings_version, settings, state,
  total_minor, note) ON rounds TO qr_runtime;
GRANT INSERT (tenant_id, round_id, position, product_id, name, unit_minor, tax_rate_bp, quantity,
  note) ON lines TO qr_runtime;
GRANT INSERT (tenant_id, id, event_type, round_id, payload) ON outbox TO qr_runtime;
-- The guest API reports submitted rounds and nothing else.
CREATE POLICY runtime_round_events ON outbox AS RESTRICTIVE FOR INSERT TO qr_runtime
  WITH CHECK (event_type = 'ROUND_SUBMITTED');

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

-- Which sessions still own rounds; no amounts, notes or anything else of the round.
GRANT SELECT (tenant_id, guest_id) ON rounds TO qr_worker;
CREATE POLICY worker_round_owners ON rounds FOR SELECT TO qr_worker USING (true);
