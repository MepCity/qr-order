-- Product cards, menus and which branch, area or point uses which menu.
--
-- A product card is tenant-wide (name, tax rate, station). Price, section, position and
-- availability belong to its placement in a menu, so the same product can cost differently in
-- two branches. Patterns and bounds mirror catalog.ts in @qr/domain.
--
-- Sold products, menus, sections, items, option groups and choices are archived (archived_at),
-- never deleted: order lines keep referring to them. Guest menu queries ignore archived rows.

CREATE TABLE products (
  tenant_id uuid NOT NULL REFERENCES tenants (id),
  id text NOT NULL CHECK (id ~ '^[a-z0-9][a-z0-9-]{0,99}$'),
  name jsonb NOT NULL CHECK (is_localized_text(name)),
  description jsonb CHECK (description IS NULL OR is_localized_text(description)),
  tax_rate_bp integer NOT NULL CHECK (tax_rate_bp BETWEEN 0 AND 10000),
  station text NOT NULL CHECK (station ~ '^[A-Z][A-Z0-9_]{0,31}$'),
  -- Set by next_row_version() on every write (If-Match in the admin API).
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz CHECK (archived_at >= created_at),
  PRIMARY KEY (tenant_id, id)
);
CREATE TRIGGER touch BEFORE UPDATE ON products FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
CREATE TRIGGER version BEFORE INSERT OR UPDATE ON products
  FOR EACH ROW EXECUTE FUNCTION next_row_version();
ALTER TABLE products ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON products USING (tenant_id = (SELECT current_tenant()));

CREATE TABLE menus (
  tenant_id uuid NOT NULL REFERENCES tenants (id),
  id uuid NOT NULL,
  -- Internal name for staff ("Ataşehir", "Oda servisi"); guests see section and product names.
  name text NOT NULL CHECK (btrim(name) <> ''),
  -- Set by next_row_version() on every write (If-Match in the admin API).
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz CHECK (archived_at >= created_at),
  PRIMARY KEY (tenant_id, id)
);
CREATE TRIGGER touch BEFORE UPDATE ON menus FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
CREATE TRIGGER version BEFORE INSERT OR UPDATE ON menus
  FOR EACH ROW EXECUTE FUNCTION next_row_version();
ALTER TABLE menus ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON menus USING (tenant_id = (SELECT current_tenant()));

CREATE TABLE menu_sections (
  tenant_id uuid NOT NULL,
  menu_id uuid NOT NULL,
  id text NOT NULL CHECK (id ~ '^[a-z0-9][a-z0-9-]{0,63}$'),
  -- Ties are broken by id, so the order is always deterministic.
  position integer NOT NULL CHECK (position >= 0),
  name jsonb NOT NULL CHECK (is_localized_text(name)),
  -- Set by next_row_version() on every write (If-Match in the admin API).
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz CHECK (archived_at >= created_at),
  PRIMARY KEY (tenant_id, menu_id, id),
  FOREIGN KEY (tenant_id, menu_id) REFERENCES menus (tenant_id, id)
);
CREATE TRIGGER touch BEFORE UPDATE ON menu_sections
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
CREATE TRIGGER version BEFORE INSERT OR UPDATE ON menu_sections
  FOR EACH ROW EXECUTE FUNCTION next_row_version();
ALTER TABLE menu_sections ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON menu_sections USING (tenant_id = (SELECT current_tenant()));

-- A product appears at most once per menu, so a product id identifies one price in one menu.
CREATE TABLE menu_items (
  tenant_id uuid NOT NULL,
  menu_id uuid NOT NULL,
  product_id text NOT NULL,
  -- Part of the section key: an item can only sit in a section of its own menu.
  section_id text NOT NULL,
  position integer NOT NULL CHECK (position >= 0),
  -- Integer minor units (kuruş). Mirrors MIN_UNIT_PRICE_MINOR in @qr/domain.
  price_minor integer NOT NULL CHECK (price_minor > 0),
  available boolean NOT NULL DEFAULT true,
  -- Set by next_row_version() on every write (If-Match in the admin API).
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz CHECK (archived_at >= created_at),
  PRIMARY KEY (tenant_id, menu_id, product_id),
  FOREIGN KEY (tenant_id, menu_id, section_id) REFERENCES menu_sections (tenant_id, menu_id, id),
  FOREIGN KEY (tenant_id, product_id) REFERENCES products (tenant_id, id)
);
CREATE INDEX menu_items_section ON menu_items (tenant_id, menu_id, section_id, position);
CREATE INDEX menu_items_product ON menu_items (tenant_id, product_id);
CREATE TRIGGER touch BEFORE UPDATE ON menu_items FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
CREATE TRIGGER version BEFORE INSERT OR UPDATE ON menu_items
  FOR EACH ROW EXECUTE FUNCTION next_row_version();
