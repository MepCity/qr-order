-- Operations (stage E, docs/operasyon.md): stations and routing, tickets and their items, the
-- round state machine after the order, line voids and manual settlements, service calls, stock
-- stops and the per-branch change feed. This file holds the tables and the rules every writer is
-- bound by (triggers); the functions staff and guests call are in 0010_operations_api.sql.
--
-- Who writes what:
--   - rounds change state only through the transition functions of 0010 (owned by qr_owner,
--     SECURITY DEFINER) and the database itself (automatic acceptance, completion). qr_runtime and
--     qr_staff have no UPDATE on rounds.
--   - tickets, ticket_items, line_voids, round_settlements, service_calls, stations,
--     station_routes and branch_stock_outs: no login role has any write grant; the functions of
--     0010 write them. qr_staff reads none of them directly (the read models of 0010 do).
--   - branch_feed and its heads: written only by triggers owned by qr_directory, which also fire
--     for the cleanup job (no tenant context).
--
-- Lock order, for every transaction that takes more than one of these locks: visit, then the
-- hierarchy (0004_ordering.sql), then the round, then its tickets (by id), then their items;
-- service calls after their visit; a ticket release holds the routes it resolves FOR SHARE and a
-- route write its station FOR SHARE (routes before stations). The feed head is locked last of
-- all, by a deferred trigger at commit (feed_assign), which also numbers the new rounds of the
-- branch under that lock; a deferred trigger that runs after it may only touch rows of its own
-- transaction.

-- ---------------------------------------------------------------------------------------------
-- Small shared rules

-- Mirrors ROUND_TRANSITIONS in @qr/domain (a schema test compares the two for every pair).
CREATE FUNCTION round_transition_allowed(from_state text, to_state text) RETURNS boolean
LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path = pg_catalog
AS $$
  SELECT coalesce(CASE from_state
    WHEN 'AWAITING_STAFF' THEN to_state IN ('ACCEPTED', 'REJECTED', 'WITHDRAWN')
    WHEN 'AWAITING_ROOM_APPROVAL' THEN to_state IN ('ACCEPTED', 'REJECTED', 'WITHDRAWN')
    WHEN 'AWAITING_PAYMENT' THEN to_state IN ('ACCEPTED', 'REJECTED', 'WITHDRAWN')
    WHEN 'ACCEPTED' THEN to_state IN ('COMPLETED', 'CANCELLED')
  END, false)
$$;

-- Mirrors TICKET_TRANSITIONS in @qr/domain. Back by one step only from READY and IN_PROGRESS.
CREATE FUNCTION ticket_transition_allowed(from_state text, to_state text) RETURNS boolean
LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path = pg_catalog
AS $$
  SELECT coalesce(CASE from_state
    WHEN 'NEW' THEN to_state IN ('IN_PROGRESS', 'CANCELLED')
    WHEN 'IN_PROGRESS' THEN to_state IN ('READY', 'NEW', 'CANCELLED')
    WHEN 'READY' THEN to_state IN ('SERVED', 'IN_PROGRESS', 'CANCELLED')
  END, false)
$$;

-- Mirrors CALL_TRANSITIONS in @qr/domain. OPEN → DONE: staff skip the acknowledgement, and a
-- closing visit closes its calls.
CREATE FUNCTION call_transition_allowed(from_state text, to_state text) RETURNS boolean
LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path = pg_catalog
AS $$
  SELECT coalesce(CASE from_state
    WHEN 'OPEN' THEN to_state IN ('ACKNOWLEDGED', 'DONE', 'WITHDRAWN')
    WHEN 'ACKNOWLEDGED' THEN to_state = 'DONE'
  END, false)
$$;

-- The status a guest sees (mirrors guestRoundStatus in @qr/domain): while waiting PENDING; ended
-- rounds their end; an accepted round the stage of its slowest ticket that is not cancelled.
CREATE FUNCTION guest_round_status(round_state text, ticket_states text[]) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path = pg_catalog
AS $$
  SELECT CASE
    WHEN round_state IN ('AWAITING_STAFF', 'AWAITING_ROOM_APPROVAL', 'AWAITING_PAYMENT')
      THEN 'PENDING'
    WHEN round_state IN ('REJECTED', 'CANCELLED', 'WITHDRAWN') THEN round_state
    WHEN round_state IN ('ACCEPTED', 'COMPLETED') THEN coalesce(
      (SELECT CASE min(CASE s WHEN 'NEW' THEN 0 WHEN 'IN_PROGRESS' THEN 1 WHEN 'READY' THEN 2
                              WHEN 'SERVED' THEN 3 END)
                WHEN 0 THEN 'RECEIVED' WHEN 1 THEN 'PREPARING' WHEN 2 THEN 'READY'
                WHEN 3 THEN 'SERVED' END
       FROM unnest(ticket_states) AS s WHERE s <> 'CANCELLED'),
      CASE round_state WHEN 'COMPLETED' THEN 'SERVED' ELSE 'RECEIVED' END)
  END
$$;

-- The business day an instant belongs to at a branch: days turn at 05:00 local time, so a night's
-- service keeps one day (mirrors OPERATION_LIMITS.businessDayStartHour in @qr/domain).
CREATE FUNCTION business_day(at timestamptz, time_zone text) RETURNS date
LANGUAGE sql STABLE PARALLEL SAFE SET search_path = pg_catalog
AS $$ SELECT ((at AT TIME ZONE time_zone) - interval '5 hours')::date $$;

-- ---------------------------------------------------------------------------------------------
-- Stations and routing

-- A preparation point of one branch (kitchen, bar, room service kitchen). Archived, not deleted:
-- tickets keep pointing at it.
CREATE TABLE stations (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  branch_id uuid NOT NULL,
  name text NOT NULL CONSTRAINT stations_name_text
    CHECK (btrim(name) = name AND char_length(name) BETWEEN 1 AND 60),
  position integer NOT NULL DEFAULT 0 CONSTRAINT stations_position
    CHECK (position BETWEEN 0 AND 999),
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz CHECK (archived_at >= created_at),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, branch_id, id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES branches (tenant_id, id)
);
CREATE UNIQUE INDEX stations_name ON stations (tenant_id, branch_id, lower(name))
  WHERE archived_at IS NULL;
CREATE TRIGGER touch BEFORE UPDATE ON stations FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
CREATE TRIGGER version BEFORE INSERT OR UPDATE ON stations
  FOR EACH ROW EXECUTE FUNCTION next_row_version();
ALTER TABLE stations ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON stations USING (tenant_id = (SELECT current_tenant()));

-- Routing key (lines.station, line_selections.station: what the product says, e.g. BAR) to the
-- station of a branch, optionally for one area. The most specific route wins: area and key, then
-- key, then area, then the branch default (area and key both NULL), which every branch has and
-- keeps (station_routes_default), so no ticket is ever left without a screen.
CREATE TABLE station_routes (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  branch_id uuid NOT NULL,
  area_id uuid,
  routing_key text CONSTRAINT station_routes_routing_key
    CHECK (routing_key ~ '^[A-Z][A-Z0-9_]{0,31}$'),
  station_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  CONSTRAINT station_routes_once UNIQUE NULLS NOT DISTINCT (tenant_id, branch_id, area_id, routing_key),
  FOREIGN KEY (tenant_id, branch_id, area_id) REFERENCES areas (tenant_id, branch_id, id),
  FOREIGN KEY (tenant_id, branch_id, station_id) REFERENCES stations (tenant_id, branch_id, id)
);
CREATE INDEX station_routes_station ON station_routes (tenant_id, station_id);
ALTER TABLE station_routes ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON station_routes USING (tenant_id = (SELECT current_tenant()));

-- A route points at a live station, and the branch default route is never removed.
CREATE FUNCTION station_routes_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.area_id IS NULL AND OLD.routing_key IS NULL THEN
      RAISE EXCEPTION 'the default route of a branch cannot be removed'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'station_routes_default';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' AND (NEW.branch_id, NEW.area_id, NEW.routing_key)
      IS DISTINCT FROM (OLD.branch_id, OLD.area_id, OLD.routing_key) THEN
    RAISE EXCEPTION 'a route changes its station only'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'station_routes_fixed';
  END IF;
  PERFORM 1 FROM public.stations AS s
  WHERE (s.tenant_id, s.id) = (NEW.tenant_id, NEW.station_id) AND s.archived_at IS NULL
  FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'a route needs a live station'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'station_routes_live_station';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER guard BEFORE INSERT OR UPDATE OR DELETE ON station_routes
  FOR EACH ROW EXECUTE FUNCTION station_routes_guard();

