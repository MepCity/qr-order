-- Access for the roles created by provisioning (src/provision.ts):
--   qr_runtime    guest API: reads catalogue and settings, inserts sessions, rounds, lines, events
--   qr_directory  NOLOGIN; owns resolve_qr_link and may read qr_links across tenants, nothing else
--   qr_staff      NOLOGIN placeholder for the staff API (stage D): no grants yet
--   qr_worker     NOLOGIN placeholder for scheduled jobs and the outbox consumer: no grants yet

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

GRANT SELECT ON tenants, brands, branches, areas, service_points, settings, products, menus,
  menu_sections, menu_items, menu_bindings, visits, guests, rounds, lines TO qr_runtime;
GRANT INSERT ON guests, rounds, lines, outbox TO qr_runtime;

-- Row locks exist only in the order transaction (lockOrderContext and lockItems in
-- apps/api/src). FOR SHARE on the tenant, branch, area and point keeps the settings chain and
-- capabilities the round is priced against stable until commit; on the visit and the ordered
-- menu items it does the same for the visit and prices. Settings and menu binding writers lock
-- the node they change (putSettings in src/settings-writer.ts), so a new document cannot slip
-- in beside a running order either.
--
-- FOR SHARE requires UPDATE privilege on at least one column. tenant_scope is FOR ALL and would
-- also allow that UPDATE; the RESTRICTIVE policies make every runtime UPDATE fail its check while
-- still letting FOR SHARE see the rows. Other columns, other tables and DELETE are not granted.
GRANT UPDATE (id) ON tenants, branches, areas, service_points, visits TO qr_runtime;
GRANT UPDATE (product_id) ON menu_items TO qr_runtime;
CREATE POLICY runtime_immutable ON tenants AS RESTRICTIVE FOR UPDATE TO qr_runtime
  USING (true) WITH CHECK (false);
CREATE POLICY runtime_immutable ON branches AS RESTRICTIVE FOR UPDATE TO qr_runtime
  USING (true) WITH CHECK (false);
CREATE POLICY runtime_immutable ON areas AS RESTRICTIVE FOR UPDATE TO qr_runtime
  USING (true) WITH CHECK (false);
CREATE POLICY runtime_immutable ON service_points AS RESTRICTIVE FOR UPDATE TO qr_runtime
  USING (true) WITH CHECK (false);
CREATE POLICY runtime_immutable ON visits AS RESTRICTIVE FOR UPDATE TO qr_runtime
  USING (true) WITH CHECK (false);
CREATE POLICY runtime_immutable ON menu_items AS RESTRICTIVE FOR UPDATE TO qr_runtime
  USING (true) WITH CHECK (false);