ALTER TABLE menu_items ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON menu_items USING (tenant_id = (SELECT current_tenant()));

-- Product options and set menus (docs/menu-secenekleri.md). An option group ("Süt seçimi",
-- "Pişirme derecesi", "İçecek seçimi") is tenant-wide and linked to any number of products; its
-- choices carry a nonnegative price delta, so a product's menu price is its cheapest combination.
-- A choice may point to a component product (the drink of a set menu): an order line copies
-- that product's station. Bounds mirror OPTION_LIMITS and OPTION_ID_PATTERN in @qr/domain; how
-- many groups a product and how many choices a group has is checked by the writer
-- (checkTenantDefinition), like the default-locale rule. Groups and choices are archived, never
-- deleted: sold lines refer to them.
CREATE TABLE option_groups (
  tenant_id uuid NOT NULL REFERENCES tenants (id),
  id text NOT NULL CHECK (id ~ '^[a-z0-9][a-z0-9-]{0,63}$'),
  name jsonb NOT NULL CHECK (is_localized_text(name)),
  -- A group with min_select >= 1 is required. A line holds at most 20 selections in all.
  min_select integer NOT NULL CHECK (min_select BETWEEN 0 AND 20),
  max_select integer NOT NULL CHECK (max_select <= 20),
  -- Set by next_row_version() on every write (If-Match in the admin API).
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz CHECK (archived_at >= created_at),
  PRIMARY KEY (tenant_id, id),
  CONSTRAINT option_groups_select_range CHECK (max_select >= greatest(min_select, 1))
);
CREATE TRIGGER touch BEFORE UPDATE ON option_groups
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
CREATE TRIGGER version BEFORE INSERT OR UPDATE ON option_groups
  FOR EACH ROW EXECUTE FUNCTION next_row_version();
ALTER TABLE option_groups ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON option_groups USING (tenant_id = (SELECT current_tenant()));

CREATE TABLE option_choices (
  tenant_id uuid NOT NULL,
  group_id text NOT NULL,
  id text NOT NULL CHECK (id ~ '^[a-z0-9][a-z0-9-]{0,63}$'),
  name jsonb NOT NULL CHECK (is_localized_text(name)),
  -- Ties are broken by id, so the order is always deterministic.
  position integer NOT NULL CHECK (position >= 0),
  price_delta_minor integer NOT NULL DEFAULT 0 CHECK (price_delta_minor >= 0),
  -- The component product of a set menu choice; NULL for a plain option.
  product_id text,
  available boolean NOT NULL DEFAULT true,
  -- Set by next_row_version() on every write (If-Match in the admin API).
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz CHECK (archived_at >= created_at),
  PRIMARY KEY (tenant_id, group_id, id),
  FOREIGN KEY (tenant_id, group_id) REFERENCES option_groups (tenant_id, id),
  FOREIGN KEY (tenant_id, product_id) REFERENCES products (tenant_id, id)
);
CREATE INDEX option_choices_product ON option_choices (tenant_id, product_id)
  WHERE product_id IS NOT NULL;
CREATE TRIGGER touch BEFORE UPDATE ON option_choices
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
CREATE TRIGGER version BEFORE INSERT OR UPDATE ON option_choices
  FOR EACH ROW EXECUTE FUNCTION next_row_version();
ALTER TABLE option_choices ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON option_choices USING (tenant_id = (SELECT current_tenant()));