-- A station is archived only when no route points at it and no live ticket waits on it; it keeps
-- its branch. The route guard above holds the station FOR SHARE, so a route being added and the
-- archive cannot both succeed.
CREATE FUNCTION stations_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog
AS $$
BEGIN
  IF NEW.branch_id IS DISTINCT FROM OLD.branch_id THEN
    RAISE EXCEPTION 'a station keeps its branch'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'stations_branch_fixed';
  END IF;
  IF OLD.archived_at IS NULL AND NEW.archived_at IS NOT NULL THEN
    IF EXISTS (SELECT 1 FROM public.station_routes AS r
               WHERE (r.tenant_id, r.station_id) = (NEW.tenant_id, NEW.id)) THEN
      RAISE EXCEPTION 'a routed station cannot be archived'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'stations_routed';
    END IF;
    IF EXISTS (SELECT 1 FROM public.tickets AS t
               WHERE (t.tenant_id, t.branch_id, t.station_id) = (NEW.tenant_id, NEW.branch_id, NEW.id)
                 AND t.state IN ('NEW', 'IN_PROGRESS', 'READY')) THEN
      RAISE EXCEPTION 'a station with live tickets cannot be archived'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'stations_busy';
    END IF;
  END IF;
  RETURN NEW;
END
$$;

-- Every new branch gets its default station and route. SECURITY DEFINER: the staff role that
-- creates the branch (structure.write) has no right on stations.
CREATE FUNCTION branches_default_station() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $$
DECLARE
  station uuid := gen_random_uuid();
BEGIN
  INSERT INTO public.stations (tenant_id, id, branch_id, name, position)
  VALUES (NEW.tenant_id, station, NEW.id, 'Mutfak', 0);
  INSERT INTO public.station_routes (tenant_id, id, branch_id, station_id)
  VALUES (NEW.tenant_id, gen_random_uuid(), NEW.id, station);
  RETURN NULL;
END
$$;
CREATE TRIGGER default_station AFTER INSERT ON branches
  FOR EACH ROW EXECUTE FUNCTION branches_default_station();

-- The station a routing key goes to at a branch and area (see station_routes). The route used
-- is held FOR SHARE until commit: a route being removed or moved meanwhile either waits for the
-- release or, once committed, is skipped here (the next route matches), so a ticket never lands
-- on a station that was archived after its last route went (stations_guard).
CREATE FUNCTION route_station(tenant uuid, branch uuid, area uuid, key text) RETURNS uuid
LANGUAGE sql VOLATILE SET search_path = pg_catalog
AS $$
  SELECT r.station_id FROM public.station_routes AS r
  WHERE r.tenant_id = tenant AND r.branch_id = branch
    AND (r.area_id = area OR r.area_id IS NULL) AND (r.routing_key = key OR r.routing_key IS NULL)
  ORDER BY r.routing_key IS NULL, r.area_id IS NULL
  LIMIT 1
  FOR SHARE
$$;

-- ---------------------------------------------------------------------------------------------
-- Round numbers and the round state machine

-- The business day of a new round, after round_admission filled in its branch (trigger names run
-- in alphabetical order: admission, business_day, initial_state). Its short number is not given
-- here but at commit, under the branch's feed head lock that already queues the commits of a
-- branch (feed_assign): holding a counter row from the insert to the commit would queue every
-- order of the branch for the whole order transaction. A row is never seen by another
-- transaction without its number. SECURITY DEFINER: the guest API may not call business_day.
CREATE FUNCTION round_business_day() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $$
BEGIN
  NEW.business_day := public.business_day(now(), (SELECT b.time_zone FROM public.branches AS b
    WHERE (b.tenant_id, b.id) = (NEW.tenant_id, NEW.branch_id)));
  NEW.number := NULL;
  RETURN NEW;
END
$$;
CREATE TRIGGER business_day BEFORE INSERT ON rounds
  FOR EACH ROW EXECUTE FUNCTION round_business_day();
-- The rounds feed_assign still has to number (its own transaction's only).
CREATE INDEX rounds_unnumbered ON rounds (tenant_id, branch_id) WHERE number IS NULL;

-- Numbering at commit is not a change of the round: no new version (nobody saw the row before).
CREATE TRIGGER version BEFORE INSERT ON rounds FOR EACH ROW EXECUTE FUNCTION next_row_version();
CREATE TRIGGER version_update BEFORE UPDATE ON rounds
  FOR EACH ROW WHEN (OLD.number IS NOT DISTINCT FROM NEW.number)
  EXECUTE FUNCTION next_row_version();

-- After insert a round changes only its state, the stamps of that transition and its version,
-- and once its number (feed_assign). Everything else is what the guest ordered and stays as it
-- was, the owner's writes included.
CREATE FUNCTION round_transition() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog
AS $$
DECLARE
  stamps constant text[] := ARRAY['state', 'accepted_at', 'accepted_by', 'approval_ref',
    'completed_at', 'ended_at', 'ended_by', 'end_reason', 'end_reason_code'];
  free text[] := ARRAY['version'];
BEGIN
  IF OLD.number IS NULL AND NEW.number IS NOT NULL AND NEW.state = OLD.state THEN
    free := free || 'number'::text;
  END IF;
  IF NEW.state IS DISTINCT FROM OLD.state THEN
    IF NOT public.round_transition_allowed(OLD.state, NEW.state) THEN
      RAISE EXCEPTION 'a round cannot go from % to %', OLD.state, NEW.state
        USING ERRCODE = 'check_violation', CONSTRAINT = 'rounds_transition';
    END IF;
    free := free || stamps;
  END IF;
  IF to_jsonb(NEW) - free IS DISTINCT FROM to_jsonb(OLD) - free THEN
    RAISE EXCEPTION 'a recorded round changes only its state'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'rounds_immutable';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER transition BEFORE UPDATE ON rounds
  FOR EACH ROW EXECUTE FUNCTION round_transition();

-- ---------------------------------------------------------------------------------------------
-- Tickets

CREATE TABLE tickets (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  round_id uuid NOT NULL,
  station_id uuid NOT NULL,
  -- Copied from the round, so boards read tickets without the round.
  branch_id uuid NOT NULL,
  visit_id uuid NOT NULL,
  point_id uuid NOT NULL,
  -- Mirrors TICKET_STATES in @qr/domain.
  state text NOT NULL DEFAULT 'NEW' CONSTRAINT tickets_state
    CHECK (state IN ('NEW', 'IN_PROGRESS', 'READY', 'SERVED', 'CANCELLED')),
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  -- When preparation first started. A step back to NEW clears started_at, never this: it decides
  -- who may still void the ticket (operations_void_items).
  first_started_at timestamptz,
  ready_at timestamptz,
  served_at timestamptz,
  cancelled_at timestamptz,
  cancelled_by uuid,
  cancel_reason text CHECK (btrim(cancel_reason) <> '' AND char_length(cancel_reason) <= 200),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  CONSTRAINT tickets_one_per_station UNIQUE (tenant_id, round_id, station_id),
  CONSTRAINT tickets_stamps CHECK (
    (started_at IS NOT NULL) = (state IN ('IN_PROGRESS', 'READY', 'SERVED')
      OR (state = 'CANCELLED' AND started_at IS NOT NULL))
    AND (started_at IS NULL OR first_started_at IS NOT NULL)
    AND (ready_at IS NOT NULL) = (state IN ('READY', 'SERVED')
      OR (state = 'CANCELLED' AND ready_at IS NOT NULL))
    AND (served_at IS NOT NULL) = (state = 'SERVED')
    AND (cancelled_at IS NOT NULL) = (state = 'CANCELLED')
    AND (cancel_reason IS NOT NULL) = (state = 'CANCELLED')
    AND (cancelled_by IS NULL OR state = 'CANCELLED')),
  FOREIGN KEY (tenant_id, round_id) REFERENCES rounds (tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id, station_id) REFERENCES stations (tenant_id, branch_id, id),
  FOREIGN KEY (tenant_id, visit_id, point_id) REFERENCES visits (tenant_id, id, point_id)
);
-- Station board and pass: the live tickets of a branch.
CREATE INDEX tickets_live ON tickets (tenant_id, branch_id, station_id, created_at)
  WHERE state IN ('NEW', 'IN_PROGRESS', 'READY');
-- Visit busy check and the bill view.
CREATE INDEX tickets_visit ON tickets (tenant_id, visit_id);
CREATE INDEX tickets_station ON tickets (tenant_id, station_id);
CREATE TRIGGER touch BEFORE UPDATE ON tickets FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
CREATE TRIGGER version BEFORE INSERT OR UPDATE ON tickets
  FOR EACH ROW EXECUTE FUNCTION next_row_version();
ALTER TABLE tickets ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON tickets USING (tenant_id = (SELECT current_tenant()));

CREATE TRIGGER guard BEFORE UPDATE ON stations FOR EACH ROW EXECUTE FUNCTION stations_guard();

-- A ticket keeps its round, station and place; its state moves along TICKET_TRANSITIONS. The
-- first start is kept whatever a writer sends: set once, never cleared or moved.
CREATE FUNCTION ticket_transition() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog
AS $$
BEGIN
  NEW.first_started_at := coalesce(OLD.first_started_at, NEW.started_at);
  IF (NEW.round_id, NEW.station_id, NEW.branch_id, NEW.visit_id, NEW.point_id, NEW.created_at)
      IS DISTINCT FROM
     (OLD.round_id, OLD.station_id, OLD.branch_id, OLD.visit_id, OLD.point_id, OLD.created_at) THEN
    RAISE EXCEPTION 'a ticket keeps its round and station'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'tickets_immutable';
  END IF;
  IF NEW.state IS DISTINCT FROM OLD.state
     AND NOT public.ticket_transition_allowed(OLD.state, NEW.state) THEN
    RAISE EXCEPTION 'a ticket cannot go from % to %', OLD.state, NEW.state
      USING ERRCODE = 'check_violation', CONSTRAINT = 'tickets_transition';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER transition BEFORE UPDATE ON tickets
  FOR EACH ROW EXECUTE FUNCTION ticket_transition();

-- What one ticket prepares: a line (selection_position NULL) or a set menu component that its
-- station is not the line's (a component on the line's own station is shown with the line). An
-- item belongs to one ticket; no foreign key to lines, which the round total check guards.
CREATE TABLE ticket_items (
  tenant_id uuid NOT NULL,
  ticket_id uuid NOT NULL,
  item_no integer NOT NULL CHECK (item_no > 0),
  round_id uuid NOT NULL,
  line_position integer NOT NULL CHECK (line_position >= 0),
  selection_position integer CHECK (selection_position >= 0),
  quantity integer NOT NULL CHECK (quantity BETWEEN 1 AND 20),
  -- Mirrors TICKET_ITEM_STATUSES in @qr/domain.
  status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'VOIDED')),
  voided_at timestamptz,
  voided_by uuid,
  void_reason text CHECK (btrim(void_reason) <> '' AND char_length(void_reason) <= 200),
  PRIMARY KEY (tenant_id, ticket_id, item_no),
  CONSTRAINT ticket_items_once
    UNIQUE NULLS NOT DISTINCT (tenant_id, round_id, line_position, selection_position),
  CONSTRAINT ticket_items_void CHECK ((status = 'VOIDED') = (voided_at IS NOT NULL)
    AND (status = 'VOIDED') = (void_reason IS NOT NULL) AND (voided_by IS NULL OR status = 'VOIDED')),
  FOREIGN KEY (tenant_id, ticket_id) REFERENCES tickets (tenant_id, id),
  FOREIGN KEY (tenant_id, round_id) REFERENCES rounds (tenant_id, id)
);
ALTER TABLE ticket_items ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON ticket_items USING (tenant_id = (SELECT current_tenant()));

