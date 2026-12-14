-- Visits, guest sessions, order rounds, their lines and the outbox.
--
-- Quantity, note length and positive prices mirror ORDER_LIMITS and MIN_UNIT_PRICE_MINOR in
-- @qr/domain; the database is the last line of defence. Columns the server alone decides
-- (timestamps, attempts) have defaults and are not granted to qr_runtime (0005_access.sql).

-- One guest group at one point. How a visit opens comes from the resolved `visit.mode` setting:
--   AUTO   the guest API opens it on the first session request and it ends idle_minutes after its
--          last activity (a session opened or a round placed);
--   STAFF  staff open and close it (until the staff API exists: owner tooling, openVisit);
--   STAY   bound to a verified stay in stage H; behaves exactly like STAFF until then.
-- The idle time is copied from the settings when the visit opens, so a running visit keeps the
-- rule it started with and the cleanup job can close it without resolving settings.
CREATE TABLE visits (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  point_id uuid NOT NULL,
  -- The point's branch, filled in by visits_hold_hierarchy (a point never changes branch). Left
  -- NULL only for a point that does not exist, which the foreign key then refuses.
  branch_id uuid,
  mode text NOT NULL DEFAULT 'STAFF' CHECK (mode IN ('AUTO', 'STAFF', 'STAY')),
  -- Mirrors IDLE_MINUTES in @qr/domain.
  idle_minutes integer CHECK (idle_minutes BETWEEN 5 AND 1440),
  -- Raised by visits_version (0009_operations.sql) when the visit opens or closes, not on
  -- activity, so a guest's activity never invalidates a staff If-Match.
  version integer NOT NULL DEFAULT 1,
  opened_at timestamptz NOT NULL DEFAULT now(),
  -- The staff user who opened or closed it; NULL for the guest API, the cleanup job and tooling.
  opened_by uuid,
  last_activity_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz,
  closed_by uuid,
  -- Why a visit closed with an amount still due (close_visit, 0010_operations_api.sql).
  close_reason text CONSTRAINT visits_close_reason_text
    CHECK (btrim(close_reason) <> '' AND char_length(close_reason) <= 200),
  PRIMARY KEY (tenant_id, id),
  -- Lets a round prove that it was ordered at its visit's point.
  UNIQUE (tenant_id, id, point_id),
  CHECK ((mode = 'AUTO') = (idle_minutes IS NOT NULL)),
  CHECK (last_activity_at >= opened_at),
  CHECK (closed_at >= last_activity_at),
  CHECK (closed_at IS NOT NULL OR (closed_by IS NULL AND close_reason IS NULL)),
  FOREIGN KEY (tenant_id, point_id) REFERENCES service_points (tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES branches (tenant_id, id)
);
CREATE UNIQUE INDEX visits_one_open ON visits (tenant_id, point_id) WHERE closed_at IS NULL;
-- Open visits of a branch (staff bill list).
CREATE INDEX visits_branch_open ON visits (tenant_id, branch_id, opened_at) WHERE closed_at IS NULL;
CREATE INDEX visits_point ON visits (tenant_id, point_id, opened_at);
-- The cleanup job scans open AUTO visits of every tenant by age.
CREATE INDEX visits_idle ON visits (last_activity_at) WHERE closed_at IS NULL AND mode = 'AUTO';
ALTER TABLE visits ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON visits USING (tenant_id = (SELECT current_tenant()));

-- Activity only moves forward, and never past the database clock: an update may not make a visit
-- look idle (or busy in the future). When the clock steps back, an update keeps the later stamp
-- instead of failing, so requests on that visit go on working. An update that also rewrites
-- opened_at moves the whole visit in time and is exempt; only the owner can do that (fixtures).
CREATE FUNCTION visits_activity_forward() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog
AS $$
BEGIN
  IF NEW.opened_at = OLD.opened_at THEN
    NEW.last_activity_at :=
      greatest(OLD.last_activity_at, least(NEW.last_activity_at, clock_timestamp()));
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER activity_forward BEFORE UPDATE OF last_activity_at ON visits
  FOR EACH ROW EXECUTE FUNCTION visits_activity_forward();

-- A visit opens only at a live point under a live area, branch and brand, and holds that chain
-- until it commits: the point row and its ancestors FOR SHARE, bottom-up (hold_ancestors,
-- 0002_hierarchy.sql). Two guards need that hold. A branch keeps its currency while any of its
-- visits is open (branches_currency_guard below), so every round of a visit has one currency
-- (spend limit, bill). A point, area, branch or brand is archived only without an open visit under
-- it (hierarchy_archive_guard below). Each of those writers locks its row exclusively before its
-- check runs, so whichever comes second sees the other: a writer that came first makes the
-- opening wait and then read the committed row (archived: visits_live_point), an opening that
-- came first makes the writer wait and then read the committed visit. A point that does not exist
-- in the tenant is left to the foreign key. SECURITY DEFINER because the guest API may not lock
-- hierarchy rows itself.
--
-- Lock order: visit, then hierarchy. A transaction that locks both takes the visit row first (the
-- guest API closes an idle visit, then opens the next one: joinVisit in
-- apps/api/src/visits.repository.ts) and never locks a visit after a hierarchy row. Writers that
-- hold a hierarchy row exclusively (archive, restore, currency change) only read visits. A writer
-- that changes a branch and also closes or opens its visits (stage D staff API) does the visits
-- first; the reverse order can deadlock against a guest opening a visit. The order among
-- hierarchy rows is in docs/veri-modeli.md ("Kilit sırası").
CREATE FUNCTION visits_hold_hierarchy() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $$
DECLARE
  place record;
BEGIN
  SELECT p.area_id, p.branch_id, p.archived_at INTO place FROM public.service_points AS p
  WHERE (p.tenant_id, p.id) = (NEW.tenant_id, NEW.point_id)
  FOR SHARE;
  NEW.branch_id := place.branch_id;
  IF FOUND AND (place.archived_at IS NOT NULL
      OR NOT public.hold_ancestors(NEW.tenant_id, place.area_id, place.branch_id, NULL)) THEN
    RAISE EXCEPTION 'a visit needs a live service point'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'visits_live_point';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER hold_hierarchy BEFORE INSERT ON visits
  FOR EACH ROW EXECUTE FUNCTION visits_hold_hierarchy();

-- The check reads visits committed after the branch row was locked, which only READ COMMITTED
-- guarantees: each statement there takes a new snapshot. Under REPEATABLE READ or SERIALIZABLE
-- the snapshot is the transaction's first, and a visit opened and committed meanwhile (the
-- opener released the branch row as it committed) would go unseen. So a currency change is
-- refused under any other isolation level. Points and areas cannot move to another branch
-- (keep_branch, 0002_hierarchy.sql), so an open visit cannot arrive from elsewhere either.
CREATE FUNCTION branches_currency_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog
AS $$
BEGIN
  IF NEW.currency IS NOT DISTINCT FROM OLD.currency THEN
    RETURN NEW;
  END IF;
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'branch currency can only change under READ COMMITTED'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'branches_currency_read_committed';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.visits AS v
    JOIN public.service_points AS p ON (p.tenant_id, p.id) = (v.tenant_id, v.point_id)
    WHERE (p.tenant_id, p.branch_id) = (OLD.tenant_id, OLD.id) AND v.closed_at IS NULL
  ) THEN
    RAISE EXCEPTION 'branch currency cannot change while a visit is open'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'branches_currency_open_visit';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER currency_guard BEFORE UPDATE OF currency ON branches
  FOR EACH ROW EXECUTE FUNCTION branches_currency_guard();

