-- Idempotent admin creates (docs/api.md "Idempotency-Key"). A create that carries a key records,
-- in its own transaction, which request (its digest) made which row; the same key with the same
-- digest later answers with that row, with another digest 409 REQUEST_KEY_REUSED. A key is
-- remembered for 24 hours: the cleanup job (apps/worker) deletes older records.
CREATE TABLE admin_requests (
  tenant_id uuid NOT NULL REFERENCES tenants (id),
  key uuid NOT NULL,
  -- The create route, e.g. `brands` or `menu-items`.
  resource text NOT NULL CHECK (resource ~ '^[a-z]+(-[a-z]+)*$' AND char_length(resource) <= 40),
  -- SHA-256 of the canonical request: route parameters and body (apps/api idempotency.ts).
  digest bytea NOT NULL CHECK (octet_length(digest) = 32),
  -- The row the request created, as the route addresses it (an id, or menu/product for an item).
  resource_id text NOT NULL CHECK (char_length(resource_id) BETWEEN 1 AND 200),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, key)
);
CREATE INDEX admin_requests_created ON admin_requests (created_at);
ALTER TABLE admin_requests ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON admin_requests USING (tenant_id = (SELECT current_tenant()));

-- qr_staff: reads and records the keys of its tenant, as a role that may create something there
-- (structures, menus, stations: every create route that takes an Idempotency-Key); never updates
-- or deletes one (a record cannot be redirected to another row).
GRANT SELECT (tenant_id, key, resource, digest, resource_id, created_at),
  INSERT (tenant_id, key, resource, digest, resource_id) ON admin_requests TO qr_staff;
CREATE POLICY staff_reads ON admin_requests AS RESTRICTIVE FOR SELECT TO qr_staff
  USING (tenant_id = (SELECT identity.staff_tenant())
    AND ((SELECT identity.staff_allows('structure.write'))
      OR (SELECT identity.staff_allows('menu.write'))
      OR (SELECT identity.staff_allows('stations.write'))));
CREATE POLICY staff_inserts ON admin_requests AS RESTRICTIVE FOR INSERT TO qr_staff
  WITH CHECK (tenant_id = (SELECT identity.staff_tenant())
    AND ((SELECT identity.staff_allows('structure.write'))
      OR (SELECT identity.staff_allows('menu.write'))
      OR (SELECT identity.staff_allows('stations.write'))));
CREATE POLICY staff_updates ON admin_requests AS RESTRICTIVE FOR UPDATE TO qr_staff
  USING (false) WITH CHECK (false);
CREATE POLICY staff_deletes ON admin_requests AS RESTRICTIVE FOR DELETE TO qr_staff
  USING (false);

-- qr_worker: deletes records older than 24 hours across tenants, nothing else (as with guests in
-- 0005_access.sql; UPDATE only to lock the rows it deletes, every real update refused).
GRANT SELECT (tenant_id, key, created_at), UPDATE (created_at), DELETE ON admin_requests
  TO qr_worker;
CREATE POLICY worker_sees_old ON admin_requests FOR SELECT TO qr_worker
  USING (created_at < now() - interval '24 hours');
CREATE POLICY worker_locks_old ON admin_requests FOR UPDATE TO qr_worker
  USING (created_at < now() - interval '24 hours') WITH CHECK (false);
CREATE POLICY worker_deletes_old ON admin_requests FOR DELETE TO qr_worker
  USING (created_at < now() - interval '24 hours');
CREATE POLICY worker_old_only ON admin_requests AS RESTRICTIVE FOR ALL TO qr_worker
  USING (created_at < now() - interval '24 hours') WITH CHECK (false);