-- Which groups a product offers, in display order (ties broken by group id).
CREATE TABLE product_option_groups (
  tenant_id uuid NOT NULL,
  product_id text NOT NULL,
  group_id text NOT NULL,
  position integer NOT NULL CHECK (position >= 0),
  -- Set by next_row_version() on every write (If-Match in the admin API).
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, product_id, group_id),
  FOREIGN KEY (tenant_id, product_id) REFERENCES products (tenant_id, id),
  FOREIGN KEY (tenant_id, group_id) REFERENCES option_groups (tenant_id, id)
);
CREATE INDEX product_option_groups_group ON product_option_groups (tenant_id, group_id);
CREATE TRIGGER version BEFORE INSERT OR UPDATE ON product_option_groups
  FOR EACH ROW EXECUTE FUNCTION next_row_version();
ALTER TABLE product_option_groups ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON product_option_groups USING (tenant_id = (SELECT current_tenant()));

-- One menu's view of a choice: a branch price or "oat milk is out" at one branch. NULL means no
-- override for that field; a row overriding nothing is refused.
CREATE TABLE menu_choice_overrides (
  tenant_id uuid NOT NULL,
  menu_id uuid NOT NULL,
  group_id text NOT NULL,
  choice_id text NOT NULL,
  price_delta_minor integer CHECK (price_delta_minor >= 0),
  available boolean,
  -- Set by next_row_version() on every write (If-Match in the admin API).
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, menu_id, group_id, choice_id),
  CONSTRAINT menu_choice_overrides_some CHECK (price_delta_minor IS NOT NULL OR available IS NOT NULL),
  FOREIGN KEY (tenant_id, menu_id) REFERENCES menus (tenant_id, id),
  FOREIGN KEY (tenant_id, group_id, choice_id) REFERENCES option_choices (tenant_id, group_id, id)
);
CREATE INDEX menu_choice_overrides_choice ON menu_choice_overrides (tenant_id, group_id, choice_id);
CREATE TRIGGER touch BEFORE UPDATE ON menu_choice_overrides
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
CREATE TRIGGER version BEFORE INSERT OR UPDATE ON menu_choice_overrides
  FOR EACH ROW EXECUTE FUNCTION next_row_version();
ALTER TABLE menu_choice_overrides ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON menu_choice_overrides USING (tenant_id = (SELECT current_tenant()));

-- The most specific binding to a menu that is not archived wins: point, then area, then branch.
CREATE TABLE menu_bindings (
  tenant_id uuid NOT NULL,
  scope_type text NOT NULL CHECK (scope_type IN ('BRANCH', 'AREA', 'POINT')),
  scope_id uuid NOT NULL,
  menu_id uuid NOT NULL,
  branch_id uuid GENERATED ALWAYS AS (CASE WHEN scope_type = 'BRANCH' THEN scope_id END) STORED,
  area_id uuid GENERATED ALWAYS AS (CASE WHEN scope_type = 'AREA' THEN scope_id END) STORED,
  point_id uuid GENERATED ALWAYS AS (CASE WHEN scope_type = 'POINT' THEN scope_id END) STORED,
  -- Set by next_row_version() on every write (If-Match in the admin API).
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, scope_type, scope_id),
  FOREIGN KEY (tenant_id, menu_id) REFERENCES menus (tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES branches (tenant_id, id),
  FOREIGN KEY (tenant_id, area_id) REFERENCES areas (tenant_id, id),
  FOREIGN KEY (tenant_id, point_id) REFERENCES service_points (tenant_id, id)
);
CREATE INDEX menu_bindings_menu ON menu_bindings (tenant_id, menu_id);
CREATE INDEX menu_bindings_branch ON menu_bindings (tenant_id, branch_id)
  WHERE branch_id IS NOT NULL;
CREATE INDEX menu_bindings_area ON menu_bindings (tenant_id, area_id) WHERE area_id IS NOT NULL;
CREATE INDEX menu_bindings_point ON menu_bindings (tenant_id, point_id) WHERE point_id IS NOT NULL;
CREATE TRIGGER version BEFORE INSERT OR UPDATE ON menu_bindings
  FOR EACH ROW EXECUTE FUNCTION next_row_version();
ALTER TABLE menu_bindings ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON menu_bindings USING (tenant_id = (SELECT current_tenant()));