-- A point, area, branch or brand is archived only while no visit under it is open (closed_at IS
-- NULL; an idle AUTO visit counts until the cleanup job closes it). Archiving does not close
-- visits: staff close them first. Race-free with a visit being opened through
-- visits_hold_hierarchy above, under READ COMMITTED only, for the reason given for the currency
-- guard. Nothing moves an open visit in from elsewhere: points and areas keep their branch,
-- branches their brand (keep_branch, keep_brand), and a point moves into an area only while it
-- holds that area FOR SHARE (hierarchy_live_parent, 0002_hierarchy.sql). SECURITY DEFINER: the
-- check must see every open visit, whatever the writer may read (staff need orders.read for
-- visits).
CREATE FUNCTION hierarchy_archive_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $$
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION '% can only be archived under READ COMMITTED', TG_TABLE_NAME
      USING ERRCODE = 'check_violation', CONSTRAINT = TG_TABLE_NAME || '_archive_read_committed';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.visits AS v
    JOIN public.service_points AS p ON (p.tenant_id, p.id) = (v.tenant_id, v.point_id)
    JOIN public.branches AS b ON (b.tenant_id, b.id) = (p.tenant_id, p.branch_id)
    WHERE v.tenant_id = NEW.tenant_id AND v.closed_at IS NULL
      AND NEW.id = CASE TG_TABLE_NAME
        WHEN 'service_points' THEN p.id
        WHEN 'areas' THEN p.area_id
        WHEN 'branches' THEN b.id
        ELSE b.brand_id END
  ) THEN
    RAISE EXCEPTION '% cannot be archived while a visit under it is open', TG_TABLE_NAME
      USING ERRCODE = 'check_violation', CONSTRAINT = TG_TABLE_NAME || '_open_visit';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER archive_guard BEFORE UPDATE OF archived_at ON brands
  FOR EACH ROW WHEN (OLD.archived_at IS NULL AND NEW.archived_at IS NOT NULL)
  EXECUTE FUNCTION hierarchy_archive_guard();
