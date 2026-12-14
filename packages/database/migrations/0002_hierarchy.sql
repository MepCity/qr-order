-- Tenant -> brand -> branch -> area -> service point, the QR links that lead to a point and one
-- settings document per node, with its append-only history.
--
-- Every tenant-owned row carries tenant_id and is referenced through (tenant_id, id), so a row of
-- one tenant can never point at a row of another. Row-level security is enabled and forced on
-- every table, the owner included.
--
-- Hierarchy rows are archived (archived_at), never deleted, once anything refers to them: past
-- rounds keep pointing at the branch, area and point they were ordered at. updated_at is
-- maintained by touch_updated_at(), version by next_row_version().

CREATE TABLE tenants (
  id uuid PRIMARY KEY,
  name text NOT NULL CHECK (btrim(name) <> ''),
  -- What the tenant can actually process. Until provider connections exist (stage G) this list
  -- is maintained by hand. Settings can only narrow it.
  payment_capabilities text[] NOT NULL DEFAULT '{}'
    CHECK (payment_capabilities <@ ARRAY['ONLINE', 'PAY_LATER', 'ROOM_CHARGE', 'ON_DELIVERY']),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER touch BEFORE UPDATE ON tenants FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
ALTER TABLE tenants ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON tenants USING (id = (SELECT current_tenant()));

-- Name lengths and the theme and time zone patterns mirror STRUCTURE_LIMITS, THEME_PATTERN and
-- TIME_ZONE_PATTERN in @qr/domain, the source of truth (a schema test compares them). char_length
-- counts code points, the API UTF-16 units, so every name the API accepts fits here.
CREATE TABLE brands (
  tenant_id uuid NOT NULL REFERENCES tenants (id),
  id uuid NOT NULL,
  name text NOT NULL CHECK (btrim(name) <> '' AND char_length(name) <= 200),
  -- Key of the guest theme (@qr/guest-theme). Unknown keys fall back to the neutral theme.
  theme text NOT NULL DEFAULT 'default' CHECK (theme ~ '^[a-z0-9][a-z0-9-]{0,31}$'),
  -- Set by next_row_version() on every write (If-Match in the admin API).
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz CHECK (archived_at >= created_at),
  PRIMARY KEY (tenant_id, id)
);
CREATE TRIGGER touch BEFORE UPDATE ON brands FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
CREATE TRIGGER version BEFORE INSERT OR UPDATE ON brands
  FOR EACH ROW EXECUTE FUNCTION next_row_version();
ALTER TABLE brands ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON brands USING (tenant_id = (SELECT current_tenant()));

CREATE TABLE branches (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  brand_id uuid NOT NULL,
  name text NOT NULL CHECK (btrim(name) <> '' AND char_length(name) <= 200),
  -- Mirrors CURRENCIES in @qr/domain: all use two minor-unit digits.
  currency text NOT NULL CHECK (currency IN ('TRY', 'EUR', 'USD', 'GBP')),
  -- IANA zone name. Its existence is checked by the writer (isTimeZone in @qr/domain); a stored
  -- zone the runtime does not know closes ordering instead of failing requests.
  time_zone text NOT NULL CHECK (char_length(time_zone) <= 64
    AND time_zone ~ '^[A-Za-z][A-Za-z0-9_+-]*(/[A-Za-z0-9_+-]+)*$'),
  locales text[] NOT NULL CHECK (is_locale_list(locales)),
  default_locale text NOT NULL,
  -- Set by next_row_version() on every write (If-Match in the admin API).
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz CHECK (archived_at >= created_at),
  PRIMARY KEY (tenant_id, id),
  CHECK (default_locale = ANY (locales)),
  FOREIGN KEY (tenant_id, brand_id) REFERENCES brands (tenant_id, id)
);
CREATE INDEX branches_brand ON branches (tenant_id, brand_id);
CREATE TRIGGER touch BEFORE UPDATE ON branches FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
CREATE TRIGGER version BEFORE INSERT OR UPDATE ON branches
  FOR EACH ROW EXECUTE FUNCTION next_row_version();
ALTER TABLE branches ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON branches USING (tenant_id = (SELECT current_tenant()));

-- A branch stays in the brand it was created in. Archiving a brand checks the open visits of its
-- branches (hierarchy_archive_guard, 0004_ordering.sql); a branch moving in from another brand
-- would carry its open visits past that check. The same rule as keep_branch below.
CREATE FUNCTION keep_brand() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog
AS $$
BEGIN
  IF NEW.brand_id IS DISTINCT FROM OLD.brand_id THEN
    RAISE EXCEPTION 'branches cannot move to another brand'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'branches_brand_fixed';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER brand_fixed BEFORE UPDATE OF brand_id ON branches
  FOR EACH ROW EXECUTE FUNCTION keep_brand();

-- An area or a service point stays in the branch it was created in. Moving one would carry its
-- open visit into a branch with another currency past branches_currency_guard (0004_ordering.sql)
-- and change the branch its earlier rounds and settings were made under. A point may change its
-- area only within its branch: the (tenant_id, branch_id, area_id) foreign key below.
CREATE FUNCTION keep_branch() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog
AS $$
BEGIN
  IF NEW.branch_id IS DISTINCT FROM OLD.branch_id THEN
    RAISE EXCEPTION '% cannot move to another branch', TG_TABLE_NAME
      USING ERRCODE = 'check_violation', CONSTRAINT = TG_TABLE_NAME || '_branch_fixed';
  END IF;
  RETURN NEW;
END
$$;

CREATE TABLE areas (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  branch_id uuid NOT NULL,
  name text NOT NULL CHECK (btrim(name) <> '' AND char_length(name) <= 200),
  -- Set by next_row_version() on every write (If-Match in the admin API).
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz CHECK (archived_at >= created_at),
  PRIMARY KEY (tenant_id, id),
  -- Lets a service point prove that its area belongs to its own branch.
  UNIQUE (tenant_id, branch_id, id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES branches (tenant_id, id)
);
CREATE TRIGGER touch BEFORE UPDATE ON areas FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
CREATE TRIGGER version BEFORE INSERT OR UPDATE ON areas
  FOR EACH ROW EXECUTE FUNCTION next_row_version();
CREATE TRIGGER branch_fixed BEFORE UPDATE OF branch_id ON areas
  FOR EACH ROW EXECUTE FUNCTION keep_branch();
ALTER TABLE areas ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON areas USING (tenant_id = (SELECT current_tenant()));

CREATE TABLE service_points (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  branch_id uuid NOT NULL,
  -- Optional: a branch without areas binds points directly.
  area_id uuid,
  -- Only the format is checked here; known kinds live in SERVICE_POINT_KINDS (@qr/domain) so a
  -- new kind needs no schema change.
  kind text NOT NULL CHECK (kind ~ '^[A-Z][A-Z_]{1,31}$'),
  -- Display only, per language like menu names (`{"tr": "Masa 12", "en": "Table 12"}`). The QR
  -- token, not the label, identifies the point. Rounds copy it in the branch default locale.
  -- STRUCTURE_LIMITS.maxNameLength per language.
  label jsonb NOT NULL CHECK (is_localized_text_within(label, 200)),
  -- Set by next_row_version() on every write (If-Match in the admin API).
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz CHECK (archived_at >= created_at),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES branches (tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id, area_id) REFERENCES areas (tenant_id, branch_id, id)
);
CREATE INDEX service_points_branch ON service_points (tenant_id, branch_id);
CREATE INDEX service_points_area ON service_points (tenant_id, branch_id, area_id)
  WHERE area_id IS NOT NULL;
CREATE TRIGGER touch BEFORE UPDATE ON service_points
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
CREATE TRIGGER version BEFORE INSERT OR UPDATE ON service_points
  FOR EACH ROW EXECUTE FUNCTION next_row_version();
CREATE TRIGGER branch_fixed BEFORE UPDATE OF branch_id ON service_points
  FOR EACH ROW EXECUTE FUNCTION keep_branch();
ALTER TABLE service_points ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON service_points USING (tenant_id = (SELECT current_tenant()));

-- A branch, area or point becomes live (inserted unarchived, restored, or a point given another
-- area) only under live parents: nothing is restored or added beneath an archived node. Archiving
-- a parent leaves its live children as they are; guests cannot reach them (loadPoint) and no
-- visit opens there (visits_hold_hierarchy, 0004_ordering.sql).
--
-- hold_ancestors takes the area (if any), the branch and its brand FOR SHARE, in that order, and
-- says whether each one that exists is live. A concurrent archive of one of them holds its row
-- exclusively: the share lock waits for it, and under READ COMMITTED then reads the committed
-- row, so the archive and the child becoming live cannot both succeed. A row that does not exist
-- (or belongs to another tenant) is left to the foreign keys. Hierarchy lock order:
-- docs/veri-modeli.md ("Kilit sırası").
CREATE FUNCTION hold_ancestors(tenant uuid, area uuid, branch uuid, brand uuid) RETURNS boolean
LANGUAGE plpgsql SET search_path = pg_catalog
AS $$
DECLARE
  parent uuid := brand;
  archived timestamptz;
BEGIN
  IF area IS NOT NULL THEN
    SELECT a.archived_at INTO archived FROM public.areas AS a
    WHERE (a.tenant_id, a.id) = (tenant, area) FOR SHARE;
    IF archived IS NOT NULL THEN
      RETURN false;
    END IF;
  END IF;
  IF branch IS NOT NULL THEN
    SELECT b.brand_id, b.archived_at INTO parent, archived FROM public.branches AS b
    WHERE (b.tenant_id, b.id) = (tenant, branch) FOR SHARE;
    IF archived IS NOT NULL THEN
      RETURN false;
    END IF;
  END IF;
  IF parent IS NOT NULL THEN
    SELECT br.archived_at INTO archived FROM public.brands AS br
    WHERE (br.tenant_id, br.id) = (tenant, parent) FOR SHARE;
    IF archived IS NOT NULL THEN
      RETURN false;
    END IF;
  END IF;
  RETURN true;
END
$$;

-- SECURITY DEFINER: the locks and the answer must not depend on what the writer may read or lock.
CREATE FUNCTION hierarchy_live_parent() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $$
DECLARE
  fields constant jsonb := to_jsonb(NEW);
BEGIN
  IF NOT public.hold_ancestors(NEW.tenant_id, (fields ->> 'area_id')::uuid,
                               (fields ->> 'branch_id')::uuid, (fields ->> 'brand_id')::uuid) THEN
    RAISE EXCEPTION '% cannot be live under an archived parent', TG_TABLE_NAME
      USING ERRCODE = 'check_violation', CONSTRAINT = TG_TABLE_NAME || '_live_parent';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER live_parent BEFORE INSERT ON branches
  FOR EACH ROW WHEN (NEW.archived_at IS NULL) EXECUTE FUNCTION hierarchy_live_parent();
CREATE TRIGGER live_parent_update BEFORE UPDATE OF archived_at ON branches
  FOR EACH ROW WHEN (OLD.archived_at IS NOT NULL AND NEW.archived_at IS NULL)
  EXECUTE FUNCTION hierarchy_live_parent();
CREATE TRIGGER live_parent BEFORE INSERT ON areas
  FOR EACH ROW WHEN (NEW.archived_at IS NULL) EXECUTE FUNCTION hierarchy_live_parent();
CREATE TRIGGER live_parent_update BEFORE UPDATE OF archived_at ON areas
  FOR EACH ROW WHEN (OLD.archived_at IS NOT NULL AND NEW.archived_at IS NULL)
  EXECUTE FUNCTION hierarchy_live_parent();
CREATE TRIGGER live_parent BEFORE INSERT ON service_points
  FOR EACH ROW WHEN (NEW.archived_at IS NULL) EXECUTE FUNCTION hierarchy_live_parent();
CREATE TRIGGER live_parent_update BEFORE UPDATE OF archived_at, area_id ON service_points
  FOR EACH ROW WHEN (NEW.archived_at IS NULL
    AND (OLD.archived_at IS NOT NULL OR NEW.area_id IS DISTINCT FROM OLD.area_id))
  EXECUTE FUNCTION hierarchy_live_parent();

CREATE TABLE qr_links (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  point_id uuid NOT NULL,
  -- SHA-256 of the 128-bit token printed in the QR code. The token itself is never stored.
  token_hash bytea NOT NULL CHECK (octet_length(token_hash) = 32),
  -- Set by next_row_version() on every write (If-Match in the admin API).
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  -- A point may have several active links while a reprint is rolled out.
  revoked_at timestamptz CHECK (revoked_at >= created_at),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, point_id) REFERENCES service_points (tenant_id, id)
);
CREATE UNIQUE INDEX qr_links_token ON qr_links (token_hash);
CREATE INDEX qr_links_point ON qr_links (tenant_id, point_id);
CREATE TRIGGER version BEFORE INSERT OR UPDATE ON qr_links
  FOR EACH ROW EXECUTE FUNCTION next_row_version();
ALTER TABLE qr_links ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON qr_links USING (tenant_id = (SELECT current_tenant()));

-- At most one settings document per node. The document schema is SettingsDocument in
-- @qr/domain, validated on every write and read. The generated columns turn the polymorphic
-- scope into real foreign keys, so a document cannot belong to another tenant's node.
CREATE TABLE settings (
  tenant_id uuid NOT NULL REFERENCES tenants (id),
  scope_type text NOT NULL CHECK (scope_type IN ('TENANT', 'BRANCH', 'AREA', 'POINT')),
  scope_id uuid NOT NULL,
  document jsonb NOT NULL CHECK (jsonb_typeof(document) = 'object'),
  -- Incremented by every write (optimistic concurrency for editors), by the trigger below, never
  -- by the writer. The settings version a guest sees is a hash of the documents themselves, see
  -- settingsVersionInput in @qr/domain.
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  branch_id uuid GENERATED ALWAYS AS (CASE WHEN scope_type = 'BRANCH' THEN scope_id END) STORED,
  area_id uuid GENERATED ALWAYS AS (CASE WHEN scope_type = 'AREA' THEN scope_id END) STORED,
  point_id uuid GENERATED ALWAYS AS (CASE WHEN scope_type = 'POINT' THEN scope_id END) STORED,
  PRIMARY KEY (tenant_id, scope_type, scope_id),
  CHECK (scope_type <> 'TENANT' OR scope_id = tenant_id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES branches (tenant_id, id),
  FOREIGN KEY (tenant_id, area_id) REFERENCES areas (tenant_id, id),
  FOREIGN KEY (tenant_id, point_id) REFERENCES service_points (tenant_id, id)
);
-- The generated scope columns are foreign keys; without these an archive or delete of a node
-- would scan every settings row of the tenant.
CREATE INDEX settings_branch ON settings (tenant_id, branch_id) WHERE branch_id IS NOT NULL;
CREATE INDEX settings_area ON settings (tenant_id, area_id) WHERE area_id IS NOT NULL;
CREATE INDEX settings_point ON settings (tenant_id, point_id) WHERE point_id IS NOT NULL;
CREATE TRIGGER touch BEFORE UPDATE ON settings FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
ALTER TABLE settings ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON settings USING (tenant_id = (SELECT current_tenant()));

-- Every change of a settings row, written by the triggers below in the same transaction, whoever
-- writes settings and however (putSettings, a direct INSERT, UPDATE or DELETE). Append-only: the
-- append_only triggers refuse UPDATE, DELETE and TRUNCATE for every role. Only a table owner can
-- disable triggers; staff write as qr_staff, which owns nothing (docs/veri-modeli.md).
CREATE TABLE settings_history (
  tenant_id uuid NOT NULL REFERENCES tenants (id),
  id bigint GENERATED ALWAYS AS IDENTITY,
  scope_type text NOT NULL CHECK (scope_type IN ('TENANT', 'BRANCH', 'AREA', 'POINT')),
  scope_id uuid NOT NULL,
  -- settings.version after the write; for a deletion, the version the deletion would have had.
  version integer NOT NULL CHECK (version > 0),
  -- NULL when the node had no document before.
  old_document jsonb CHECK (old_document IS NULL OR jsonb_typeof(old_document) = 'object'),
  -- NULL when the document was deleted.
  new_document jsonb CHECK (new_document IS NULL OR jsonb_typeof(new_document) = 'object'),
  -- Who changed it (current_actor()): the staff user of the live session in a staff transaction
  -- (0006_identity.sql), else what owner tooling stated, else NULL. No foreign key: owner tooling
  -- and platform operators (stage I) are not staff users.
  actor_id uuid,
  changed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, scope_type, scope_id, version),
  CHECK (old_document IS NOT NULL OR new_document IS NOT NULL)
);
CREATE TRIGGER append_only BEFORE UPDATE OR DELETE ON settings_history
  FOR EACH ROW EXECUTE FUNCTION reject_change();
CREATE TRIGGER append_only_truncate BEFORE TRUNCATE ON settings_history
  FOR EACH STATEMENT EXECUTE FUNCTION reject_change();
ALTER TABLE settings_history ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON settings_history USING (tenant_id = (SELECT current_tenant()));

-- Every write moves settings.version forward. A node whose document was deleted and written again
-- continues after its history, so (node, version) stays unique in settings_history.
CREATE FUNCTION settings_next_version() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    NEW.version := OLD.version + 1;
  ELSE
    NEW.version := coalesce((
      SELECT max(h.version) FROM public.settings_history AS h
      WHERE (h.tenant_id, h.scope_type, h.scope_id) = (NEW.tenant_id, NEW.scope_type, NEW.scope_id)
    ), 0) + 1;
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER next_version BEFORE INSERT OR UPDATE ON settings
  FOR EACH ROW EXECUTE FUNCTION settings_next_version();

-- SECURITY DEFINER: writers need no INSERT right on settings_history, so nobody can add a forged
-- row; the history is only ever written here.
CREATE FUNCTION settings_record_history() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    INSERT INTO public.settings_history
      (tenant_id, scope_type, scope_id, version, old_document, new_document, actor_id)
    VALUES (OLD.tenant_id, OLD.scope_type, OLD.scope_id, OLD.version + 1, OLD.document, NULL,
            public.current_actor());
  ELSE
    INSERT INTO public.settings_history
      (tenant_id, scope_type, scope_id, version, old_document, new_document, actor_id)
    VALUES (NEW.tenant_id, NEW.scope_type, NEW.scope_id, NEW.version,
            CASE WHEN TG_OP = 'UPDATE' THEN OLD.document END, NEW.document,
            public.current_actor());
  END IF;
  RETURN NULL;
END
$$;
CREATE TRIGGER record_history AFTER INSERT OR UPDATE OR DELETE ON settings
  FOR EACH ROW EXECUTE FUNCTION settings_record_history();
