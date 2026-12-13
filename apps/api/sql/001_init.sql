-- Applied to a new, disposable demo database by its owner. The API only
-- connects with qr_runtime, a separate non-owner role without BYPASSRLS.
BEGIN;
CREATE TABLE venues (
 id uuid PRIMARY KEY, name text NOT NULL, brand text NOT NULL DEFAULT 'default', currency text NOT NULL CHECK (currency = 'TRY')
);
-- Routing directory: no guest data or business rules. Only exact lookups via function.
CREATE TABLE points (
 tenant_id uuid NOT NULL REFERENCES venues, id uuid NOT NULL, code text UNIQUE NOT NULL,
 label text NOT NULL, channel text NOT NULL CHECK(channel IN ('CAFE','ROOM')),
 capabilities text[] NOT NULL, allowed text[] NOT NULL, version integer NOT NULL CHECK(version > 0),
 PRIMARY KEY (tenant_id,id)
);
CREATE TABLE visits (
 tenant_id uuid NOT NULL, id uuid NOT NULL, point_id uuid NOT NULL,
 opened_at timestamptz NOT NULL DEFAULT now(), closed_at timestamptz,
 PRIMARY KEY (tenant_id,id), FOREIGN KEY (tenant_id,point_id) REFERENCES points
);
CREATE UNIQUE INDEX one_open_visit ON visits (tenant_id,point_id) WHERE closed_at IS NULL;
CREATE TABLE guests (
 tenant_id uuid NOT NULL, id uuid NOT NULL, visit_id uuid NOT NULL,
 token_hash text UNIQUE NOT NULL, expires_at timestamptz NOT NULL,
 PRIMARY KEY (tenant_id,id), UNIQUE(tenant_id,visit_id,id),
 FOREIGN KEY (tenant_id,visit_id) REFERENCES visits
);
CREATE TABLE categories (
 tenant_id uuid NOT NULL REFERENCES venues, id text NOT NULL, position integer NOT NULL,
 name text NOT NULL, name_en text NOT NULL, PRIMARY KEY(tenant_id,id)
);
-- Positive prices, 1-20 quantities and 300-character notes mirror ORDER_LIMITS and
-- MIN_UNIT_PRICE_MINOR in @qr/domain; the database is the last line of defence.
CREATE TABLE products (
 tenant_id uuid NOT NULL REFERENCES venues, id text NOT NULL, category_id text NOT NULL,
 name text NOT NULL, name_en text NOT NULL,
 price_minor integer NOT NULL CHECK(price_minor > 0), available boolean NOT NULL DEFAULT true,
 PRIMARY KEY (tenant_id,id), FOREIGN KEY(tenant_id,category_id) REFERENCES categories
);
CREATE TABLE rounds (
 tenant_id uuid NOT NULL, id uuid NOT NULL, visit_id uuid NOT NULL, guest_id uuid NOT NULL,
 request_key uuid NOT NULL, fingerprint text NOT NULL, policy jsonb NOT NULL,
 state text NOT NULL CHECK(state IN ('AWAITING_PAYMENT','AWAITING_ROOM_APPROVAL','AWAITING_STAFF')),
 total_minor bigint NOT NULL CHECK(total_minor>0), note text NOT NULL CHECK(char_length(note)<=300),
 created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (tenant_id,id),
 UNIQUE(tenant_id,guest_id,request_key),
 FOREIGN KEY (tenant_id,visit_id,guest_id) REFERENCES guests(tenant_id,visit_id,id)
);
CREATE INDEX visit_rounds ON rounds (tenant_id,visit_id,created_at);
CREATE TABLE lines (
 tenant_id uuid NOT NULL, round_id uuid NOT NULL, position integer NOT NULL, product_id text NOT NULL,
 name text NOT NULL, unit_minor integer NOT NULL CHECK(unit_minor>0),
 quantity integer NOT NULL CHECK(quantity BETWEEN 1 AND 20),
 note text NOT NULL CHECK(char_length(note)<=300),
 PRIMARY KEY (tenant_id,round_id,position), FOREIGN KEY(tenant_id,round_id) REFERENCES rounds,
 FOREIGN KEY(tenant_id,product_id) REFERENCES products
);
-- Store a durable handoff in the same transaction. No kitchen release on submission.
CREATE TABLE outbox (
 tenant_id uuid NOT NULL, round_id uuid NOT NULL, event_type text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(tenant_id,round_id,event_type),
 FOREIGN KEY(tenant_id,round_id) REFERENCES rounds
);
CREATE FUNCTION tenant_for_code(text) RETURNS uuid
LANGUAGE sql SECURITY DEFINER STABLE SET search_path=pg_catalog
AS 'SELECT tenant_id FROM public.points WHERE code=$1';
REVOKE ALL ON FUNCTION tenant_for_code(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION tenant_for_code(text) TO qr_runtime;
ALTER TABLE venues ENABLE ROW LEVEL SECURITY;
CREATE POLICY venue_scope ON venues USING(id = nullif(current_setting('qr.tenant',true),'')::uuid);
DO $$
DECLARE tab text;
BEGIN
 FOREACH tab IN ARRAY ARRAY['points','visits','guests','categories','products','rounds','lines','outbox'] LOOP
  EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',tab);
  EXECUTE format('CREATE POLICY tenant_scope ON %I USING (tenant_id = nullif(current_setting(''qr.tenant'',true),'''')::uuid)',tab);
 END LOOP;
END $$;
GRANT SELECT ON venues,points,visits,guests,categories,products,rounds,lines TO qr_runtime;
GRANT INSERT ON guests,rounds,lines,outbox TO qr_runtime;
-- Row locks exist only in the order transaction (place() in src/orders.ts): FOR SHARE on the
-- point, the open visit and the ordered products keeps the policy, visit and prices the round is
-- priced against stable until commit. Menu, session and receipt reads take no row locks.
-- FOR SHARE requires UPDATE privilege on at least one column, and those three tables are still
-- locked, so the grant stays, limited to the key column. tenant_scope is FOR ALL and would
-- also allow that UPDATE; the RESTRICTIVE policies below make every UPDATE fail its check while
-- still letting FOR SHARE see the rows. Other columns, other tables and DELETE are not granted.
GRANT UPDATE(id) ON visits,points,products TO qr_runtime;
CREATE POLICY visit_immutable ON visits AS RESTRICTIVE FOR UPDATE USING(true) WITH CHECK(false);
CREATE POLICY point_immutable ON points AS RESTRICTIVE FOR UPDATE USING(true) WITH CHECK(false);
CREATE POLICY product_immutable ON products AS RESTRICTIVE FOR UPDATE USING(true) WITH CHECK(false);
COMMIT;
