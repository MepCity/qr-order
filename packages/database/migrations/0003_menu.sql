-- Product cards, menus and which branch, area or point uses which menu.
--
-- A product card is tenant-wide (name, tax rate, station). Price, section, position and
-- availability belong to its placement in a menu, so the same product can cost differently in
-- two branches. Patterns and bounds mirror catalog.ts and MENU_LIMITS in @qr/domain: a name is at
-- most 200 code points per language, a description 1000, a localized text has at most 20
-- languages (is_localized_text_within).
--
-- Sold products, menus, sections, items, option groups and choices are archived (archived_at),
-- never deleted: order lines keep referring to them. Guest menu queries ignore archived rows.

CREATE TABLE products (
  tenant_id uuid NOT NULL REFERENCES tenants (id),
  id text NOT NULL CHECK (id ~ '^[a-z0-9][a-z0-9-]{0,99}$'),
  name jsonb NOT NULL CHECK (is_localized_text_within(name, 200)),
  description jsonb CHECK (description IS NULL OR is_localized_text_within(description, 1000)),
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
  name text NOT NULL CHECK (btrim(name) <> '' AND char_length(name) <= 200),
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
  name jsonb NOT NULL CHECK (is_localized_text_within(name, 200)),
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
-- that product's station. Bounds mirror OPTION_LIMITS and OPTION_ID_PATTERN in @qr/domain; the
-- per-product and per-group counts are kept by the triggers at the end of this file. Groups and
-- choices are archived, never deleted: sold lines refer to them.
CREATE TABLE option_groups (
  tenant_id uuid NOT NULL REFERENCES tenants (id),
  id text NOT NULL CHECK (id ~ '^[a-z0-9][a-z0-9-]{0,63}$'),
  name jsonb NOT NULL CHECK (is_localized_text_within(name, 200)),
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
  name jsonb NOT NULL CHECK (is_localized_text_within(name, 200)),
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

-- Product names are searched (GET /v1/admin/products?q=) within one tenant: the tenant prefix of
-- the primary key narrows the scan to that tenant's products and the name is filtered there. A
-- name index (GIN over the text, or a trigram index) would not help: row-level security lets an
-- index condition run before the tenant policy only when its operator is leakproof, and neither
-- the text search match nor LIKE is (docs/kararlar.md).

-- Menu invariants (docs/kararlar.md 16-18, docs/veri-modeli.md "K3 değişmezleri"). Each guard
-- is a BEFORE trigger running as the owner (SECURITY DEFINER: the locks and the answer must not
-- depend on what the writer may read or lock), the way hierarchy_live_parent keeps the hierarchy:
--
-- - Nothing becomes live under an archived parent: a section under an archived menu, an item
--   under an archived menu or section or of an archived product, a choice in an archived group or
--   with an archived component product, a product-group link with an archived side, an override
--   of an archived menu or choice, a binding to an archived menu or node. Archiving a parent is
--   allowed and leaves its children as they are (guest reads hide them), except for a menu still
--   bound somewhere (menus_bound): unbind it first.
-- - A product offers at most 10 groups (archived ones included: a link is not archived), a group
--   has at most 30 live choices, and the max_select of a product's groups add up to at most 20
--   (OPTION_LIMITS in @qr/domain).
-- - A choice's component product neither is archived nor offers that choice's group: a set menu
--   cannot contain itself. Only this depth is checked: component products are never expanded
--   further when ordering, so a longer cycle orders like any other choice.
--
-- Liveness is read FOR SHARE: a concurrent archive holds the parent exclusively, the share lock
-- waits for it and then reads the committed row, so the archive and the child becoming live cannot
-- both succeed. Counts and the self-reference check lock the row they are about (the group for its
-- choices, the product for its links) exclusively and then count, which sees rows committed by
-- the previous holder only under READ COMMITTED; other isolation levels are refused, like
-- hierarchy_archive_guard.
--
-- Lock order: a menu before its sections, a section before its items' products; an option group
-- before a product. No writer locks a menu or section after a product, or a group after a
-- product, so the waits cannot form a cycle (docs/veri-modeli.md, "Kilit sırası").

CREATE FUNCTION menu_read_committed(relation text) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog
AS $$
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION '% can only be written under READ COMMITTED', relation
      USING ERRCODE = 'check_violation', CONSTRAINT = relation || '_read_committed';
  END IF;
END
$$;

-- Each hold_* takes its row FOR SHARE and says whether it is live; a row that does not exist (or
-- belongs to another tenant) counts as live and is left to the foreign keys.
CREATE FUNCTION hold_menu(tenant uuid, menu uuid) RETURNS boolean
LANGUAGE plpgsql SET search_path = pg_catalog
AS $$
DECLARE
  archived timestamptz;
BEGIN
  SELECT m.archived_at INTO archived FROM public.menus AS m
  WHERE (m.tenant_id, m.id) = (tenant, menu) FOR SHARE;
  RETURN archived IS NULL;
END
$$;

CREATE FUNCTION hold_menu_section(tenant uuid, menu uuid, section text) RETURNS boolean
LANGUAGE plpgsql SET search_path = pg_catalog
AS $$
DECLARE
  archived timestamptz;
BEGIN
  SELECT s.archived_at INTO archived FROM public.menu_sections AS s
  WHERE (s.tenant_id, s.menu_id, s.id) = (tenant, menu, section) FOR SHARE;
  RETURN archived IS NULL;
END
$$;

CREATE FUNCTION hold_product(tenant uuid, product text) RETURNS boolean
LANGUAGE plpgsql SET search_path = pg_catalog
AS $$
DECLARE
  archived timestamptz;
BEGIN
  SELECT p.archived_at INTO archived FROM public.products AS p
  WHERE (p.tenant_id, p.id) = (tenant, product) FOR SHARE;
  RETURN archived IS NULL;
END
$$;

CREATE FUNCTION menu_sections_live_parent() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $$
BEGIN
  IF NOT public.hold_menu(NEW.tenant_id, NEW.menu_id) THEN
    RAISE EXCEPTION 'a section cannot be live in an archived menu'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'menu_sections_live_parent';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER live_parent BEFORE INSERT ON menu_sections
  FOR EACH ROW WHEN (NEW.archived_at IS NULL) EXECUTE FUNCTION menu_sections_live_parent();
CREATE TRIGGER live_parent_update BEFORE UPDATE OF archived_at ON menu_sections
  FOR EACH ROW WHEN (OLD.archived_at IS NOT NULL AND NEW.archived_at IS NULL)
  EXECUTE FUNCTION menu_sections_live_parent();

-- On insert and restore the menu, the section and the product must be live; moving a live item
-- to another section needs a live menu and section only (its product may have been archived).
CREATE FUNCTION menu_items_live_parent() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $$
BEGIN
  IF NOT public.hold_menu(NEW.tenant_id, NEW.menu_id)
      OR NOT public.hold_menu_section(NEW.tenant_id, NEW.menu_id, NEW.section_id)
      OR ((TG_OP = 'INSERT' OR OLD.archived_at IS NOT NULL)
        AND NOT public.hold_product(NEW.tenant_id, NEW.product_id)) THEN
    RAISE EXCEPTION 'a menu item needs a live menu, section and product'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'menu_items_live_parent';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER live_parent BEFORE INSERT ON menu_items
  FOR EACH ROW WHEN (NEW.archived_at IS NULL) EXECUTE FUNCTION menu_items_live_parent();
CREATE TRIGGER live_parent_update BEFORE UPDATE OF archived_at, section_id ON menu_items
  FOR EACH ROW WHEN (NEW.archived_at IS NULL
    AND (OLD.archived_at IS NOT NULL OR NEW.section_id IS DISTINCT FROM OLD.section_id))
  EXECUTE FUNCTION menu_items_live_parent();

-- A choice becoming live (insert, restore) or getting another component product.
CREATE FUNCTION option_choices_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $$
DECLARE
  archived timestamptz;
BEGIN
  PERFORM public.menu_read_committed('option_choices');
  SELECT g.archived_at INTO archived FROM public.option_groups AS g
  WHERE (g.tenant_id, g.id) = (NEW.tenant_id, NEW.group_id) FOR NO KEY UPDATE;
  IF archived IS NOT NULL THEN
    RAISE EXCEPTION 'a choice cannot be live in an archived group'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'option_choices_live_parent';
  END IF;
  -- OPTION_LIMITS.maxChoicesPerGroup; the row itself is not counted (new, or still archived).
  IF (TG_OP = 'INSERT' OR OLD.archived_at IS NOT NULL) AND (
    SELECT count(*) FROM public.option_choices AS c
    WHERE (c.tenant_id, c.group_id) = (NEW.tenant_id, NEW.group_id) AND c.archived_at IS NULL
  ) >= 30 THEN
    RAISE EXCEPTION 'a group has at most 30 live choices'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'option_choices_limit';
  END IF;
  IF NEW.product_id IS NOT NULL THEN
    IF NOT public.hold_product(NEW.tenant_id, NEW.product_id) THEN
      RAISE EXCEPTION 'the component product of a choice cannot be archived'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'option_choices_live_product';
    END IF;
    IF EXISTS (
      SELECT 1 FROM public.product_option_groups AS l
      WHERE (l.tenant_id, l.product_id, l.group_id) = (NEW.tenant_id, NEW.product_id, NEW.group_id)
    ) THEN
      RAISE EXCEPTION 'a choice cannot contain the product that offers its group'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'option_choices_self_reference';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER guard BEFORE INSERT ON option_choices
  FOR EACH ROW WHEN (NEW.archived_at IS NULL) EXECUTE FUNCTION option_choices_guard();
CREATE TRIGGER guard_update BEFORE UPDATE OF archived_at, product_id ON option_choices
  FOR EACH ROW WHEN (NEW.archived_at IS NULL
    AND (OLD.archived_at IS NOT NULL OR NEW.product_id IS DISTINCT FROM OLD.product_id))
  EXECUTE FUNCTION option_choices_guard();

-- A new link: both sides live, the product's limits kept, no choice of the group containing the
-- product. The group is held FOR SHARE first (its choices and max_select cannot change), then
-- the product exclusively (its other links cannot change).
CREATE FUNCTION product_option_groups_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $$
DECLARE
  group_archived timestamptz;
  product_archived timestamptz;
  selections integer;
BEGIN
  PERFORM public.menu_read_committed('product_option_groups');
  SELECT g.archived_at, g.max_select INTO group_archived, selections FROM public.option_groups AS g
  WHERE (g.tenant_id, g.id) = (NEW.tenant_id, NEW.group_id) FOR SHARE;
  SELECT p.archived_at INTO product_archived FROM public.products AS p
  WHERE (p.tenant_id, p.id) = (NEW.tenant_id, NEW.product_id) FOR NO KEY UPDATE;
  IF group_archived IS NOT NULL OR product_archived IS NOT NULL THEN
    RAISE EXCEPTION 'a product and the group it offers must be live'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'product_option_groups_live_parent';
  END IF;
  -- OPTION_LIMITS.maxGroupsPerProduct and maxSelectionsPerLine.
  IF (SELECT count(*) FROM public.product_option_groups AS l
      WHERE (l.tenant_id, l.product_id) = (NEW.tenant_id, NEW.product_id)) >= 10 THEN
    RAISE EXCEPTION 'a product offers at most 10 option groups'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'product_option_groups_limit';
  END IF;
  IF coalesce(selections, 0) + (
    SELECT coalesce(sum(g.max_select), 0) FROM public.product_option_groups AS l
    JOIN public.option_groups AS g ON (g.tenant_id, g.id) = (l.tenant_id, l.group_id)
    WHERE (l.tenant_id, l.product_id) = (NEW.tenant_id, NEW.product_id)
  ) > 20 THEN
    RAISE EXCEPTION 'the groups of a product allow at most 20 selections per line'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'product_option_groups_selections';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.option_choices AS c
    WHERE (c.tenant_id, c.group_id, c.product_id) = (NEW.tenant_id, NEW.group_id, NEW.product_id)
      AND c.archived_at IS NULL
  ) THEN
    RAISE EXCEPTION 'a product cannot offer a group with a choice containing that product'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'product_option_groups_self_reference';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER guard BEFORE INSERT ON product_option_groups
  FOR EACH ROW EXECUTE FUNCTION product_option_groups_guard();
-- Raising a group's max_select must keep every product offering it within 20 selections per
-- line. The group row is already held by the update; the products follow, in id order.
CREATE FUNCTION option_groups_selections_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $$
BEGIN
  PERFORM public.menu_read_committed('option_groups');
  PERFORM 1 FROM public.products AS p
  WHERE p.tenant_id = NEW.tenant_id AND p.id IN (
    SELECT l.product_id FROM public.product_option_groups AS l
    WHERE (l.tenant_id, l.group_id) = (NEW.tenant_id, NEW.id))
  ORDER BY p.id FOR NO KEY UPDATE;
  IF EXISTS (
    SELECT 1 FROM public.product_option_groups AS mine
    JOIN public.product_option_groups AS l
      ON (l.tenant_id, l.product_id) = (mine.tenant_id, mine.product_id)
    JOIN public.option_groups AS g ON (g.tenant_id, g.id) = (l.tenant_id, l.group_id)
    WHERE (mine.tenant_id, mine.group_id) = (NEW.tenant_id, NEW.id)
    GROUP BY mine.product_id
    HAVING sum(CASE WHEN g.id = NEW.id THEN NEW.max_select ELSE g.max_select END) > 20
  ) THEN
    RAISE EXCEPTION 'a product offering this group would allow more than 20 selections per line'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'option_groups_selections';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER selections_guard BEFORE UPDATE OF max_select ON option_groups
  FOR EACH ROW WHEN (NEW.max_select > OLD.max_select)
  EXECUTE FUNCTION option_groups_selections_guard();

CREATE FUNCTION menu_choice_overrides_live_parent() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $$
DECLARE
  archived timestamptz;
BEGIN
  SELECT c.archived_at INTO archived FROM public.option_choices AS c
  WHERE (c.tenant_id, c.group_id, c.id) = (NEW.tenant_id, NEW.group_id, NEW.choice_id) FOR SHARE;
  IF NOT public.hold_menu(NEW.tenant_id, NEW.menu_id) OR archived IS NOT NULL THEN
    RAISE EXCEPTION 'an override needs a live menu and choice'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'menu_choice_overrides_live_parent';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER live_parent BEFORE INSERT OR UPDATE ON menu_choice_overrides
  FOR EACH ROW EXECUTE FUNCTION menu_choice_overrides_live_parent();

-- A binding is created or pointed at another menu only for a live node (and live ancestors) and
-- a live menu. The node and its ancestors are held FOR SHARE bottom-up, as the hierarchy writers
-- do (lockNode), then the menu.
CREATE FUNCTION menu_bindings_live_parent() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $$
DECLARE
  area uuid;
  branch uuid;
  archived timestamptz;
  live boolean;
BEGIN
  IF NEW.scope_type = 'POINT' THEN
    SELECT p.area_id, p.branch_id, p.archived_at INTO area, branch, archived
    FROM public.service_points AS p
    WHERE (p.tenant_id, p.id) = (NEW.tenant_id, NEW.scope_id) FOR SHARE;
    live := archived IS NULL AND public.hold_ancestors(NEW.tenant_id, area, branch, NULL);
  ELSIF NEW.scope_type = 'AREA' THEN
    SELECT a.branch_id INTO branch FROM public.areas AS a
    WHERE (a.tenant_id, a.id) = (NEW.tenant_id, NEW.scope_id);
    live := public.hold_ancestors(NEW.tenant_id, NEW.scope_id, branch, NULL);
  ELSE
    live := public.hold_ancestors(NEW.tenant_id, NULL, NEW.scope_id, NULL);
  END IF;
  IF NOT live THEN
    RAISE EXCEPTION 'a menu cannot be bound to an archived node'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'menu_bindings_live_node';
  END IF;
  IF NOT public.hold_menu(NEW.tenant_id, NEW.menu_id) THEN
    RAISE EXCEPTION 'an archived menu cannot be bound'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'menu_bindings_live_menu';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER live_parent BEFORE INSERT ON menu_bindings
  FOR EACH ROW EXECUTE FUNCTION menu_bindings_live_parent();
CREATE TRIGGER live_parent_update BEFORE UPDATE ON menu_bindings
  FOR EACH ROW WHEN (NEW.menu_id IS DISTINCT FROM OLD.menu_id
    OR NEW.scope_id IS DISTINCT FROM OLD.scope_id OR NEW.scope_type IS DISTINCT FROM OLD.scope_type)
  EXECUTE FUNCTION menu_bindings_live_parent();

-- A bound menu is not archived: guests at the node would silently fall back to a less specific
-- binding or to no menu at all. Bindings read here were committed before the menu row was locked
-- (a binding holds the menu FOR SHARE), which only READ COMMITTED guarantees.
CREATE FUNCTION menus_archive_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $$
BEGIN
  PERFORM public.menu_read_committed('menus');
  IF EXISTS (SELECT 1 FROM public.menu_bindings AS b
             WHERE (b.tenant_id, b.menu_id) = (NEW.tenant_id, NEW.id)) THEN
    RAISE EXCEPTION 'a menu cannot be archived while it is bound'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'menus_bound';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER archive_guard BEFORE UPDATE OF archived_at ON menus
  FOR EACH ROW WHEN (OLD.archived_at IS NULL AND NEW.archived_at IS NOT NULL)
  EXECUTE FUNCTION menus_archive_guard();
