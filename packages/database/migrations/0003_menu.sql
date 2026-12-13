-- Product cards, menus and which branch, area or point uses which menu.
--
-- A product card is tenant-wide (name, tax rate, station). Price, section, position and
-- availability belong to its placement in a menu, so the same product can cost differently in
-- two branches. Patterns and bounds mirror catalog.ts in @qr/domain.
--
-- Sold products, menus, sections and items are archived (archived_at), never deleted: order lines
-- keep referring to the product. Guest menu queries ignore archived rows.

CREATE TABLE products (
  tenant_id uuid NOT NULL REFERENCES tenants (id),
  id text NOT NULL CHECK (id ~ '^[a-z0-9][a-z0-9-]{0,99}$'),
  name jsonb NOT NULL CHECK (is_localized_text(name)),
  description jsonb CHECK (description IS NULL OR is_localized_text(description)),
  tax_rate_bp integer NOT NULL CHECK (tax_rate_bp BETWEEN 0 AND 10000),
  station text NOT NULL CHECK (station ~ '^[A-Z][A-Z0-9_]{0,31}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz CHECK (archived_at >= created_at),
  PRIMARY KEY (tenant_id, id)
);
CREATE TRIGGER touch BEFORE UPDATE ON products FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
ALTER TABLE products ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON products USING (tenant_id = current_tenant());

CREATE TABLE menus (
  tenant_id uuid NOT NULL REFERENCES tenants (id),
  id uuid NOT NULL,
  -- Internal name for staff ("Ataşehir", "Oda servisi"); guests see section and product names.
  name text NOT NULL CHECK (btrim(name) <> ''),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz CHECK (archived_at >= created_at),
  PRIMARY KEY (tenant_id, id)
);
CREATE TRIGGER touch BEFORE UPDATE ON menus FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
ALTER TABLE menus ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON menus USING (tenant_id = current_tenant());

CREATE TABLE menu_sections (
  tenant_id uuid NOT NULL,
  menu_id uuid NOT NULL,
  id text NOT NULL CHECK (id ~ '^[a-z0-9][a-z0-9-]{0,63}$'),
  -- Ties are broken by id, so the order is always deterministic.
  position integer NOT NULL CHECK (position >= 0),
  name jsonb NOT NULL CHECK (is_localized_text(name)),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz CHECK (archived_at >= created_at),
  PRIMARY KEY (tenant_id, menu_id, id),
  FOREIGN KEY (tenant_id, menu_id) REFERENCES menus (tenant_id, id)
);
CREATE TRIGGER touch BEFORE UPDATE ON menu_sections
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
ALTER TABLE menu_sections ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON menu_sections USING (tenant_id = current_tenant());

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
ALTER TABLE menu_items ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON menu_items USING (tenant_id = current_tenant());

-- The most specific binding to a menu that is not archived wins: point, then area, then branch.
CREATE TABLE menu_bindings (
  tenant_id uuid NOT NULL,
  scope_type text NOT NULL CHECK (scope_type IN ('BRANCH', 'AREA', 'POINT')),
  scope_id uuid NOT NULL,
  menu_id uuid NOT NULL,
  branch_id uuid GENERATED ALWAYS AS (CASE WHEN scope_type = 'BRANCH' THEN scope_id END) STORED,
  area_id uuid GENERATED ALWAYS AS (CASE WHEN scope_type = 'AREA' THEN scope_id END) STORED,
  point_id uuid GENERATED ALWAYS AS (CASE WHEN scope_type = 'POINT' THEN scope_id END) STORED,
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
ALTER TABLE menu_bindings ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON menu_bindings USING (tenant_id = current_tenant());