CREATE TRIGGER archive_guard BEFORE UPDATE OF archived_at ON branches
  FOR EACH ROW WHEN (OLD.archived_at IS NULL AND NEW.archived_at IS NOT NULL)
  EXECUTE FUNCTION hierarchy_archive_guard();
CREATE TRIGGER archive_guard BEFORE UPDATE OF archived_at ON areas
  FOR EACH ROW WHEN (OLD.archived_at IS NULL AND NEW.archived_at IS NOT NULL)
  EXECUTE FUNCTION hierarchy_archive_guard();
CREATE TRIGGER archive_guard BEFORE UPDATE OF archived_at ON service_points
  FOR EACH ROW WHEN (OLD.archived_at IS NULL AND NEW.archived_at IS NOT NULL)
  EXECUTE FUNCTION hierarchy_archive_guard();

CREATE TABLE guests (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  visit_id uuid NOT NULL,
  -- SHA-256 (hex) of the bearer token handed to the guest.
  token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[a-f0-9]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  -- The session lifetime. Server-controlled: qr_runtime cannot choose it.
  expires_at timestamptz NOT NULL DEFAULT now() + interval '4 hours',
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, visit_id, id),
  CHECK (expires_at > created_at),
  FOREIGN KEY (tenant_id, visit_id) REFERENCES visits (tenant_id, id)
);
-- The cleanup job deletes expired sessions of every tenant.
CREATE INDEX guests_expiry ON guests (expires_at);
ALTER TABLE guests ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON guests USING (tenant_id = (SELECT current_tenant()));