-- An item changes only once: ACTIVE to VOIDED, with its stamps.
CREATE FUNCTION ticket_items_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog
AS $$
BEGIN
  IF OLD.status <> 'ACTIVE' OR NEW.status <> 'VOIDED'
     OR (NEW.ticket_id, NEW.item_no, NEW.round_id, NEW.line_position, NEW.selection_position,
         NEW.quantity)
        IS DISTINCT FROM (OLD.ticket_id, OLD.item_no, OLD.round_id, OLD.line_position,
         OLD.selection_position, OLD.quantity) THEN
    RAISE EXCEPTION 'a ticket item is only ever voided'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'ticket_items_immutable';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER guard BEFORE UPDATE ON ticket_items
  FOR EACH ROW EXECUTE FUNCTION ticket_items_guard();

-- ---------------------------------------------------------------------------------------------
-- Money: line voids and manual settlements. Nothing here stores what is owed; round_due and
-- visit_due (below) compute it.

-- A voided line: all of its items on every station stop, and its amount leaves what is owed.
-- Append-only; one void per line (no partial quantities in stage E).
CREATE TABLE line_voids (
  tenant_id uuid NOT NULL,
  round_id uuid NOT NULL,
  line_position integer NOT NULL CHECK (line_position >= 0),
  amount_minor bigint NOT NULL CHECK (amount_minor > 0),
  reason text NOT NULL CHECK (btrim(reason) <> '' AND char_length(reason) <= 200),
  voided_by uuid,
  voided_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT line_voids_once PRIMARY KEY (tenant_id, round_id, line_position),
  FOREIGN KEY (tenant_id, round_id) REFERENCES rounds (tenant_id, id)
);
ALTER TABLE line_voids ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON line_voids USING (tenant_id = (SELECT current_tenant()));
CREATE TRIGGER append_only BEFORE UPDATE OR DELETE ON line_voids
  FOR EACH ROW EXECUTE FUNCTION reject_change();

-- Money collected for a round (docs/tahsilat.md "Kavramlar"), one row per collection, several
-- per round; append-only.
--   - MANUAL: a staff member's record that the round was paid outside the system, "collected at
--     the till" (record_manual_settlement, 0010), with a method that cannot be mistaken for an
--     online capture (CARD_TERMINAL is the venue's own card reader). Partial since stage G: at
--     most what the round may still be paid (round_payable).
--   - PROVIDER: the share of a verified online payment the payments service distributed to the
--     round (method ONLINE, payment_id; 0012_payments_api.sql). Written only in a session of
--     qr_payments (round_settlements_provider_guard); the foreign key to ledger.payments is added
--     in 0011_payments.sql, where that table is created.
-- after_close: recorded after the visit closed (a late payment, flagged for the report).
-- business_day: the business day of the collection at the round's branch (05:00 rule); for a
-- provider capture the capture instant's (the payments service passes it).
CREATE TABLE round_settlements (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  round_id uuid NOT NULL,
  visit_id uuid NOT NULL,
  -- Mirrors SETTLEMENT_METHODS in @qr/domain, and ONLINE for the provider's share.
  method text NOT NULL CONSTRAINT round_settlements_method
    CHECK (method IN ('CASH', 'CARD_TERMINAL', 'OTHER', 'ONLINE')),
  amount_minor bigint NOT NULL CHECK (amount_minor > 0),
  reference text CHECK (btrim(reference) <> '' AND char_length(reference) <= 64),
  source text NOT NULL DEFAULT 'MANUAL' CHECK (source IN ('MANUAL', 'PROVIDER')),
  payment_id uuid,
  after_close boolean NOT NULL DEFAULT false,
  recorded_by uuid,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  business_day date NOT NULL,
  PRIMARY KEY (tenant_id, id),
  -- A provider share names its payment and no person; a manual record names its person.
  CONSTRAINT round_settlements_source CHECK (
    (source = 'PROVIDER') = (payment_id IS NOT NULL)
    AND (source = 'PROVIDER') = (method = 'ONLINE')
    AND (source = 'MANUAL') = (recorded_by IS NOT NULL)),
  -- A payment pays a round at most once (one distribution per capture).
  CONSTRAINT round_settlements_per_payment UNIQUE (tenant_id, payment_id, round_id),
  -- The round is one of the row's visit (rounds_in_visit): a collection can never name a round
  -- of another visit.
  CONSTRAINT round_settlements_in_visit FOREIGN KEY (tenant_id, visit_id, round_id)
    REFERENCES rounds (tenant_id, visit_id, id),
  FOREIGN KEY (tenant_id, visit_id) REFERENCES visits (tenant_id, id)
);
CREATE INDEX round_settlements_round ON round_settlements (tenant_id, round_id);
CREATE INDEX round_settlements_visit ON round_settlements (tenant_id, visit_id);
-- The day-end report (0012_payments_api.sql): one branch's collections of one business day.
CREATE INDEX round_settlements_day ON round_settlements (tenant_id, business_day);
ALTER TABLE round_settlements ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON round_settlements USING (tenant_id = (SELECT current_tenant()));
CREATE TRIGGER append_only BEFORE UPDATE OR DELETE ON round_settlements
  FOR EACH ROW EXECUTE FUNCTION reject_change();

-- The business day of a manual record, and the rule that only the payments service writes a
-- provider share. SECURITY DEFINER: the business day comes from the branch.
CREATE FUNCTION round_settlements_insert() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $$
BEGIN
  IF NEW.source = 'PROVIDER' AND session_user <> 'qr_payments' THEN
    RAISE EXCEPTION 'only the payments service records a provider share'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'round_settlements_provider_guard';
  END IF;
  IF NEW.business_day IS NULL THEN
    NEW.business_day := public.business_day(NEW.recorded_at, (
      SELECT b.time_zone FROM public.rounds AS r
      JOIN public.branches AS b ON (b.tenant_id, b.id) = (r.tenant_id, r.branch_id)
      WHERE (r.tenant_id, r.id) = (NEW.tenant_id, NEW.round_id)));
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER insert_rules BEFORE INSERT ON round_settlements
  FOR EACH ROW EXECUTE FUNCTION round_settlements_insert();

-- What an accepted round is worth: its lines less their voids (nothing before acceptance).
-- Invoker functions: row-level security of the caller limits them to its tenant.
CREATE FUNCTION round_value(round uuid) RETURNS bigint
LANGUAGE sql STABLE SET search_path = pg_catalog
AS $$
  SELECT CASE WHEN r.state IN ('ACCEPTED', 'COMPLETED', 'CANCELLED')
           THEN r.total_minor - coalesce((SELECT sum(v.amount_minor) FROM public.line_voids AS v
             WHERE (v.tenant_id, v.round_id) = (r.tenant_id, r.id)), 0)
           ELSE 0 END
  FROM public.rounds AS r WHERE r.id = round
$$;

-- What a round still owes at the till: its value less what was settled. Negative when a settled
-- round was voided afterwards (a refund is owed). A room charge owes nothing here: once approved
-- it is owed to the hotel folio (round_room_charge, stage H), never collected at the till.
-- Stage G adds the refunds back (0011_payments.sql replaces this definition).
CREATE FUNCTION round_due(round uuid) RETURNS bigint
LANGUAGE sql STABLE SET search_path = pg_catalog
AS $$
  SELECT CASE WHEN r.payment_method = 'ROOM_CHARGE' THEN 0
           ELSE public.round_value(r.id) END
       - coalesce((SELECT sum(s.amount_minor) FROM public.round_settlements AS s
           WHERE (s.tenant_id, s.round_id) = (r.tenant_id, r.id)), 0)
  FROM public.rounds AS r WHERE r.id = round
$$;

-- What a round posts to the room: the value of an approved room charge, else 0.
CREATE FUNCTION round_room_charge(round uuid) RETURNS bigint
LANGUAGE sql STABLE SET search_path = pg_catalog
AS $$
  SELECT CASE WHEN r.payment_method = 'ROOM_CHARGE' THEN public.round_value(r.id) ELSE 0 END
  FROM public.rounds AS r WHERE r.id = round
$$;

CREATE FUNCTION visit_due(visit uuid) RETURNS bigint
LANGUAGE sql STABLE SET search_path = pg_catalog
AS $$
  SELECT coalesce(sum(public.round_due(r.id)), 0)::bigint
  FROM public.rounds AS r WHERE r.visit_id = visit
$$;

CREATE FUNCTION visit_room_charge(visit uuid) RETURNS bigint
LANGUAGE sql STABLE SET search_path = pg_catalog
AS $$
  SELECT coalesce(sum(public.round_room_charge(r.id)), 0)::bigint
  FROM public.rounds AS r WHERE r.visit_id = visit
$$;

-- What counts against the visit spend limit (ordering.spendLimitMinor): every round still alive
-- or done, less its voids; rejected, withdrawn and cancelled rounds count nothing. NULL for a
-- visit the caller cannot see.
CREATE FUNCTION visit_spend(visit uuid) RETURNS bigint
LANGUAGE sql STABLE SET search_path = pg_catalog
AS $$
  SELECT CASE WHEN EXISTS (SELECT 1 FROM public.visits AS x WHERE x.id = visit) THEN
    (SELECT coalesce(sum(r.total_minor - coalesce((SELECT sum(v.amount_minor)
              FROM public.line_voids AS v
              WHERE (v.tenant_id, v.round_id) = (r.tenant_id, r.id)), 0)), 0)::bigint
     FROM public.rounds AS r
     WHERE r.visit_id = visit AND r.state NOT IN ('REJECTED', 'WITHDRAWN', 'CANCELLED'))
  END
$$;

-- ---------------------------------------------------------------------------------------------
-- Service calls

CREATE TABLE service_calls (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  visit_id uuid NOT NULL,
  -- The session that called; NULL once the cleanup job deleted that expired session.
  guest_id uuid,
  branch_id uuid NOT NULL,
  point_id uuid NOT NULL,
  -- Mirrors CALL_KINDS and CALL_STATES in @qr/domain.
  kind text NOT NULL CHECK (kind IN ('WAITER', 'BILL')),
  state text NOT NULL DEFAULT 'OPEN' CONSTRAINT service_calls_state
    CHECK (state IN ('OPEN', 'ACKNOWLEDGED', 'DONE', 'WITHDRAWN')),
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  acknowledged_at timestamptz,
  acknowledged_by uuid,
  done_at timestamptz,
  -- NULL when the visit closing closed the call.
  done_by uuid,
  withdrawn_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  CONSTRAINT service_calls_stamps CHECK (
    (done_at IS NOT NULL) = (state = 'DONE')
    AND (withdrawn_at IS NOT NULL) = (state = 'WITHDRAWN')
    AND (acknowledged_at IS NOT NULL OR state <> 'ACKNOWLEDGED')
    AND (acknowledged_by IS NULL OR acknowledged_at IS NOT NULL)
    AND (done_by IS NULL OR done_at IS NOT NULL)),
  FOREIGN KEY (tenant_id, visit_id, point_id) REFERENCES visits (tenant_id, id, point_id),
  FOREIGN KEY (tenant_id, visit_id, guest_id) REFERENCES guests (tenant_id, visit_id, id)
    ON DELETE SET NULL (guest_id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES branches (tenant_id, id)
);
-- One open call of each kind per visit: a second press returns the first.
CREATE UNIQUE INDEX service_calls_one_open ON service_calls (tenant_id, visit_id, kind)
  WHERE state IN ('OPEN', 'ACKNOWLEDGED');
CREATE INDEX service_calls_open ON service_calls (tenant_id, branch_id, created_at)
  WHERE state IN ('OPEN', 'ACKNOWLEDGED');
CREATE INDEX service_calls_visit ON service_calls (tenant_id, visit_id);
CREATE TRIGGER touch BEFORE UPDATE ON service_calls
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
CREATE TRIGGER version BEFORE INSERT OR UPDATE ON service_calls
  FOR EACH ROW EXECUTE FUNCTION next_row_version();
ALTER TABLE service_calls ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON service_calls USING (tenant_id = (SELECT current_tenant()));

CREATE FUNCTION service_call_transition() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog
AS $$
BEGIN
  IF NEW.state IS DISTINCT FROM OLD.state
     AND NOT public.call_transition_allowed(OLD.state, NEW.state) THEN
    RAISE EXCEPTION 'a call cannot go from % to %', OLD.state, NEW.state
      USING ERRCODE = 'check_violation', CONSTRAINT = 'service_calls_transition';
  END IF;
  IF (NEW.visit_id, NEW.branch_id, NEW.point_id, NEW.kind, NEW.created_at)
      IS DISTINCT FROM (OLD.visit_id, OLD.branch_id, OLD.point_id, OLD.kind, OLD.created_at)
     OR (NEW.guest_id IS DISTINCT FROM OLD.guest_id AND NEW.guest_id IS NOT NULL) THEN
    RAISE EXCEPTION 'a call keeps its visit and kind'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'service_calls_immutable';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER transition BEFORE UPDATE ON service_calls
  FOR EACH ROW EXECUTE FUNCTION service_call_transition();

-- ---------------------------------------------------------------------------------------------
-- Stock stops: a product not sold at one branch until `until` (NULL: until cleared). Menu item
-- availability stays per menu; a stop here does not stop a branch sharing the menu.

CREATE TABLE branch_stock_outs (
  tenant_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  product_id text NOT NULL,
  until timestamptz,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, branch_id, product_id),
  CHECK (until > created_at),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES branches (tenant_id, id),
  FOREIGN KEY (tenant_id, product_id) REFERENCES products (tenant_id, id)
);
CREATE TRIGGER touch BEFORE UPDATE ON branch_stock_outs
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
ALTER TABLE branch_stock_outs ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON branch_stock_outs USING (tenant_id = (SELECT current_tenant()));

-- The guest order path refuses a stopped product, as a line or as a set menu component. DETAIL
-- carries the line position, which the guest API turns into ITEM_UNAVAILABLE at that index.
-- Runs with the writer's rights (qr_runtime reads branch_stock_outs).
CREATE FUNCTION lines_stock_check() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog
AS $$
DECLARE
  line integer;
BEGIN
  IF TG_TABLE_NAME = 'lines' THEN
    line := NEW.position;
  ELSE
    line := NEW.line_position;
    IF NEW.product_id IS NULL THEN
      RETURN NEW;
    END IF;
  END IF;
  PERFORM 1 FROM public.branch_stock_outs AS s
  JOIN public.rounds AS r ON (r.tenant_id, r.branch_id) = (s.tenant_id, s.branch_id)
  WHERE (r.tenant_id, r.id) = (NEW.tenant_id, NEW.round_id) AND s.product_id = NEW.product_id
    AND (s.until IS NULL OR s.until > now());
  IF FOUND THEN
    RAISE EXCEPTION 'product % is stopped at this branch', NEW.product_id
      USING ERRCODE = 'check_violation', CONSTRAINT = TG_TABLE_NAME || '_stocked_out',
        DETAIL = line::text;
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER stock_check BEFORE INSERT ON lines
  FOR EACH ROW EXECUTE FUNCTION lines_stock_check();
CREATE TRIGGER stock_check BEFORE INSERT ON line_selections
  FOR EACH ROW EXECUTE FUNCTION lines_stock_check();

-- ---------------------------------------------------------------------------------------------
-- Visits: version, close effects and the busy rule

-- A visit's version moves when it opens or closes, not with guest activity, so an If-Match
-- taken from the bill view survives the guest ordering meanwhile.
CREATE FUNCTION visits_version() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.version := 1;
  ELSIF NEW.closed_at IS DISTINCT FROM OLD.closed_at THEN
    NEW.version := OLD.version + 1;
  ELSE
    NEW.version := OLD.version;
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER version BEFORE INSERT OR UPDATE ON visits
  FOR EACH ROW EXECUTE FUNCTION visits_version();

-- ---------------------------------------------------------------------------------------------
-- Ticket release, completion and the outbox

-- The tickets of an accepted round: each line goes to the station its routing key resolves to
-- at the round's branch and area; a set menu component gets its own item only when it resolves
-- to another station than its line. One ticket per round and station (tickets_one_per_station).
-- A round released before its lines exist would yield no ticket and never complete: refused.
CREATE FUNCTION round_release_tickets(tenant uuid, round uuid) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog
AS $$
DECLARE
  r public.rounds%ROWTYPE;
BEGIN
  SELECT * INTO r FROM public.rounds AS x WHERE (x.tenant_id, x.id) = (tenant, round);
  WITH line_routes AS (
    SELECT l.position, l.quantity, public.route_station(r.tenant_id, r.branch_id, r.area_id,
      l.station) AS station_id
    FROM public.lines AS l WHERE (l.tenant_id, l.round_id) = (r.tenant_id, r.id)
  ), items AS (
    SELECT lr.position AS line_position, NULL::integer AS selection_position, lr.quantity,
           lr.station_id
    FROM line_routes AS lr
    UNION ALL
    SELECT c.line_position, c.position, c.quantity, c.station_id
    FROM (
      SELECT s.line_position, s.position, lr.quantity, lr.station_id AS line_station,
             public.route_station(r.tenant_id, r.branch_id, r.area_id, s.station) AS station_id
      FROM public.line_selections AS s
      JOIN line_routes AS lr ON lr.position = s.line_position
      WHERE (s.tenant_id, s.round_id) = (r.tenant_id, r.id) AND s.product_id IS NOT NULL
    ) AS c
    WHERE c.station_id <> c.line_station
  ), made AS (
    INSERT INTO public.tickets (tenant_id, id, round_id, station_id, branch_id, visit_id, point_id)
    SELECT r.tenant_id, gen_random_uuid(), r.id, s.station_id, r.branch_id, r.visit_id, r.point_id
    FROM (SELECT DISTINCT i.station_id FROM items AS i) AS s
    ON CONFLICT ON CONSTRAINT tickets_one_per_station DO NOTHING
    RETURNING id, station_id
  )
  INSERT INTO public.ticket_items (tenant_id, ticket_id, item_no, round_id, line_position,
    selection_position, quantity)
  SELECT r.tenant_id, m.id,
         row_number() OVER (PARTITION BY m.id
           ORDER BY i.line_position, i.selection_position NULLS FIRST),
         r.id, i.line_position, i.selection_position, i.quantity
  FROM items AS i JOIN made AS m ON m.station_id = i.station_id;
  IF NOT EXISTS (SELECT 1 FROM public.tickets AS t WHERE (t.tenant_id, t.round_id) = (tenant, round))
  THEN
    RAISE EXCEPTION 'a round is released with its lines'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'rounds_released_without_lines';
  END IF;
END
$$;

-- What a state change of a round sets off, in the same transaction: on ACCEPTED its tickets and
-- ROUND_ACCEPTED, on CANCELLED ROUND_CANCELLED. SECURITY DEFINER: the automatic acceptance runs
-- inside the guest's transaction.
CREATE FUNCTION round_changed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $$
BEGIN
  IF NEW.state = 'ACCEPTED' THEN
    PERFORM public.round_release_tickets(NEW.tenant_id, NEW.id);
  END IF;
  IF NEW.state IN ('ACCEPTED', 'CANCELLED') THEN
    INSERT INTO public.outbox (tenant_id, id, event_type, round_id, payload, dedupe_key)
    VALUES (NEW.tenant_id, gen_random_uuid(), 'ROUND_' || NEW.state, NEW.id, jsonb_build_object(
      'roundId', NEW.id, 'visitId', NEW.visit_id, 'pointId', NEW.point_id,
      'totalMinor', NEW.total_minor, 'state', NEW.state, 'actor',
      CASE NEW.state WHEN 'ACCEPTED' THEN NEW.accepted_by ELSE NEW.ended_by END,
      'reason', NEW.end_reason), 'ROUND_' || NEW.state || ':' || NEW.id);
  END IF;
  RETURN NULL;
END
$$;
CREATE TRIGGER events AFTER UPDATE OF state ON rounds
  FOR EACH ROW WHEN (OLD.state IS DISTINCT FROM NEW.state) EXECUTE FUNCTION round_changed();

-- Automatic acceptance: a round waiting for staff whose settings snapshot does not ask for staff
-- approval (ordering.staffApproval, false by default) is accepted at the end of the transaction
-- that recorded it, once its lines and selections exist. Deferred for that reason; the guest API
-- runs SET CONSTRAINTS release_round IMMEDIATE after the selections, so its first answer already
-- shows the accepted round.
CREATE FUNCTION release_round() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $$
BEGIN
  IF NEW.state = 'AWAITING_STAFF'
     AND coalesce(NEW.settings #>> '{ordering,staffApproval}', 'false') <> 'true' THEN
    UPDATE public.rounds AS r SET state = 'ACCEPTED', accepted_at = now()
    WHERE (r.tenant_id, r.id) = (NEW.tenant_id, NEW.id) AND r.state = 'AWAITING_STAFF';
  END IF;
  RETURN NULL;
END
$$;
CREATE CONSTRAINT TRIGGER release_round AFTER INSERT ON rounds
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION release_round();

-- When the last live ticket of an accepted round ends, the round ends too: CANCELLED when every
-- line was voided (by whom and why: the last void), else COMPLETED. The round row is locked by
-- every ticket transition first (0010), so two stations finishing at once still complete it.
CREATE FUNCTION ticket_ended() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $$
DECLARE
  last_void record;
BEGIN
  PERFORM 1 FROM public.rounds AS r
  WHERE (r.tenant_id, r.id) = (NEW.tenant_id, NEW.round_id) AND r.state = 'ACCEPTED'
  FOR NO KEY UPDATE;
  IF NOT FOUND OR EXISTS (
    SELECT 1 FROM public.tickets AS t
    WHERE (t.tenant_id, t.round_id) = (NEW.tenant_id, NEW.round_id)
      AND t.state IN ('NEW', 'IN_PROGRESS', 'READY')
  ) THEN
    RETURN NULL;
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.lines AS l
    WHERE (l.tenant_id, l.round_id) = (NEW.tenant_id, NEW.round_id)
      AND NOT EXISTS (SELECT 1 FROM public.line_voids AS v
        WHERE (v.tenant_id, v.round_id, v.line_position) = (l.tenant_id, l.round_id, l.position))
  ) THEN
    UPDATE public.rounds AS r SET state = 'COMPLETED', completed_at = now()
    WHERE (r.tenant_id, r.id) = (NEW.tenant_id, NEW.round_id);
  ELSE
    SELECT v.voided_by, v.reason INTO last_void FROM public.line_voids AS v
    WHERE (v.tenant_id, v.round_id) = (NEW.tenant_id, NEW.round_id)
    ORDER BY v.voided_at DESC, v.line_position DESC LIMIT 1;
    UPDATE public.rounds AS r
    SET state = 'CANCELLED', ended_at = now(), ended_by = last_void.voided_by,
        end_reason = last_void.reason
    WHERE (r.tenant_id, r.id) = (NEW.tenant_id, NEW.round_id);
  END IF;
  RETURN NULL;
END
$$;
CREATE TRIGGER ended AFTER UPDATE OF state ON tickets
  FOR EACH ROW WHEN (OLD.state IS DISTINCT FROM NEW.state AND NEW.state IN ('SERVED', 'CANCELLED'))
  EXECUTE FUNCTION ticket_ended();

-- LINE_VOIDED, one per voided line (the reason a round may have several events of one type).
CREATE FUNCTION line_voided_event() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $$
BEGIN
  INSERT INTO public.outbox (tenant_id, id, event_type, round_id, payload, dedupe_key)
  VALUES (NEW.tenant_id, gen_random_uuid(), 'LINE_VOIDED', NEW.round_id, jsonb_build_object(
    'roundId', NEW.round_id, 'linePosition', NEW.line_position, 'amountMinor', NEW.amount_minor,
    'reason', NEW.reason, 'actor', NEW.voided_by),
    'LINE_VOIDED:' || NEW.round_id || ':' || NEW.line_position);
  RETURN NULL;
END
$$;
CREATE TRIGGER event AFTER INSERT ON line_voids
  FOR EACH ROW EXECUTE FUNCTION line_voided_event();

-- ---------------------------------------------------------------------------------------------
-- The change feed (docs/operasyon.md "Canlı akış")
--
-- Every change that matters to a live screen writes one row here in its own transaction: what
-- changed (kind, entity), never its content. seq numbers the rows of one branch 1, 2, 3, … with
-- no gaps: it is assigned at commit (feed_assign, deferred) under the lock of the branch's head
-- row, so a transaction that rolls back takes no number, and a row with a higher number is never
-- visible before one with a lower number. A reader that asks for "everything after n" therefore
-- never skips a change; a plain sequence would do neither.

CREATE TABLE branch_feed (
  tenant_id uuid NOT NULL,
  id bigint GENERATED ALWAYS AS IDENTITY,
  branch_id uuid NOT NULL,
  -- NULL until the transaction that wrote the row commits.
  seq bigint CHECK (seq > 0),
  -- Mirrors FEED_KINDS in @qr/domain.
  kind text NOT NULL
    CHECK (kind IN ('ROUND', 'TICKET', 'CALL', 'VISIT', 'STATION', 'STOCK', 'PAYMENT')),
  -- The changed row: a round, ticket, call, visit, station, payment or refund id, or a product
  -- id (STOCK).
  entity_id text NOT NULL CHECK (char_length(entity_id) BETWEEN 1 AND 100),
  visit_id uuid,
  station_id uuid,
  at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  CONSTRAINT branch_feed_seq UNIQUE (tenant_id, branch_id, seq),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES branches (tenant_id, id)
);
CREATE INDEX branch_feed_unassigned ON branch_feed (tenant_id, branch_id) WHERE seq IS NULL;
ALTER TABLE branch_feed ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON branch_feed USING (tenant_id = (SELECT current_tenant()));

-- The last seq handed out per branch.
CREATE TABLE branch_feed_heads (
  tenant_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  seq bigint NOT NULL CHECK (seq > 0),
  PRIMARY KEY (tenant_id, branch_id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES branches (tenant_id, id)
);
ALTER TABLE branch_feed_heads ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON branch_feed_heads USING (tenant_id = (SELECT current_tenant()));

-- A feed row changes once, when it gets its number.
CREATE FUNCTION branch_feed_sealed() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog
AS $$
BEGIN
  IF OLD.seq IS NOT NULL OR NEW.seq IS NULL
     OR (NEW.branch_id, NEW.kind, NEW.entity_id, NEW.visit_id, NEW.station_id, NEW.at)
        IS DISTINCT FROM (OLD.branch_id, OLD.kind, OLD.entity_id, OLD.visit_id, OLD.station_id, OLD.at)
  THEN
    RAISE EXCEPTION 'a feed row is numbered once and never changed'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER sealed BEFORE UPDATE ON branch_feed
  FOR EACH ROW EXECUTE FUNCTION branch_feed_sealed();

-- Writes the feed row of a change. Owned by qr_directory (below): it fires for every writer,
-- the cleanup job without a tenant context included, and takes the tenant from the row.
CREATE FUNCTION feed_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $$
DECLARE
  rec record;
  kind text;
  entity text;
  visit uuid;
  station uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN
    rec := OLD;
  ELSE
    rec := NEW;
  END IF;
  -- Numbering a round at commit (feed_assign) is part of recording it, which already wrote a row.
  IF TG_TABLE_NAME = 'rounds' AND TG_OP = 'UPDATE' THEN
    IF OLD.number IS NULL AND NEW.number IS NOT NULL THEN
      RETURN NULL;
    END IF;
  END IF;
  CASE TG_TABLE_NAME
    WHEN 'rounds' THEN
      kind := 'ROUND'; entity := rec.id::text; visit := rec.visit_id;
    WHEN 'tickets' THEN
      kind := 'TICKET'; entity := rec.id::text; visit := rec.visit_id; station := rec.station_id;
    WHEN 'service_calls' THEN
      kind := 'CALL'; entity := rec.id::text; visit := rec.visit_id;
    WHEN 'visits' THEN
      kind := 'VISIT'; entity := rec.id::text; visit := rec.id;
    WHEN 'stations' THEN
      kind := 'STATION'; entity := rec.id::text; station := rec.id;
    WHEN 'station_routes' THEN
      kind := 'STATION'; entity := rec.station_id::text; station := rec.station_id;
    WHEN 'branch_stock_outs' THEN
      kind := 'STOCK'; entity := rec.product_id;
    -- ledger.payments and ledger.refunds (0011_payments.sql): their state changes.
    WHEN 'payments', 'refunds' THEN
      kind := 'PAYMENT'; entity := rec.id::text; visit := rec.visit_id;
  END CASE;
  IF rec.branch_id IS NOT NULL THEN
    INSERT INTO public.branch_feed (tenant_id, branch_id, kind, entity_id, visit_id, station_id)
    VALUES (rec.tenant_id, rec.branch_id, kind, entity, visit, station);
  END IF;
  RETURN NULL;
END
$$;
-- Rounds change only by transitions; a void or a settlement touches its round (0010).
CREATE TRIGGER feed AFTER INSERT OR UPDATE ON rounds
  FOR EACH ROW EXECUTE FUNCTION feed_change();
-- Every ticket update: voiding an item touches its ticket (0010), so the board refreshes it.
CREATE TRIGGER feed AFTER INSERT OR UPDATE ON tickets
  FOR EACH ROW EXECUTE FUNCTION feed_change();
CREATE TRIGGER feed AFTER INSERT OR UPDATE OF state ON service_calls
  FOR EACH ROW EXECUTE FUNCTION feed_change();
CREATE TRIGGER feed AFTER INSERT OR UPDATE OF closed_at ON visits
  FOR EACH ROW EXECUTE FUNCTION feed_change();
CREATE TRIGGER feed AFTER INSERT OR UPDATE ON stations
  FOR EACH ROW EXECUTE FUNCTION feed_change();
CREATE TRIGGER feed AFTER INSERT OR UPDATE OR DELETE ON station_routes
  FOR EACH ROW EXECUTE FUNCTION feed_change();
CREATE TRIGGER feed AFTER INSERT OR UPDATE OR DELETE ON branch_stock_outs
  FOR EACH ROW EXECUTE FUNCTION feed_change();

-- Numbers the feed rows of this transaction at commit. The first firing numbers every unnumbered
-- row it can see (only its own transaction's: committed rows all have numbers), branch by branch
-- in a fixed order, so two transactions that touch the same branches lock their heads in the
-- same order; later firings find nothing left. The head row stays locked until commit, which
-- queues the commits of one branch in seq order.
--
-- Under the same lock it gives the new rounds of the branch their short numbers: every earlier
-- commit of the branch is visible to the statement after the head lock, so the highest number of
-- the business day plus one is free, and the numbers have no gaps.
--
-- Then pg_notify('qr_feed', branch), delivered at commit only; PostgreSQL delivers identical
-- notifications of one transaction once, so a later firing that numbers rows of a deferred
-- trigger adds no second one.
CREATE FUNCTION feed_assign() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $$
DECLARE
  pending record;
  head bigint;
BEGIN
  FOR pending IN
    SELECT f.tenant_id, f.branch_id, count(*) AS n FROM public.branch_feed AS f
    WHERE f.seq IS NULL GROUP BY f.tenant_id, f.branch_id ORDER BY f.tenant_id, f.branch_id
  LOOP
    INSERT INTO public.branch_feed_heads AS h (tenant_id, branch_id, seq)
    VALUES (pending.tenant_id, pending.branch_id, pending.n)
    ON CONFLICT (tenant_id, branch_id) DO UPDATE SET seq = h.seq + pending.n
    RETURNING h.seq INTO head;
    UPDATE public.rounds AS r SET number = numbered.number
    FROM (
      SELECT x.id, coalesce((SELECT max(y.number) FROM public.rounds AS y
               WHERE (y.tenant_id, y.branch_id, y.business_day)
                 = (x.tenant_id, x.branch_id, x.business_day)), 0)
             + row_number() OVER (PARTITION BY x.business_day ORDER BY x.created_at, x.id)
             AS number
      FROM public.rounds AS x
      WHERE (x.tenant_id, x.branch_id) = (pending.tenant_id, pending.branch_id)
        AND x.number IS NULL
    ) AS numbered
    WHERE (r.tenant_id, r.id) = (pending.tenant_id, numbered.id);
    UPDATE public.branch_feed AS f SET seq = numbered.seq
    FROM (
      SELECT x.id, head - pending.n + row_number() OVER (ORDER BY x.id) AS seq
      FROM public.branch_feed AS x
      WHERE (x.tenant_id, x.branch_id) = (pending.tenant_id, pending.branch_id) AND x.seq IS NULL
    ) AS numbered
    WHERE (f.tenant_id, f.id) = (pending.tenant_id, numbered.id);
    PERFORM pg_notify('qr_feed', pending.branch_id::text);
  END LOOP;
  RETURN NULL;
END
$$;
CREATE CONSTRAINT TRIGGER assign_seq AFTER INSERT ON branch_feed
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION feed_assign();

-- When a visit closes, by staff, the guest API or the cleanup job: its open calls close and
-- VISIT_CLOSED goes to the outbox. Owned by qr_directory (the cleanup job has no tenant).
CREATE FUNCTION visit_closed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $$
BEGIN
  UPDATE public.service_calls AS c SET state = 'DONE', done_at = now()
  WHERE (c.tenant_id, c.visit_id) = (NEW.tenant_id, NEW.id)
    AND c.state IN ('OPEN', 'ACKNOWLEDGED');
  INSERT INTO public.outbox (tenant_id, id, event_type, payload, dedupe_key)
  VALUES (NEW.tenant_id, gen_random_uuid(), 'VISIT_CLOSED', jsonb_build_object(
    'visitId', NEW.id, 'pointId', NEW.point_id, 'branchId', NEW.branch_id,
    'closedAt', NEW.closed_at, 'actor', NEW.closed_by, 'reason', NEW.close_reason),
    'VISIT_CLOSED:' || NEW.id);
  RETURN NULL;
END
$$;
CREATE TRIGGER closed AFTER UPDATE OF closed_at ON visits
  FOR EACH ROW WHEN (OLD.closed_at IS NULL AND NEW.closed_at IS NOT NULL)
  EXECUTE FUNCTION visit_closed();

-- Whether a visit still has work: a round waiting for a decision, a ticket not finished, or an
-- online payment still under way (stage G: CREATED or PENDING, for at most its expiry plus five
-- minutes, ledger.visit_paying in 0011_payments.sql, so a provider that never answers does not
-- lock the table for good). Open calls do not count: closing the visit closes them
-- (visit_closed). The one definition of the rule; owned by qr_directory, since the cleanup job,
-- which skips busy visits, cannot read rounds or tickets. PL/pgSQL: the ledger function it calls
-- is created by a later migration.
CREATE FUNCTION visit_busy(tenant uuid, visit uuid) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
AS $$
BEGIN
  RETURN EXISTS (SELECT 1 FROM public.rounds AS r
                 WHERE (r.tenant_id, r.visit_id) = (tenant, visit)
                   AND r.state IN ('AWAITING_STAFF', 'AWAITING_ROOM_APPROVAL', 'AWAITING_PAYMENT'))
      OR EXISTS (SELECT 1 FROM public.tickets AS t
                 WHERE (t.tenant_id, t.visit_id) = (tenant, visit)
                   AND t.state IN ('NEW', 'IN_PROGRESS', 'READY'))
      OR ledger.visit_paying(tenant, visit);
END
$$;

-- A busy visit is never closed, whoever closes it: the guest API (an idle AUTO visit at a new
-- scan), the cleanup job (which filters busy visits out, so this is its second line) and staff
-- (close_visit refuses, or by force first ends the work). Nothing then leaves a waiting round or
-- a live ticket on a closed visit. Runs after the closer holds the visit row: a round being
-- recorded holds it too (round_admission), so this sees that round once it committed.
CREATE FUNCTION visit_close_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $$
BEGIN
  IF public.visit_busy(NEW.tenant_id, NEW.id) THEN
    RAISE EXCEPTION 'the visit has rounds or tickets in progress'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'visits_busy';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER close_guard BEFORE UPDATE OF closed_at ON visits
  FOR EACH ROW WHEN (OLD.closed_at IS NULL AND NEW.closed_at IS NOT NULL)
  EXECUTE FUNCTION visit_close_guard();

-- The cleanup job's purge of the feed: per branch, the rows up to the last one before the first
-- row younger than 48 hours (a prefix of seq, never a hole a reader could skip over), at most
-- `batch` rows a call; one result row per row deleted. Owned by qr_directory: the job has no
-- right on the feed itself.
CREATE FUNCTION feed_purge(batch integer) RETURNS SETOF bigint
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
AS $$
  WITH cut AS (
    SELECT h.tenant_id, h.branch_id, coalesce((
             SELECT min(f.seq) - 1 FROM public.branch_feed AS f
             WHERE (f.tenant_id, f.branch_id) = (h.tenant_id, h.branch_id)
               AND f.seq IS NOT NULL AND f.at >= now() - interval '48 hours'), h.seq) AS upto
    FROM public.branch_feed_heads AS h
  ), doomed AS (
    SELECT f.tenant_id, f.id FROM public.branch_feed AS f
    JOIN cut AS c ON (c.tenant_id, c.branch_id) = (f.tenant_id, f.branch_id)
    WHERE f.seq <= c.upto
    ORDER BY f.tenant_id, f.branch_id, f.seq
    LIMIT batch
    FOR UPDATE OF f SKIP LOCKED
  )
  DELETE FROM public.branch_feed AS f USING doomed AS d
  WHERE (f.tenant_id, f.id) = (d.tenant_id, d.id)
  RETURNING f.seq
$$;

-- ---------------------------------------------------------------------------------------------
-- qr_directory: exactly what the functions above need, across tenants.

GRANT SELECT (tenant_id, id, branch_id, seq, at), INSERT (tenant_id, branch_id, kind, entity_id,
  visit_id, station_id), UPDATE (seq), DELETE ON branch_feed TO qr_directory;
CREATE POLICY directory_feed ON branch_feed FOR ALL TO qr_directory USING (true) WITH CHECK (true);
GRANT SELECT, INSERT (tenant_id, branch_id, seq), UPDATE (seq) ON branch_feed_heads
  TO qr_directory;
CREATE POLICY directory_heads ON branch_feed_heads FOR ALL TO qr_directory
  USING (true) WITH CHECK (true);
GRANT SELECT (tenant_id, visit_id, state), UPDATE (state, done_at) ON service_calls
  TO qr_directory;
CREATE POLICY directory_closes_calls ON service_calls FOR ALL TO qr_directory
  USING (true) WITH CHECK (true);
GRANT INSERT (tenant_id, id, event_type, payload, dedupe_key) ON outbox TO qr_directory;
CREATE POLICY directory_events ON outbox FOR INSERT TO qr_directory
  WITH CHECK (event_type = 'VISIT_CLOSED');
GRANT SELECT (id, visit_id, state, branch_id, business_day, number, created_at),
  UPDATE (number) ON rounds TO qr_directory;
CREATE POLICY directory_numbers ON rounds FOR UPDATE TO qr_directory USING (true) WITH CHECK (true);
GRANT SELECT (tenant_id, visit_id, state) ON tickets TO qr_directory;
CREATE POLICY directory_busy ON tickets FOR SELECT TO qr_directory USING (true);

-- Granted before the hand-over, which keeps grants to others (as for guest_has_rounds in
-- 0005_access.sql) but not the old owner's own. The cleanup job calls visit_busy and feed_purge;
-- close_visit (0010, qr_owner) needs no right: the close_guard trigger applies the rule.
REVOKE ALL ON FUNCTION feed_change(), feed_assign(), visit_closed(), visit_busy(uuid, uuid),
  visit_close_guard(), feed_purge(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION visit_busy(uuid, uuid), feed_purge(integer) TO qr_worker;
-- The feed trigger of the payment tables, which qr_ledger owns (0011_payments.sql).
GRANT EXECUTE ON FUNCTION feed_change() TO qr_ledger;
GRANT CREATE ON SCHEMA public TO qr_directory;
ALTER FUNCTION feed_change() OWNER TO qr_directory;
ALTER FUNCTION feed_assign() OWNER TO qr_directory;
ALTER FUNCTION visit_closed() OWNER TO qr_directory;
ALTER FUNCTION visit_busy(uuid, uuid) OWNER TO qr_directory;
ALTER FUNCTION visit_close_guard() OWNER TO qr_directory;
ALTER FUNCTION feed_purge(integer) OWNER TO qr_directory;
REVOKE CREATE ON SCHEMA public FROM qr_directory;

-- ---------------------------------------------------------------------------------------------
-- Audit (identity.audit_change, 0006_identity.sql). Transitions are audited, not what guests
-- create: rounds, tickets, items and calls on update; visits when staff open or close them;
-- voids and settlements as they are written; stations, routes and stock stops always.

INSERT INTO identity.audited_tables (table_name, key_columns, audited, unaudited) VALUES
  ('rounds', '{id}',
    '{id,state,version,accepted_at,accepted_by,approval_ref,completed_at,ended_at,ended_by,'
    'end_reason,end_reason_code}',
    '{tenant_id,visit_id,guest_id,branch_id,area_id,point_id,point_label,menu_id,currency,'
    'request_key,fingerprint,payment_method,settings_version,settings,total_minor,note,created_at,'
    'business_day,number}'),
  ('tickets', '{id}',
    '{id,round_id,station_id,state,version,started_at,first_started_at,ready_at,served_at,'
    'cancelled_at,cancelled_by,cancel_reason}',
    '{tenant_id,branch_id,visit_id,point_id,created_at,updated_at}'),
  ('ticket_items', '{ticket_id,item_no}',
    '{ticket_id,item_no,round_id,line_position,selection_position,status,voided_at,voided_by,'
    'void_reason}',
    '{tenant_id,quantity}'),
  ('line_voids', '{round_id,line_position}',
    '{round_id,line_position,amount_minor,reason,voided_by,voided_at}', '{tenant_id}'),
  -- Keyed by round (the trail of a round's collections), each entry carrying its own id.
  ('round_settlements', '{round_id}',
    '{id,round_id,visit_id,method,amount_minor,reference,source,payment_id,after_close,'
    'recorded_by,recorded_at,business_day}',
    '{tenant_id}'),
  ('service_calls', '{id}',
    '{id,visit_id,kind,state,version,acknowledged_at,acknowledged_by,done_at,done_by,withdrawn_at}',
    '{tenant_id,guest_id,branch_id,point_id,created_at,updated_at}'),
  ('visits', '{id}',
    '{id,point_id,branch_id,mode,idle_minutes,version,opened_at,opened_by,closed_at,closed_by,'
    'close_reason}',
    '{tenant_id,last_activity_at}'),
  ('stations', '{id}', '{id,branch_id,name,position,version,created_at,archived_at}',
    '{tenant_id,updated_at}'),
  ('station_routes', '{id}', '{id,branch_id,area_id,routing_key,station_id,created_at}',
    '{tenant_id}'),
  ('branch_stock_outs', '{branch_id,product_id}',
    '{branch_id,product_id,until,created_by,created_at}', '{tenant_id,updated_at}');

-- Not the numbering at commit (feed_assign), which is part of recording the round.
CREATE TRIGGER audit AFTER UPDATE ON rounds
  FOR EACH ROW WHEN (OLD.number IS NOT DISTINCT FROM NEW.number)
  EXECUTE FUNCTION identity.audit_change();
CREATE TRIGGER audit AFTER UPDATE ON tickets
  FOR EACH ROW EXECUTE FUNCTION identity.audit_change();
CREATE TRIGGER audit AFTER UPDATE ON ticket_items
  FOR EACH ROW EXECUTE FUNCTION identity.audit_change();
CREATE TRIGGER audit AFTER INSERT ON line_voids
  FOR EACH ROW EXECUTE FUNCTION identity.audit_change();
CREATE TRIGGER audit AFTER INSERT ON round_settlements
  FOR EACH ROW EXECUTE FUNCTION identity.audit_change();
CREATE TRIGGER audit AFTER UPDATE OF state ON service_calls
  FOR EACH ROW EXECUTE FUNCTION identity.audit_change();
-- Guests open and the cleanup job closes AUTO visits all day long; the trail keeps what staff did.
CREATE TRIGGER audit AFTER INSERT OR UPDATE OF closed_at ON visits
  FOR EACH ROW WHEN (NEW.opened_by IS NOT NULL OR NEW.closed_by IS NOT NULL)
  EXECUTE FUNCTION identity.audit_change();
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON stations
  FOR EACH ROW EXECUTE FUNCTION identity.audit_change();
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON station_routes
  FOR EACH ROW EXECUTE FUNCTION identity.audit_change();
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON branch_stock_outs
  FOR EACH ROW EXECUTE FUNCTION identity.audit_change();