-- A round keeps everything needed to explain it later without the live configuration: where it
-- was ordered (branch, area, point and its label at that time), which menu priced it, the
-- currency, the payment method and the resolved settings actually applied with their version.
--
-- The database, not the writer, guarantees what a round may be (triggers below): its visit is
-- open and at its point, its guest session is live, branch, area, label and currency come from
-- the point (the guest API does not send them), its menu is the one bound to the point, its
-- total is the sum of its lines, and its ROUND_SUBMITTED event is written by the database.
CREATE TABLE rounds (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  visit_id uuid NOT NULL,
  guest_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  area_id uuid,
  point_id uuid NOT NULL,
  point_label text NOT NULL CHECK (btrim(point_label) <> ''),
  -- The menu whose prices the round was charged at.
  menu_id uuid NOT NULL,
  -- The branch currency at order time, which the writer may confirm but never choose (the guest
  -- API sends the currency the guest saw). Mirrors CURRENCIES in @qr/domain.
  currency text NOT NULL CHECK (currency IN ('TRY', 'EUR', 'USD', 'GBP')),
  request_key uuid NOT NULL,
  fingerprint text NOT NULL,
  payment_method text NOT NULL
    CHECK (payment_method IN ('ONLINE', 'PAY_LATER', 'ROOM_CHARGE', 'ON_DELIVERY')),
  settings_version text NOT NULL CHECK (settings_version ~ '^[a-f0-9]{32}$'),
  -- ResolvedSettings (@qr/domain) as applied to this round.
  settings jsonb NOT NULL CHECK (jsonb_typeof(settings) = 'object'),
  -- Mirrors ROUND_STATES in @qr/domain; the state machine is in 0009_operations.sql.
  state text NOT NULL CONSTRAINT rounds_state CHECK (state IN ('AWAITING_PAYMENT',
    'AWAITING_ROOM_APPROVAL', 'AWAITING_STAFF', 'ACCEPTED', 'COMPLETED', 'REJECTED', 'CANCELLED',
    'WITHDRAWN')),
  -- Equal to the sum of the lines; checked at commit by round_total_matches_lines.
  total_minor bigint NOT NULL CHECK (total_minor > 0),
  note text NOT NULL CHECK (char_length(note) <= 300),
  created_at timestamptz NOT NULL DEFAULT now(),
  -- Short number staff call the round by: per branch and business day, from 1. NULL until the
  -- transaction that recorded the round commits (feed_assign, 0009_operations.sql).
  -- Server-controlled like everything below.
  business_day date NOT NULL,
  number integer CHECK (number > 0),
  version integer NOT NULL DEFAULT 1,
  -- Transition stamps (0009_operations.sql). *_by is the staff user, NULL for the database itself
  -- (automatic acceptance, completion) and for the guest (withdrawal).
  accepted_at timestamptz,
  accepted_by uuid,
  -- An outside reference given with a room charge approval (PMS folio, stage H).
  approval_ref text CONSTRAINT rounds_approval_ref
    CHECK (btrim(approval_ref) <> '' AND char_length(approval_ref) <= 64),
  completed_at timestamptz,
  ended_at timestamptz,
  ended_by uuid,
  end_reason text CONSTRAINT rounds_end_reason
    CHECK (btrim(end_reason) <> '' AND char_length(end_reason) <= 200),
  -- Why the database itself rejected a round waiting for payment (stage G, docs/tahsilat.md):
  -- its online payment failed, expired or was given up. Such a rejection has no person and no
  -- free-text reason; mirrors ROUND_END_REASON_CODES in @qr/domain.
  end_reason_code text CONSTRAINT rounds_end_reason_code
    CHECK (end_reason_code IN ('PAYMENT_TIMEOUT', 'PAYMENT_FAILED', 'PAYMENT_CANCELLED')),
  PRIMARY KEY (tenant_id, id),
  -- Idempotency is scoped to the visit, not the session: tabs of one browser that copied the
  -- same draft open separate sessions but send its one key (docs/kararlar.md 13).
  CONSTRAINT rounds_request_key_per_visit UNIQUE (tenant_id, visit_id, request_key),
  -- The target of foreign keys that tie a row to a round of one visit (stage G: what a payment
  -- holds of a round, a refund's allocation, a collection; 0011_payments.sql).
  CONSTRAINT rounds_in_visit UNIQUE (tenant_id, visit_id, id),
  CONSTRAINT rounds_number_per_day UNIQUE (tenant_id, branch_id, business_day, number),
  -- Each stamp belongs to the states that went through its transition. A rejection or
  -- cancellation always says why, a person in words, the database with a code (a rejection
  -- nobody made); a withdrawal by the guest never does.
  CONSTRAINT rounds_stamps CHECK (
    (accepted_at IS NOT NULL) = (state IN ('ACCEPTED', 'COMPLETED', 'CANCELLED'))
    AND (completed_at IS NOT NULL) = (state = 'COMPLETED')
    AND (ended_at IS NOT NULL) = (state IN ('REJECTED', 'CANCELLED', 'WITHDRAWN'))
    AND (end_reason IS NOT NULL OR end_reason_code IS NOT NULL)
      = (state IN ('REJECTED', 'CANCELLED'))
    AND (end_reason_code IS NULL
      OR (state = 'REJECTED' AND end_reason IS NULL AND ended_by IS NULL))
    AND (accepted_by IS NULL OR accepted_at IS NOT NULL)
    AND (ended_by IS NULL OR ended_at IS NOT NULL)),
  FOREIGN KEY (tenant_id, visit_id, guest_id) REFERENCES guests (tenant_id, visit_id, id),
  FOREIGN KEY (tenant_id, visit_id, point_id) REFERENCES visits (tenant_id, id, point_id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES branches (tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id, area_id) REFERENCES areas (tenant_id, branch_id, id),
  FOREIGN KEY (tenant_id, menu_id) REFERENCES menus (tenant_id, id)
);
CREATE INDEX rounds_visit ON rounds (tenant_id, visit_id, created_at);
-- A guest's own receipts, and the foreign key check when the cleanup job deletes a session.
CREATE INDEX rounds_guest ON rounds (tenant_id, guest_id);
CREATE INDEX rounds_point ON rounds (tenant_id, point_id, created_at);
CREATE INDEX rounds_branch ON rounds (tenant_id, branch_id, created_at);
CREATE INDEX rounds_menu ON rounds (tenant_id, menu_id);
-- Rounds waiting for staff, room approval or payment (the staff inbox).
CREATE INDEX rounds_awaiting ON rounds (tenant_id, branch_id, created_at)
  WHERE state IN ('AWAITING_PAYMENT', 'AWAITING_ROOM_APPROVAL', 'AWAITING_STAFF');
ALTER TABLE rounds ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON rounds USING (tenant_id = (SELECT current_tenant()));

-- The state a round starts in follows from its payment method; everything a later transition
-- stamps starts empty. Mirrors initialRoundState in @qr/domain, the source of truth (a schema
-- test compares the two). Checked at insert only: later states belong to the transitions of
-- 0009_operations.sql, and no role but the owner may update rounds at all.
CREATE FUNCTION round_initial_state() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog
AS $$
BEGIN
  IF NEW.state IS DISTINCT FROM (CASE NEW.payment_method
      WHEN 'ONLINE' THEN 'AWAITING_PAYMENT'
      WHEN 'ROOM_CHARGE' THEN 'AWAITING_ROOM_APPROVAL'
      ELSE 'AWAITING_STAFF' END) THEN
    RAISE EXCEPTION 'a % round starts in another state than %', NEW.payment_method, NEW.state
      USING ERRCODE = 'check_violation', CONSTRAINT = 'rounds_state_follows_method';
  END IF;
  NEW.accepted_at := NULL;
  NEW.accepted_by := NULL;
  NEW.approval_ref := NULL;
  NEW.completed_at := NULL;
  NEW.ended_at := NULL;
  NEW.ended_by := NULL;
  NEW.end_reason := NULL;
  NEW.end_reason_code := NULL;
  RETURN NEW;
END
$$;
CREATE TRIGGER initial_state BEFORE INSERT ON rounds
  FOR EACH ROW EXECUTE FUNCTION round_initial_state();

-- Admits a new round only for an open, usable visit at its point and a live session of that visit
-- (the visit row is locked FOR NO KEY UPDATE until commit, so nobody closes it meanwhile and a
-- close in flight makes the insert wait, then fail), and fills in or checks what the hierarchy
-- decides: branch, area, the point label and the branch currency. A currency the writer sent is
-- the one its guest confirmed: when the branch now uses another, the insert fails with
-- rounds_confirmed_currency, which the guest API answers with CURRENCY_CHANGED; qr_runtime must
-- send one (rounds_currency_confirmed). The menu
-- must be the one bound to the point now (point, then area, then branch, skipping archived
-- menus): a binding changed after the order read it makes the insert fail with
-- rounds_bound_menu, which the guest API answers like a settings change. Runs with the rights of
-- the writer, whose row-level security limits every lookup to its own tenant.
CREATE FUNCTION round_admission() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog
AS $$
DECLARE
  place record;
  bound uuid;
BEGIN
  PERFORM 1 FROM public.visits AS v
  WHERE (v.tenant_id, v.id, v.point_id) = (NEW.tenant_id, NEW.visit_id, NEW.point_id)
    AND v.closed_at IS NULL
    AND (v.idle_minutes IS NULL OR public.idle_deadline(v.last_activity_at, v.idle_minutes) > now())
  FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'round needs an open visit at its point'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'rounds_open_visit';
  END IF;
  PERFORM 1 FROM public.guests AS g
  WHERE (g.tenant_id, g.id, g.visit_id) = (NEW.tenant_id, NEW.guest_id, NEW.visit_id)
    AND g.expires_at > now();
  IF NOT FOUND THEN
    RAISE EXCEPTION 'round needs a live guest session of its visit'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'rounds_live_guest';
  END IF;
  -- The label is copied in the branch default locale, else its first entry by code unit order,
  -- as localize() in @qr/domain picks it (hence COLLATE "C", whatever the database collation).
  SELECT p.branch_id, p.area_id, b.currency,
         coalesce(p.label ->> b.default_locale,
                  (SELECT e.value FROM jsonb_each_text(p.label) AS e
                   ORDER BY e.key COLLATE "C" LIMIT 1)) AS label
    INTO place
  FROM public.service_points AS p
  JOIN public.branches AS b ON (b.tenant_id, b.id) = (p.tenant_id, p.branch_id)
  JOIN public.brands AS br ON (br.tenant_id, br.id) = (b.tenant_id, b.brand_id)
  LEFT JOIN public.areas AS a ON (a.tenant_id, a.id) = (p.tenant_id, p.area_id)
  WHERE (p.tenant_id, p.id) = (NEW.tenant_id, NEW.point_id) AND p.archived_at IS NULL
    AND b.archived_at IS NULL AND br.archived_at IS NULL AND a.archived_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'round needs a live service point'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'rounds_live_point';
  END IF;
  IF (NEW.branch_id IS NOT NULL AND NEW.branch_id <> place.branch_id)
     OR (NEW.area_id IS NOT NULL AND NEW.area_id IS DISTINCT FROM place.area_id)
     OR (NEW.point_label IS NOT NULL AND NEW.point_label <> place.label) THEN
    RAISE EXCEPTION 'round place differs from its point'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'rounds_point_hierarchy';
  END IF;
  -- The guest API always sends the currency its guest confirmed: filling one in would record
  -- amounts in a currency nobody saw. Other writers may leave it to the branch.
  IF NEW.currency IS NULL AND current_user = 'qr_runtime' THEN
    RAISE EXCEPTION 'the guest API must send the currency its guest confirmed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'rounds_currency_confirmed';
  END IF;
  IF NEW.currency IS NOT NULL AND NEW.currency <> place.currency THEN
    RAISE EXCEPTION 'round currency % is not the branch currency %', NEW.currency, place.currency
      USING ERRCODE = 'check_violation', CONSTRAINT = 'rounds_confirmed_currency';
  END IF;
  NEW.branch_id := place.branch_id;
  NEW.area_id := place.area_id;
  NEW.point_label := place.label;
  NEW.currency := place.currency;
  SELECT mb.menu_id INTO bound
  FROM public.menu_bindings AS mb
  JOIN public.menus AS m ON (m.tenant_id, m.id) = (mb.tenant_id, mb.menu_id) AND m.archived_at IS NULL
  WHERE mb.tenant_id = NEW.tenant_id
    AND ((mb.scope_type = 'POINT' AND mb.scope_id = NEW.point_id)
      OR (mb.scope_type = 'AREA' AND mb.scope_id = place.area_id)
      OR (mb.scope_type = 'BRANCH' AND mb.scope_id = place.branch_id))
  ORDER BY CASE mb.scope_type WHEN 'POINT' THEN 0 WHEN 'AREA' THEN 1 ELSE 2 END
  LIMIT 1;
  IF NEW.menu_id IS DISTINCT FROM bound THEN
    RAISE EXCEPTION 'round menu is not the menu bound to its point'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'rounds_bound_menu';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER admission BEFORE INSERT ON rounds FOR EACH ROW EXECUTE FUNCTION round_admission();

-- Each line keeps what was sold: the name in the branch default locale, the menu price without
-- options (base_minor), the unit price with the selected options' deltas (unit_minor), the tax
-- rate and station of the product. The whole line is taxed at the product's rate; apportioning a
-- set menu across components of different rates is left to the fiscal stage (H).
-- unit_minor = base_minor + the deltas of its line_selections is not checked here: the order
-- writer writes both in one transaction and its tests check it.
CREATE TABLE lines (
  tenant_id uuid NOT NULL,
  round_id uuid NOT NULL,
  position integer NOT NULL CHECK (position >= 0),
  product_id text NOT NULL,
  name text NOT NULL CHECK (btrim(name) <> ''),
  base_minor integer NOT NULL CHECK (base_minor > 0),
  unit_minor integer NOT NULL CHECK (unit_minor > 0),
  tax_rate_bp integer NOT NULL CHECK (tax_rate_bp BETWEEN 0 AND 10000),
  station text NOT NULL CHECK (station ~ '^[A-Z][A-Z0-9_]{0,31}$'),
  quantity integer NOT NULL CHECK (quantity BETWEEN 1 AND 20),
  note text NOT NULL CHECK (char_length(note) <= 300),
  PRIMARY KEY (tenant_id, round_id, position),
  -- Deltas are never negative, so options can only add to the menu price.
  CONSTRAINT lines_unit_covers_base CHECK (unit_minor >= base_minor),
  FOREIGN KEY (tenant_id, round_id) REFERENCES rounds (tenant_id, id),
  FOREIGN KEY (tenant_id, product_id) REFERENCES products (tenant_id, id)
);
CREATE INDEX lines_product ON lines (tenant_id, product_id);
ALTER TABLE lines ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON lines USING (tenant_id = (SELECT current_tenant()));
-- A recorded line never changes, the owner's writes included (removing one breaks the round
-- total and its selections' foreign key). It also makes xmin the line's inserter, which
-- line_selection_admission relies on.
CREATE TRIGGER lines_immutable BEFORE UPDATE ON lines
  FOR EACH ROW EXECUTE FUNCTION reject_change();

-- The options sold with a line, copied at order time: names in the branch default locale, the
-- delta the menu charged and, for a set menu component, its product and station (kitchen and bar
-- routing, stage E). Renaming, repricing or archiving a choice later leaves these rows alone.
-- Positions follow the product's group order, then the group's choice order. The foreign keys
-- keep every id inside the line's tenant.
CREATE TABLE line_selections (
  tenant_id uuid NOT NULL,
  round_id uuid NOT NULL,
  line_position integer NOT NULL,
  -- Mirrors OPTION_LIMITS.maxSelectionsPerLine in @qr/domain.
  position integer NOT NULL CHECK (position BETWEEN 0 AND 19),
  group_id text NOT NULL,
  choice_id text NOT NULL,
  group_name text NOT NULL CHECK (btrim(group_name) <> ''),
  choice_name text NOT NULL CHECK (btrim(choice_name) <> ''),
  price_delta_minor integer NOT NULL CHECK (price_delta_minor >= 0),
  product_id text,
  station text CHECK (station ~ '^[A-Z][A-Z0-9_]{0,31}$'),
  PRIMARY KEY (tenant_id, round_id, line_position, position),
  -- A choice is selected at most once per line.
  CONSTRAINT line_selections_choice_once
    UNIQUE (tenant_id, round_id, line_position, group_id, choice_id),
  -- The station is the component product's, so both are present or both absent.
  CONSTRAINT line_selections_component CHECK ((product_id IS NULL) = (station IS NULL)),
  FOREIGN KEY (tenant_id, round_id, line_position) REFERENCES lines (tenant_id, round_id, position),
  FOREIGN KEY (tenant_id, group_id, choice_id) REFERENCES option_choices (tenant_id, group_id, id),
  FOREIGN KEY (tenant_id, product_id) REFERENCES products (tenant_id, id)
);
CREATE INDEX line_selections_choice ON line_selections (tenant_id, group_id, choice_id);
CREATE INDEX line_selections_product ON line_selections (tenant_id, product_id)
  WHERE product_id IS NOT NULL;
ALTER TABLE line_selections ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON line_selections USING (tenant_id = (SELECT current_tenant()));

-- Selections are written with their line, never added to a recorded line later. A new
-- selection's line must have been inserted by the current transaction: its row's xmin (the
-- transaction that last wrote it) is this transaction's id, and since lines cannot be updated
-- (lines_immutable above) the last writer is the inserter. xmin is 32 bits and repeats after
-- about four billion transactions, so the line's round must also carry this transaction's
-- timestamp (rounds.created_at defaults to now(), which qr_runtime cannot choose). A line
-- inserted inside a savepoint carries a subtransaction id and is refused; no writer uses
-- savepoints.
CREATE FUNCTION line_selection_admission() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog
AS $$
BEGIN
  PERFORM 1 FROM public.lines AS l
  JOIN public.rounds AS r ON (r.tenant_id, r.id) = (l.tenant_id, l.round_id)
  WHERE (l.tenant_id, l.round_id, l.position) = (NEW.tenant_id, NEW.round_id, NEW.line_position)
    AND l.xmin = pg_current_xact_id()::xid
    AND r.created_at = transaction_timestamp();
  IF NOT FOUND THEN
    RAISE EXCEPTION 'selections are written in the transaction of their line'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'line_selections_with_round';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER admission BEFORE INSERT ON line_selections
  FOR EACH ROW EXECUTE FUNCTION line_selection_admission();

-- At commit, every round touched by the transaction has at least one line and its total equals
-- the sum of its lines. Deferred, because a round is inserted before its lines; firing on lines
-- too means a line added to (or removed from) an existing round is checked as well.
CREATE FUNCTION round_total_matches_lines() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog
AS $$
DECLARE
  tenant uuid;
  round uuid;
  total bigint;
  line_count bigint;
  line_total bigint;
BEGIN
  IF TG_TABLE_NAME = 'rounds' THEN
    tenant := NEW.tenant_id;
    round := NEW.id;
  ELSIF TG_OP = 'DELETE' THEN
    tenant := OLD.tenant_id;
    round := OLD.round_id;
  ELSE
    tenant := NEW.tenant_id;
    round := NEW.round_id;
  END IF;
  SELECT r.total_minor INTO total FROM public.rounds AS r WHERE (r.tenant_id, r.id) = (tenant, round);
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  SELECT count(*), coalesce(sum(l.unit_minor::bigint * l.quantity), 0) INTO line_count, line_total
  FROM public.lines AS l WHERE (l.tenant_id, l.round_id) = (tenant, round);
  IF line_count = 0 OR line_total <> total THEN
    RAISE EXCEPTION 'round total % does not match the sum of its % lines (%)',
      total, line_count, line_total
      USING ERRCODE = 'check_violation', CONSTRAINT = 'rounds_total_matches_lines';
  END IF;
  RETURN NULL;
END
$$;
CREATE CONSTRAINT TRIGGER total_matches_lines AFTER INSERT OR UPDATE OF total_minor ON rounds
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION round_total_matches_lines();
CREATE CONSTRAINT TRIGGER total_matches_lines AFTER INSERT OR UPDATE OR DELETE ON lines
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION round_total_matches_lines();

-- Durable hand-off written in the same transaction as the change it reports. A consumer arrives
-- with stage E; until then rows are only written. Recording a round is not a kitchen release.
CREATE TABLE outbox (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  event_type text NOT NULL CHECK (event_type ~ '^[A-Z][A-Z_]{0,63}$'),
  round_id uuid,
  payload jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz CHECK (processed_at >= created_at),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  -- One row per event, however often the change that reports it is retried: a round has one
  -- ROUND_SUBMITTED but may have several LINE_VOIDED. Filled in by outbox_dedupe when a writer
  -- leaves it out: the event type and its round, else the event's own id.
  dedupe_key text NOT NULL CHECK (char_length(dedupe_key) BETWEEN 1 AND 200),
  PRIMARY KEY (tenant_id, id),
  CONSTRAINT outbox_dedupe UNIQUE (tenant_id, dedupe_key),
  -- Round events always name their round, and their payload names the same one.
  CHECK (
    event_type NOT LIKE 'ROUND\_%'
    OR (round_id IS NOT NULL AND (payload ->> 'roundId') IS NOT DISTINCT FROM round_id::text)
  ),
  FOREIGN KEY (tenant_id, round_id) REFERENCES rounds (tenant_id, id)
);
CREATE INDEX outbox_pending ON outbox (created_at) WHERE processed_at IS NULL;
CREATE INDEX outbox_round ON outbox (tenant_id, round_id) WHERE round_id IS NOT NULL;
ALTER TABLE outbox ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON outbox USING (tenant_id = (SELECT current_tenant()));

CREATE FUNCTION outbox_dedupe() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog
AS $$
BEGIN
  NEW.dedupe_key := coalesce(NEW.dedupe_key,
    NEW.event_type || ':' || coalesce(NEW.round_id::text, NEW.id::text));
  RETURN NEW;
END
$$;
CREATE TRIGGER dedupe BEFORE INSERT ON outbox FOR EACH ROW EXECUTE FUNCTION outbox_dedupe();

-- The ROUND_SUBMITTED event of every round, written by the database from the round row itself, so
-- no writer can forge its content (the total is the round's, which must match its lines at
-- commit). SECURITY DEFINER: the guest API has no right on outbox at all.
CREATE FUNCTION round_submitted_event() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $$
BEGIN
  INSERT INTO public.outbox (tenant_id, id, event_type, round_id, payload, dedupe_key)
  VALUES (NEW.tenant_id, gen_random_uuid(), 'ROUND_SUBMITTED', NEW.id, jsonb_build_object(
    'roundId', NEW.id, 'visitId', NEW.visit_id, 'pointId', NEW.point_id,
    'totalMinor', NEW.total_minor, 'state', NEW.state), 'ROUND_SUBMITTED:' || NEW.id);
  RETURN NULL;
END
$$;
CREATE TRIGGER submitted AFTER INSERT ON rounds FOR EACH ROW EXECUTE FUNCTION round_submitted_event();
