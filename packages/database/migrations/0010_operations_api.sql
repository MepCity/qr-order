-- The operations functions (docs/operasyon.md, contract in its "E1 sözleşmesi" section): what
-- staff and guests call. Tables and the rules every writer is bound by are in 0009_operations.sql.
--
-- Every function here is SECURITY DEFINER, owned by qr_owner, with search_path pg_catalog. The
-- tenant is never a parameter: row-level security limits every lookup to current_tenant(), which
-- is the staff session's pinned tenant for qr_staff and qr.tenant for qr_runtime. A row of
-- another tenant is therefore simply not found: the function returns NULL (404).
--
-- Staff functions ask the live session again (operations_actor): session user qr_staff, a
-- selected tenant, and a role that identity.permits allows the action. Writes compare the row
-- version the caller read (If-Match): a different one raises check_violation with the constraint
-- `<table>_version` (412). They need READ COMMITTED (operations_read_committed, 409 TRY_AGAIN):
-- each statement must see what a transaction it waited for committed. They lock in the order of
-- 0009_operations.sql (visit, round, tickets) and count as activity of the visit they touch.
-- Once a visit is closed every write about it is refused with visits_closed (VISIT_CLOSED) but
-- the manual settlement, which records a late payment and says so (after_close).
-- Read models are STABLE: all of their statements, the feed head included, see one snapshot.

-- ---------------------------------------------------------------------------------------------
-- Permissions (identity) and shared helpers

-- Mirrors `can` in @qr/domain; replaces the version of 0006_identity.sql with the actions of
-- stage E and the payment actions of stage G (docs/tahsilat.md "Yetkiler").
CREATE OR REPLACE FUNCTION identity.permits(role text, action text) RETURNS boolean
LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path = pg_catalog, pg_temp
AS $$
  SELECT coalesce(CASE action
    WHEN 'catalog.read' THEN role IN ('OWNER', 'MANAGER', 'STAFF')
    WHEN 'orders.read' THEN role IN ('OWNER', 'MANAGER', 'STAFF')
    WHEN 'orders.manage' THEN role IN ('OWNER', 'MANAGER', 'STAFF')
    WHEN 'orders.void' THEN role IN ('OWNER', 'MANAGER')
    WHEN 'orders.settle' THEN role IN ('OWNER', 'MANAGER')
    WHEN 'stations.write' THEN role IN ('OWNER', 'MANAGER')
    WHEN 'structure.write' THEN role IN ('OWNER', 'MANAGER')
    WHEN 'settings.write' THEN role IN ('OWNER', 'MANAGER')
    WHEN 'menu.write' THEN role IN ('OWNER', 'MANAGER')
    WHEN 'staff.manage' THEN role = 'OWNER'
    WHEN 'audit.read' THEN role = 'OWNER'
    WHEN 'payments.read' THEN role IN ('OWNER', 'MANAGER')
    WHEN 'payments.refund' THEN role IN ('OWNER', 'MANAGER')
    WHEN 'payments.configure' THEN role = 'OWNER'
  END, false)
$$;
-- qr_owner: the functions below ask the live session themselves.
GRANT EXECUTE ON FUNCTION identity.staff_context(), identity.permits(text, text) TO qr_owner;

-- Whether the staff of this transaction may perform `action` in the tenant it works in.
CREATE FUNCTION operations_may(action text) RETURNS boolean
LANGUAGE plpgsql STABLE SET search_path = pg_catalog
AS $$
DECLARE
  ctx record;
BEGIN
  IF session_user <> 'qr_staff' THEN
    RETURN false;
  END IF;
  SELECT c.user_id, c.tenant_id, c.role INTO ctx FROM identity.staff_context() AS c;
  RETURN FOUND AND ctx.tenant_id IS NOT NULL AND ctx.tenant_id = public.current_tenant()
    AND identity.permits(ctx.role, action);
END
$$;

-- The staff user performing `action`, or insufficient_privilege (403).
CREATE FUNCTION operations_actor(action text) RETURNS uuid
LANGUAGE plpgsql STABLE SET search_path = pg_catalog
AS $$
BEGIN
  IF NOT public.operations_may(action) THEN
    RAISE EXCEPTION 'this needs %', action USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN (SELECT c.user_id FROM identity.staff_context() AS c);
END
$$;

-- Transitions run under READ COMMITTED only (see the header), and always name a version.
CREATE FUNCTION operations_write_check(expected_version integer) RETURNS void
LANGUAGE plpgsql STABLE SET search_path = pg_catalog
AS $$
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'operations run under READ COMMITTED only'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'operations_read_committed';
  END IF;
  IF expected_version IS NULL THEN
    RAISE EXCEPTION 'the version the caller read is required'
      USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'operations_version_required';
  END IF;
END
$$;

-- A reason as stored: trimmed, at most 200 characters (OPERATION_LIMITS.reasonMaxLength), and
-- present when `required`.
CREATE FUNCTION operations_reason(reason text, required boolean) RETURNS text
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog
AS $$
DECLARE
  trimmed text := NULLIF(btrim(reason), '');
BEGIN
  IF trimmed IS NULL AND required THEN
    RAISE EXCEPTION 'a reason is required'
      USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'operations_reason_required';
  END IF;
  IF char_length(trimmed) > 200 THEN
    RAISE EXCEPTION 'a reason has at most 200 characters'
      USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'operations_reason_length';
  END IF;
  RETURN trimmed;
END
$$;

-- Locks a visit first (lock order) and records staff activity on it while it is open. A closed
-- visit raises visits_closed unless `closed_ok`; returns whether the visit is open.
CREATE FUNCTION operations_hold_visit(visit uuid, closed_ok boolean DEFAULT false) RETURNS boolean
LANGUAGE plpgsql SET search_path = pg_catalog
AS $$
BEGIN
  PERFORM 1 FROM public.visits AS v WHERE v.id = visit FOR NO KEY UPDATE;
  UPDATE public.visits AS v SET last_activity_at = clock_timestamp()
  WHERE v.id = visit AND v.closed_at IS NULL;
  IF NOT FOUND AND NOT closed_ok THEN
    RAISE EXCEPTION 'the visit is closed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'visits_closed';
  END IF;
  RETURN FOUND;
END
$$;

CREATE FUNCTION operations_version_error(entity text) RETURNS void
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog
AS $$
BEGIN
  RAISE EXCEPTION '% changed meanwhile', entity
    USING ERRCODE = 'check_violation', CONSTRAINT = entity || '_version';
END
$$;

CREATE FUNCTION operations_transition_error(entity text, from_state text, verb text) RETURNS void
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog
AS $$
BEGIN
  RAISE EXCEPTION 'cannot % in state %', verb, from_state
    USING ERRCODE = 'check_violation', CONSTRAINT = entity || '_transition';
END
$$;

-- The feed position a read model was taken at (0: nothing written yet).
CREATE FUNCTION feed_head(branch uuid) RETURNS bigint
LANGUAGE sql STABLE SET search_path = pg_catalog
AS $$
  SELECT coalesce((SELECT h.seq FROM public.branch_feed_heads AS h
                   WHERE h.tenant_id = public.current_tenant() AND h.branch_id = branch), 0)
$$;

-- ---------------------------------------------------------------------------------------------
-- JSON shapes (camelCase, as the API answers)

CREATE FUNCTION operations_round_json(rnd public.rounds) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog
AS $$
  SELECT jsonb_build_object('id', rnd.id, 'version', rnd.version, 'state', rnd.state,
    'number', rnd.number, 'businessDay', rnd.business_day, 'branchId', rnd.branch_id,
    'visitId', rnd.visit_id, 'guestId', rnd.guest_id, 'pointId', rnd.point_id,
    'pointLabel', rnd.point_label, 'paymentMethod', rnd.payment_method, 'currency', rnd.currency,
    'totalMinor', rnd.total_minor, 'note', rnd.note, 'createdAt', rnd.created_at,
    'acceptedAt', rnd.accepted_at, 'acceptedBy', rnd.accepted_by,
    'approvalRef', rnd.approval_ref, 'completedAt', rnd.completed_at, 'endedAt', rnd.ended_at,
    'endedBy', rnd.ended_by, 'endReason', rnd.end_reason, 'endReasonCode', rnd.end_reason_code)
$$;

CREATE FUNCTION operations_ticket_json(tkt public.tickets) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog
AS $$
  SELECT jsonb_build_object('id', tkt.id, 'version', tkt.version, 'state', tkt.state,
    'roundId', tkt.round_id, 'stationId', tkt.station_id, 'visitId', tkt.visit_id,
    'pointId', tkt.point_id, 'createdAt', tkt.created_at, 'startedAt', tkt.started_at,
    'firstStartedAt', tkt.first_started_at, 'readyAt', tkt.ready_at, 'servedAt', tkt.served_at, 'cancelledAt', tkt.cancelled_at,
    'cancelledBy', tkt.cancelled_by, 'cancelReason', tkt.cancel_reason)
$$;

CREATE FUNCTION operations_call_json(cal public.service_calls) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog
AS $$
  SELECT jsonb_build_object('id', cal.id, 'version', cal.version, 'kind', cal.kind,
    'state', cal.state, 'visitId', cal.visit_id, 'pointId', cal.point_id,
    'createdAt', cal.created_at, 'acknowledgedAt', cal.acknowledged_at,
    'acknowledgedBy', cal.acknowledged_by, 'doneAt', cal.done_at, 'doneBy', cal.done_by,
    'withdrawnAt', cal.withdrawn_at)
$$;

CREATE FUNCTION operations_visit_json(vis public.visits) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog
AS $$
  SELECT jsonb_build_object('id', vis.id, 'version', vis.version, 'pointId', vis.point_id,
    'branchId', vis.branch_id, 'mode', vis.mode, 'idleMinutes', vis.idle_minutes,
    'openedAt', vis.opened_at, 'openedBy', vis.opened_by,
    'lastActivityAt', vis.last_activity_at, 'closedAt', vis.closed_at,
    'closedBy', vis.closed_by, 'closeReason', vis.close_reason)
$$;

CREATE FUNCTION operations_station_json(sta public.stations) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog
AS $$
  SELECT jsonb_build_object('id', sta.id, 'version', sta.version, 'branchId', sta.branch_id,
    'name', sta.name, 'position', sta.position, 'createdAt', sta.created_at,
    'archivedAt', sta.archived_at)
$$;

-- A line as sold, its options, and its void if any.
CREATE FUNCTION operations_line_json(line public.lines) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog
AS $$
  SELECT jsonb_build_object('position', line.position, 'productId', line.product_id,
    'name', line.name, 'quantity', line.quantity, 'unitMinor', line.unit_minor,
    'totalMinor', line.unit_minor::bigint * line.quantity, 'note', line.note,
    'selections', coalesce((
      SELECT jsonb_agg(jsonb_build_object('position', s.position, 'groupName', s.group_name,
        'choiceName', s.choice_name, 'priceDeltaMinor', s.price_delta_minor,
        'productId', s.product_id) ORDER BY s.position)
      FROM public.line_selections AS s
      WHERE (s.tenant_id, s.round_id, s.line_position) = (line.tenant_id, line.round_id,
        line.position)), '[]'),
    'void', (
      SELECT jsonb_build_object('amountMinor', v.amount_minor, 'reason', v.reason,
        'voidedBy', v.voided_by, 'voidedAt', v.voided_at)
      FROM public.line_voids AS v
      WHERE (v.tenant_id, v.round_id, v.line_position) = (line.tenant_id, line.round_id,
        line.position)))
$$;

-- A ticket as a station screen shows it: the round it came from and what to prepare. A line
-- item lists its options; an option prepared on another station is marked `elsewhere`. A
-- component item names its line.
CREATE FUNCTION operations_ticket_card(tkt public.tickets) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog
AS $$
  SELECT public.operations_ticket_json(tkt) || jsonb_build_object(
    'round', (SELECT jsonb_build_object('id', r.id, 'number', r.number, 'state', r.state,
                'pointLabel', r.point_label, 'note', r.note, 'createdAt', r.created_at)
              FROM public.rounds AS r WHERE (r.tenant_id, r.id) = (tkt.tenant_id, tkt.round_id)),
    'items', coalesce((
      SELECT jsonb_agg(jsonb_build_object('itemNo', i.item_no, 'status', i.status,
        'quantity', i.quantity, 'linePosition', i.line_position,
        'selectionPosition', i.selection_position,
        'name', coalesce(s.choice_name, l.name), 'lineName', l.name, 'note', l.note,
        'voidReason', i.void_reason,
        'selections', CASE WHEN i.selection_position IS NULL THEN coalesce((
          SELECT jsonb_agg(jsonb_build_object('groupName', o.group_name,
            'choiceName', o.choice_name, 'elsewhere', EXISTS (
              SELECT 1 FROM public.ticket_items AS e
              WHERE (e.tenant_id, e.round_id, e.line_position, e.selection_position)
                = (o.tenant_id, o.round_id, o.line_position, o.position)))
            ORDER BY o.position)
          FROM public.line_selections AS o
          WHERE (o.tenant_id, o.round_id, o.line_position) = (l.tenant_id, l.round_id,
            l.position)), '[]') ELSE '[]' END)
        ORDER BY i.item_no)
      FROM public.ticket_items AS i
      JOIN public.lines AS l
        ON (l.tenant_id, l.round_id, l.position) = (i.tenant_id, i.round_id, i.line_position)
      LEFT JOIN public.line_selections AS s
        ON (s.tenant_id, s.round_id, s.line_position, s.position)
         = (i.tenant_id, i.round_id, i.line_position, i.selection_position)
      WHERE (i.tenant_id, i.ticket_id) = (tkt.tenant_id, tkt.id)), '[]'))
$$;

-- ---------------------------------------------------------------------------------------------
-- Voiding (shared by item void, ticket cancel, round cancel and forced visit close)

-- Voids the named active items of one round, whose visit and round row the caller holds. A line
-- item voids its whole line (line_voids, money): every item of that line on every station. A
-- component item stops only its own preparation. STAFF (no orders.void) may void only items on
-- tickets that never started (NEW and no first_started_at: a step back to NEW does not make
-- prepared food voidable by STAFF). A live ticket left without active items is cancelled
-- (which ends the round when it was the last: ticket_ended); every other touched ticket, and the
-- round when a line was voided, gets a new version. Each touched ticket and the round change once:
-- one update, one audit row (a ticket is cancelled in the same update that versions it; the round
-- is versioned only when ticket_ended did not already end it, and not at all with `bump_round`
-- false, for a caller that writes the round itself). Returns the number of items voided.
CREATE FUNCTION operations_void_items(round uuid, ticket_ids uuid[], item_nos integer[],
  reason text, actor uuid, bump_round boolean DEFAULT true) RETURNS integer
LANGUAGE plpgsql SET search_path = pg_catalog
AS $$
DECLARE
  rnd public.rounds%ROWTYPE;
  whole_lines integer[];
  touched uuid[];
  emptied uuid[];
  voided integer;
BEGIN
  SELECT * INTO rnd FROM public.rounds AS x WHERE x.id = round;
  -- Every ticket of the round, in id order, before any item changes.
  PERFORM 1 FROM public.tickets AS t
  WHERE (t.tenant_id, t.round_id) = (rnd.tenant_id, rnd.id) ORDER BY t.id FOR NO KEY UPDATE;
  SELECT coalesce(array_agg(DISTINCT i.line_position), '{}') INTO whole_lines
  FROM public.ticket_items AS i
  JOIN unnest(ticket_ids, item_nos) AS n(ticket_id, item_no)
    ON (i.ticket_id, i.item_no) = (n.ticket_id, n.item_no)
  WHERE (i.tenant_id, i.round_id) = (rnd.tenant_id, rnd.id) AND i.status = 'ACTIVE'
    AND i.selection_position IS NULL;
  IF NOT public.operations_may('orders.void') AND EXISTS (
    SELECT 1 FROM public.ticket_items AS i
    JOIN public.tickets AS t ON (t.tenant_id, t.id) = (i.tenant_id, i.ticket_id)
    WHERE (i.tenant_id, i.round_id) = (rnd.tenant_id, rnd.id) AND i.status = 'ACTIVE'
      AND (i.line_position = ANY (whole_lines)
        OR (i.ticket_id, i.item_no) IN (SELECT * FROM unnest(ticket_ids, item_nos)))
      AND (t.state <> 'NEW' OR t.first_started_at IS NOT NULL)
  ) THEN
    RAISE EXCEPTION 'voiding started work needs orders.void'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  INSERT INTO public.line_voids (tenant_id, round_id, line_position, amount_minor, reason,
    voided_by)
  SELECT l.tenant_id, l.round_id, l.position, l.unit_minor::bigint * l.quantity, reason, actor
  FROM public.lines AS l
  WHERE (l.tenant_id, l.round_id) = (rnd.tenant_id, rnd.id) AND l.position = ANY (whole_lines)
  ORDER BY l.position;
  WITH changed AS (
    UPDATE public.ticket_items AS i
    SET status = 'VOIDED', voided_at = now(), voided_by = actor, void_reason = reason
    WHERE (i.tenant_id, i.round_id) = (rnd.tenant_id, rnd.id) AND i.status = 'ACTIVE'
      AND (i.line_position = ANY (whole_lines)
        OR (i.ticket_id, i.item_no) IN (SELECT * FROM unnest(ticket_ids, item_nos)))
    RETURNING i.ticket_id
  )
  SELECT count(*), coalesce(array_agg(DISTINCT c.ticket_id), '{}') INTO voided, touched
  FROM changed AS c;
  SELECT coalesce(array_agg(t.id), '{}') INTO emptied FROM public.tickets AS t
  WHERE t.tenant_id = rnd.tenant_id AND t.id = ANY (touched)
    AND t.state IN ('NEW', 'IN_PROGRESS', 'READY')
    AND NOT EXISTS (SELECT 1 FROM public.ticket_items AS i
      WHERE (i.tenant_id, i.ticket_id) = (t.tenant_id, t.id) AND i.status = 'ACTIVE');
  UPDATE public.tickets AS t
  SET state = CASE WHEN t.id = ANY (emptied) THEN 'CANCELLED' ELSE t.state END,
      cancelled_at = CASE WHEN t.id = ANY (emptied) THEN now() ELSE t.cancelled_at END,
      cancelled_by = CASE WHEN t.id = ANY (emptied) THEN actor ELSE t.cancelled_by END,
      cancel_reason = CASE WHEN t.id = ANY (emptied) THEN reason ELSE t.cancel_reason END
  WHERE t.tenant_id = rnd.tenant_id AND t.id = ANY (touched);
  IF bump_round AND cardinality(whole_lines) > 0 THEN
    UPDATE public.rounds AS x SET version = x.version
    WHERE (x.tenant_id, x.id) = (rnd.tenant_id, rnd.id) AND x.version = rnd.version;
  END IF;
  RETURN voided;
END
$$;

-- ---------------------------------------------------------------------------------------------
-- Rounds

-- The round a transition is about, locked after its visit; NULL when there is none. Its visit
-- must be open unless `closed_ok` (visits_closed).
CREATE FUNCTION operations_hold_round(round uuid, expected_version integer,
  closed_ok boolean DEFAULT false) RETURNS public.rounds
LANGUAGE plpgsql SET search_path = pg_catalog
AS $$
DECLARE
  rnd public.rounds%ROWTYPE;
BEGIN
  SELECT * INTO rnd FROM public.rounds AS x WHERE x.id = round;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  PERFORM public.operations_hold_visit(rnd.visit_id, closed_ok);
  SELECT * INTO rnd FROM public.rounds AS x WHERE x.id = round FOR NO KEY UPDATE;
  IF rnd.version <> expected_version THEN
    PERFORM public.operations_version_error('rounds');
  END IF;
  RETURN rnd;
END
$$;

-- AWAITING_STAFF → ACCEPTED (orders.manage). The tickets come with it (round_changed).
CREATE FUNCTION accept_round(round uuid, expected_version integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
AS $$
DECLARE
  actor uuid := public.operations_actor('orders.manage');
  rnd public.rounds%ROWTYPE;
BEGIN
  PERFORM public.operations_write_check(expected_version);
  rnd := public.operations_hold_round(round, expected_version);
  IF rnd.id IS NULL THEN
    RETURN NULL;
  END IF;
  IF rnd.state <> 'AWAITING_STAFF' THEN
    PERFORM public.operations_transition_error('rounds', rnd.state, 'accept');
  END IF;
  UPDATE public.rounds AS x SET state = 'ACCEPTED', accepted_at = now(), accepted_by = actor
  WHERE x.id = round RETURNING * INTO rnd;
  RETURN public.operations_round_json(rnd);
END
$$;

-- AWAITING_* → REJECTED with a reason (orders.manage).
CREATE FUNCTION reject_round(round uuid, expected_version integer, reason text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
AS $$
DECLARE
  actor uuid := public.operations_actor('orders.manage');
  why text := public.operations_reason(reason, true);
  rnd public.rounds%ROWTYPE;
BEGIN
  PERFORM public.operations_write_check(expected_version);
  rnd := public.operations_hold_round(round, expected_version);
  IF rnd.id IS NULL THEN
    RETURN NULL;
  END IF;
  IF NOT public.round_transition_allowed(rnd.state, 'REJECTED') THEN
    PERFORM public.operations_transition_error('rounds', rnd.state, 'reject');
  END IF;
  UPDATE public.rounds AS x
  SET state = 'REJECTED', ended_at = now(), ended_by = actor, end_reason = why
  WHERE x.id = round RETURNING * INTO rnd;
  RETURN public.operations_round_json(rnd);
END
$$;

-- ACCEPTED → CANCELLED (orders.void): every line not yet voided is voided with the reason, every
-- live ticket is cancelled, and the round ends CANCELLED (ticket_ended, or here when no ticket
-- was live any more).
CREATE FUNCTION cancel_round(round uuid, expected_version integer, reason text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
AS $$
DECLARE
  actor uuid := public.operations_actor('orders.void');
  why text := public.operations_reason(reason, true);
  rnd public.rounds%ROWTYPE;
  ids uuid[];
  nos integer[];
BEGIN
  PERFORM public.operations_write_check(expected_version);
  rnd := public.operations_hold_round(round, expected_version);
  IF rnd.id IS NULL THEN
    RETURN NULL;
  END IF;
  IF rnd.state <> 'ACCEPTED' THEN
    PERFORM public.operations_transition_error('rounds', rnd.state, 'cancel');
  END IF;
  SELECT coalesce(array_agg(i.ticket_id), '{}'), coalesce(array_agg(i.item_no), '{}')
    INTO ids, nos
  FROM public.ticket_items AS i
  WHERE (i.tenant_id, i.round_id) = (rnd.tenant_id, rnd.id) AND i.status = 'ACTIVE'
    AND i.selection_position IS NULL;
  PERFORM public.operations_void_items(rnd.id, ids, nos, why, actor, false);
  UPDATE public.rounds AS x
  SET state = 'CANCELLED', ended_at = now(), ended_by = actor, end_reason = why
  WHERE x.id = round AND x.state = 'ACCEPTED';
  SELECT * INTO rnd FROM public.rounds AS x WHERE x.id = round;
  RETURN public.operations_round_json(rnd);
END
$$;

-- The manual "collected at the till" record (orders.settle): source MANUAL, never a payment
-- integration (the payments service records provider shares, 0012_payments_api.sql). For a
-- round waiting for payment it is the one way to ACCEPTED here and must be the round's whole
-- total (a prepayment is never partial); for an accepted or completed round it records part or
-- all of what the round may still be paid (round_payable, 0011_payments.sql), also after the
-- visit closed (after_close, a late payment). Checked in this order:
--   - nothing left to pay: round_settlements_nothing_due (NOTHING_DUE), whatever the amount;
--   - an online payment holds part of the round (ledger.payment_holds):
--     round_settlements_payment_in_progress (PAYMENT_IN_PROGRESS), unless `force`: the record
--     is written and, should the online payment still be captured, its share finds nothing to
--     pay and is refunded automatically (docs/tahsilat.md "Çakışmalar");
--   - amount outside 1 … payable (exactly the total while waiting for payment):
--     round_settlements_amount (AMOUNT_MISMATCH).
-- A room charge is owed to the folio, not the till: refused (round_settlements_room_charge).
CREATE FUNCTION record_manual_settlement(round uuid, expected_version integer, pay_method text,
  amount bigint, ref text DEFAULT NULL, force boolean DEFAULT false) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
AS $$
DECLARE
  actor uuid := public.operations_actor('orders.settle');
  rnd public.rounds%ROWTYPE;
  payable bigint;
  late boolean;
BEGIN
  PERFORM public.operations_write_check(expected_version);
  IF pay_method IS NULL OR pay_method NOT IN ('CASH', 'CARD_TERMINAL', 'OTHER') THEN
    RAISE EXCEPTION 'unknown settlement method'
      USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'round_settlements_method';
  END IF;
  IF ref IS NOT NULL AND (btrim(ref) = '' OR char_length(ref) > 64) THEN
    RAISE EXCEPTION 'a reference has 1 to 64 characters'
      USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'operations_reference';
  END IF;
  rnd := public.operations_hold_round(round, expected_version, true);
  IF rnd.id IS NULL THEN
    RETURN NULL;
  END IF;
  IF rnd.state NOT IN ('AWAITING_PAYMENT', 'ACCEPTED', 'COMPLETED') THEN
    PERFORM public.operations_transition_error('rounds', rnd.state, 'settle');
  END IF;
  IF rnd.payment_method = 'ROOM_CHARGE' THEN
    RAISE EXCEPTION 'a room charge is posted to the room, not settled at the till'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'round_settlements_room_charge';
  END IF;
  -- Checked before the amount: a round that owes nothing says so, whatever the amount.
  payable := public.round_payable(rnd.id);
  IF payable <= 0 THEN
    RAISE EXCEPTION 'the round has nothing left to pay'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'round_settlements_nothing_due';
  END IF;
  -- Holds change only under the visit lock this transaction holds (operations_hold_round).
  IF NOT coalesce(force, false) AND ledger.round_held(rnd.tenant_id, rnd.id) > 0 THEN
    RAISE EXCEPTION 'an online payment of this round is in progress'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'round_settlements_payment_in_progress';
  END IF;
  IF amount IS NULL OR amount <= 0 OR amount > payable
     OR (rnd.state = 'AWAITING_PAYMENT' AND amount <> payable) THEN
    RAISE EXCEPTION 'the amount must be at most what the round may still be paid (%)', payable
      USING ERRCODE = 'check_violation', CONSTRAINT = 'round_settlements_amount';
  END IF;
  late := EXISTS (SELECT 1 FROM public.visits AS v
                  WHERE v.id = rnd.visit_id AND v.closed_at IS NOT NULL);
  INSERT INTO public.round_settlements (tenant_id, round_id, visit_id, method, amount_minor,
    reference, after_close, recorded_by)
  VALUES (rnd.tenant_id, rnd.id, rnd.visit_id, pay_method, amount, ref, late, actor);
  IF rnd.state = 'AWAITING_PAYMENT' THEN
    UPDATE public.rounds AS x SET state = 'ACCEPTED', accepted_at = now(), accepted_by = actor
    WHERE x.id = round RETURNING * INTO rnd;
  ELSE
    UPDATE public.rounds AS x SET version = x.version WHERE x.id = round RETURNING * INTO rnd;
  END IF;
  RETURN public.operations_round_json(rnd);
END
$$;

-- AWAITING_ROOM_APPROVAL → ACCEPTED by hand (orders.settle), with an optional outside reference
-- (the hotel system's, stage H uses the same transition).
CREATE FUNCTION approve_room_round(round uuid, expected_version integer, ref text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
AS $$
DECLARE
  actor uuid := public.operations_actor('orders.settle');
  rnd public.rounds%ROWTYPE;
BEGIN
  PERFORM public.operations_write_check(expected_version);
  IF ref IS NOT NULL AND (btrim(ref) = '' OR char_length(ref) > 64) THEN
    RAISE EXCEPTION 'a reference has 1 to 64 characters'
      USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'operations_reference';
  END IF;
  rnd := public.operations_hold_round(round, expected_version);
  IF rnd.id IS NULL THEN
    RETURN NULL;
  END IF;
  IF rnd.state <> 'AWAITING_ROOM_APPROVAL' THEN
    PERFORM public.operations_transition_error('rounds', rnd.state, 'approve');
  END IF;
  UPDATE public.rounds AS x
  SET state = 'ACCEPTED', accepted_at = now(), accepted_by = actor, approval_ref = ref
  WHERE x.id = round RETURNING * INTO rnd;
  RETURN public.operations_round_json(rnd);
END
$$;

-- ---------------------------------------------------------------------------------------------
-- Tickets

-- The ticket a transition is about, locked after its visit and round; NULL when there is none.
CREATE FUNCTION operations_hold_ticket(ticket uuid, expected_version integer)
RETURNS public.tickets
LANGUAGE plpgsql SET search_path = pg_catalog
AS $$
DECLARE
  tkt public.tickets%ROWTYPE;
BEGIN
  SELECT * INTO tkt FROM public.tickets AS x WHERE x.id = ticket;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  PERFORM public.operations_hold_visit(tkt.visit_id, false);
  PERFORM 1 FROM public.rounds AS r WHERE (r.tenant_id, r.id) = (tkt.tenant_id, tkt.round_id)
  FOR NO KEY UPDATE;
  SELECT * INTO tkt FROM public.tickets AS x WHERE x.id = ticket FOR NO KEY UPDATE;
  IF tkt.version <> expected_version THEN
    PERFORM public.operations_version_error('tickets');
  END IF;
  RETURN tkt;
END
$$;

-- NEW → IN_PROGRESS → READY → SERVED (orders.manage).
CREATE FUNCTION advance_ticket(ticket uuid, expected_version integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
AS $$
DECLARE
  actor uuid := public.operations_actor('orders.manage');
  tkt public.tickets%ROWTYPE;
BEGIN
  PERFORM public.operations_write_check(expected_version);
  tkt := public.operations_hold_ticket(ticket, expected_version);
  IF tkt.id IS NULL THEN
    RETURN NULL;
  END IF;
  CASE tkt.state
    WHEN 'NEW' THEN
      UPDATE public.tickets AS x SET state = 'IN_PROGRESS', started_at = now()
      WHERE x.id = ticket RETURNING * INTO tkt;
    WHEN 'IN_PROGRESS' THEN
      UPDATE public.tickets AS x SET state = 'READY', ready_at = now()
      WHERE x.id = ticket RETURNING * INTO tkt;
    WHEN 'READY' THEN
      UPDATE public.tickets AS x SET state = 'SERVED', served_at = now()
      WHERE x.id = ticket RETURNING * INTO tkt;
    ELSE
      PERFORM public.operations_transition_error('tickets', tkt.state, 'advance');
  END CASE;
  RETURN public.operations_ticket_json(tkt);
END
$$;

-- One step back, only READY → IN_PROGRESS (orders.manage) and IN_PROGRESS → NEW (orders.void:
-- back on NEW the ticket looks unstarted; first_started_at keeps that it was not).
CREATE FUNCTION revert_ticket(ticket uuid, expected_version integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
AS $$
DECLARE
  actor uuid := public.operations_actor('orders.manage');
  tkt public.tickets%ROWTYPE;
BEGIN
  PERFORM public.operations_write_check(expected_version);
  tkt := public.operations_hold_ticket(ticket, expected_version);
  IF tkt.id IS NULL THEN
    RETURN NULL;
  END IF;
  CASE tkt.state
    WHEN 'READY' THEN
      UPDATE public.tickets AS x SET state = 'IN_PROGRESS', ready_at = NULL
      WHERE x.id = ticket RETURNING * INTO tkt;
    WHEN 'IN_PROGRESS' THEN
      PERFORM public.operations_actor('orders.void');
      UPDATE public.tickets AS x SET state = 'NEW', started_at = NULL
      WHERE x.id = ticket RETURNING * INTO tkt;
    ELSE
      PERFORM public.operations_transition_error('tickets', tkt.state, 'revert');
  END CASE;
  RETURN public.operations_ticket_json(tkt);
END
$$;

-- Cancels a live ticket by voiding all of its active items (orders.manage while it is NEW and
-- touches no other ticket's started work, else orders.void; see operations_void_items).
CREATE FUNCTION cancel_ticket(ticket uuid, expected_version integer, reason text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
AS $$
DECLARE
  actor uuid := public.operations_actor('orders.manage');
  why text := public.operations_reason(reason, true);
  tkt public.tickets%ROWTYPE;
  nos integer[];
BEGIN
  PERFORM public.operations_write_check(expected_version);
  tkt := public.operations_hold_ticket(ticket, expected_version);
  IF tkt.id IS NULL THEN
    RETURN NULL;
  END IF;
  IF tkt.state NOT IN ('NEW', 'IN_PROGRESS', 'READY') THEN
    PERFORM public.operations_transition_error('tickets', tkt.state, 'cancel');
  END IF;
  SELECT coalesce(array_agg(i.item_no), '{}') INTO nos FROM public.ticket_items AS i
  WHERE (i.tenant_id, i.ticket_id) = (tkt.tenant_id, tkt.id) AND i.status = 'ACTIVE';
  PERFORM public.operations_void_items(tkt.round_id, array_fill(tkt.id, ARRAY[cardinality(nos)]),
    nos, why, actor);
  SELECT * INTO tkt FROM public.tickets AS x WHERE x.id = ticket;
  RETURN public.operations_ticket_json(tkt);
END
$$;

-- Voids one item of a ticket (orders.manage while the ticket is NEW, else orders.void); the
-- version is the ticket's. A line item voids its line on every station.
CREATE FUNCTION void_ticket_item(ticket uuid, item_no integer, expected_version integer,
  reason text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
AS $$
DECLARE
  actor uuid := public.operations_actor('orders.manage');
  why text := public.operations_reason(reason, true);
  tkt public.tickets%ROWTYPE;
  item_status text;
BEGIN
  PERFORM public.operations_write_check(expected_version);
  tkt := public.operations_hold_ticket(ticket, expected_version);
  IF tkt.id IS NULL THEN
    RETURN NULL;
  END IF;
  SELECT i.status INTO item_status FROM public.ticket_items AS i
  WHERE (i.tenant_id, i.ticket_id, i.item_no) = (tkt.tenant_id, tkt.id, void_ticket_item.item_no);
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  IF item_status <> 'ACTIVE' THEN
    RAISE EXCEPTION 'the item is already voided'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'ticket_items_voided';
  END IF;
  PERFORM public.operations_void_items(tkt.round_id, ARRAY[tkt.id],
    ARRAY[void_ticket_item.item_no], why, actor);
  SELECT * INTO tkt FROM public.tickets AS x WHERE x.id = ticket;
  RETURN public.operations_ticket_card(tkt);
END
$$;

-- ---------------------------------------------------------------------------------------------
-- Service calls (staff side)

CREATE FUNCTION operations_hold_call(call uuid, expected_version integer)
RETURNS public.service_calls
LANGUAGE plpgsql SET search_path = pg_catalog
AS $$
DECLARE
  cal public.service_calls%ROWTYPE;
BEGIN
  SELECT * INTO cal FROM public.service_calls AS x WHERE x.id = call;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  PERFORM public.operations_hold_visit(cal.visit_id, false);
  SELECT * INTO cal FROM public.service_calls AS x WHERE x.id = call FOR NO KEY UPDATE;
  IF cal.version <> expected_version THEN
    PERFORM public.operations_version_error('service_calls');
  END IF;
  RETURN cal;
END
$$;

-- OPEN → ACKNOWLEDGED (orders.manage).
CREATE FUNCTION acknowledge_call(call uuid, expected_version integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
AS $$
DECLARE
  actor uuid := public.operations_actor('orders.manage');
  cal public.service_calls%ROWTYPE;
BEGIN
  PERFORM public.operations_write_check(expected_version);
  cal := public.operations_hold_call(call, expected_version);
  IF cal.id IS NULL THEN
    RETURN NULL;
  END IF;
  IF cal.state <> 'OPEN' THEN
    PERFORM public.operations_transition_error('service_calls', cal.state, 'acknowledge');
  END IF;
  UPDATE public.service_calls AS x
  SET state = 'ACKNOWLEDGED', acknowledged_at = now(), acknowledged_by = actor
  WHERE x.id = call RETURNING * INTO cal;
  RETURN public.operations_call_json(cal);
END
$$;

-- OPEN or ACKNOWLEDGED → DONE (orders.manage).
CREATE FUNCTION finish_call(call uuid, expected_version integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
AS $$
DECLARE
  actor uuid := public.operations_actor('orders.manage');
  cal public.service_calls%ROWTYPE;
BEGIN
  PERFORM public.operations_write_check(expected_version);
  cal := public.operations_hold_call(call, expected_version);
  IF cal.id IS NULL THEN
    RETURN NULL;
  END IF;
  IF NOT public.call_transition_allowed(cal.state, 'DONE') THEN
    PERFORM public.operations_transition_error('service_calls', cal.state, 'finish');
  END IF;
  UPDATE public.service_calls AS x SET state = 'DONE', done_at = now(), done_by = actor
  WHERE x.id = call RETURNING * INTO cal;
  RETURN public.operations_call_json(cal);
END
$$;

-- ---------------------------------------------------------------------------------------------
-- Visits

-- Staff open a STAFF or STAY visit at a point (orders.manage). One open visit per point
-- (visits_one_open); the point and its chain must be live (visits_live_point).
CREATE FUNCTION open_visit(point uuid, visit_mode text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
AS $$
DECLARE
  actor uuid := public.operations_actor('orders.manage');
  vis public.visits%ROWTYPE;
BEGIN
  PERFORM public.operations_write_check(0);
  IF visit_mode IS NULL OR visit_mode NOT IN ('STAFF', 'STAY') THEN
    RAISE EXCEPTION 'staff open STAFF or STAY visits'
      USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'visits_staff_mode';
  END IF;
  PERFORM 1 FROM public.service_points AS p WHERE p.id = point;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  INSERT INTO public.visits (tenant_id, id, point_id, mode, opened_by)
  VALUES (public.current_tenant(), gen_random_uuid(), point, visit_mode, actor)
  RETURNING * INTO vis;
  RETURN public.operations_visit_json(vis);
END
$$;

-- Closes a visit (orders.manage). Refused while a round waits for a decision or a ticket is not
-- finished (visits_busy, raised by the close_guard trigger of 0009), unless `force`
-- (orders.void): then waiting rounds are rejected and the active items of live tickets voided,
-- all with the reason. An amount still due at the till needs a reason (visits_close_reason;
-- approved room charges are not due here); stage G makes this stricter.
CREATE FUNCTION close_visit(visit uuid, expected_version integer, reason text DEFAULT NULL,
  force boolean DEFAULT false) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
AS $$
DECLARE
  actor uuid := public.operations_actor(CASE WHEN force THEN 'orders.void' ELSE 'orders.manage' END);
  why text := public.operations_reason(reason, coalesce(force, false));
  vis public.visits%ROWTYPE;
  waiting record;
  ids uuid[];
  nos integer[];
BEGIN
  PERFORM public.operations_write_check(expected_version);
  SELECT * INTO vis FROM public.visits AS x WHERE x.id = visit FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  IF vis.version <> expected_version THEN
    PERFORM public.operations_version_error('visits');
  END IF;
  IF vis.closed_at IS NOT NULL THEN
    RAISE EXCEPTION 'the visit is closed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'visits_closed';
  END IF;
  IF coalesce(force, false) THEN
    FOR waiting IN
      SELECT r.id FROM public.rounds AS r
      WHERE (r.tenant_id, r.visit_id) = (vis.tenant_id, vis.id)
        AND (r.state IN ('AWAITING_STAFF', 'AWAITING_ROOM_APPROVAL', 'AWAITING_PAYMENT')
          OR EXISTS (SELECT 1 FROM public.tickets AS t
                     WHERE (t.tenant_id, t.round_id) = (r.tenant_id, r.id)
                       AND t.state IN ('NEW', 'IN_PROGRESS', 'READY')))
      ORDER BY r.id
    LOOP
      PERFORM 1 FROM public.rounds AS r WHERE r.id = waiting.id FOR NO KEY UPDATE;
      UPDATE public.rounds AS r
      SET state = 'REJECTED', ended_at = now(), ended_by = actor, end_reason = why
      WHERE r.id = waiting.id
        AND r.state IN ('AWAITING_STAFF', 'AWAITING_ROOM_APPROVAL', 'AWAITING_PAYMENT');
      SELECT coalesce(array_agg(i.ticket_id), '{}'), coalesce(array_agg(i.item_no), '{}')
        INTO ids, nos
      FROM public.ticket_items AS i
      JOIN public.tickets AS t ON (t.tenant_id, t.id) = (i.tenant_id, i.ticket_id)
      WHERE (i.tenant_id, i.round_id) = (vis.tenant_id, waiting.id) AND i.status = 'ACTIVE'
        AND t.state IN ('NEW', 'IN_PROGRESS', 'READY');
      IF cardinality(ids) > 0 THEN
        PERFORM public.operations_void_items(waiting.id, ids, nos, why, actor);
      END IF;
    END LOOP;
  END IF;
  UPDATE public.visits AS x
  SET closed_at = greatest(clock_timestamp(), x.last_activity_at), closed_by = actor,
      close_reason = why
  WHERE x.id = visit RETURNING * INTO vis;
  IF public.visit_due(vis.id) <> 0 AND why IS NULL THEN
    RAISE EXCEPTION 'closing with an amount due needs a reason'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'visits_close_reason';
  END IF;
  RETURN public.operations_visit_json(vis) || jsonb_build_object('dueMinor',
    public.visit_due(vis.id), 'roomChargeMinor', public.visit_room_charge(vis.id));
END
$$;

-- ---------------------------------------------------------------------------------------------
-- Stock stops (orders.manage): idempotent set and clear, no version.

CREATE FUNCTION set_stock_out(branch uuid, product text, stop_until timestamptz DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
AS $$
DECLARE
  actor uuid := public.operations_actor('orders.manage');
  stop public.branch_stock_outs%ROWTYPE;
BEGIN
  PERFORM public.operations_write_check(0);
  IF stop_until IS NOT NULL AND stop_until <= now() THEN
    RAISE EXCEPTION 'a stop ends in the future'
      USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'branch_stock_outs_until';
  END IF;
  PERFORM 1 FROM public.branches AS b WHERE b.id = branch;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  PERFORM 1 FROM public.products AS p WHERE p.id = product;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  INSERT INTO public.branch_stock_outs AS s (tenant_id, branch_id, product_id, until, created_by)
  VALUES (public.current_tenant(), branch, product, stop_until, actor)
  ON CONFLICT (tenant_id, branch_id, product_id)
    DO UPDATE SET until = EXCLUDED.until, created_by = EXCLUDED.created_by
  RETURNING * INTO stop;
  RETURN jsonb_build_object('branchId', stop.branch_id, 'productId', stop.product_id,
    'until', stop.until, 'createdBy', stop.created_by, 'createdAt', stop.created_at);
END
$$;

CREATE FUNCTION clear_stock_out(branch uuid, product text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
AS $$
DECLARE
  actor uuid := public.operations_actor('orders.manage');
BEGIN
  PERFORM public.operations_write_check(0);
  PERFORM 1 FROM public.branches AS b WHERE b.id = branch;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  DELETE FROM public.branch_stock_outs AS s WHERE s.branch_id = branch AND s.product_id = product;
  RETURN jsonb_build_object('branchId', branch, 'productId', product, 'removed', FOUND);
END
$$;

-- ---------------------------------------------------------------------------------------------
-- Stations and routes (stations.write)

CREATE FUNCTION create_station(branch uuid, station_name text, station_position integer DEFAULT 0)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
AS $$
DECLARE
  actor uuid := public.operations_actor('stations.write');
  sta public.stations%ROWTYPE;
BEGIN
  PERFORM public.operations_write_check(0);
  PERFORM 1 FROM public.branches AS b WHERE b.id = branch AND b.archived_at IS NULL FOR SHARE;
  IF NOT FOUND THEN
    IF EXISTS (SELECT 1 FROM public.branches AS b WHERE b.id = branch) THEN
      RAISE EXCEPTION 'the branch is archived'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'stations_live_branch';
    END IF;
    RETURN NULL;
  END IF;
  IF (SELECT count(*) FROM public.stations AS s WHERE s.branch_id = branch
        AND s.archived_at IS NULL) >= 20 THEN
    RAISE EXCEPTION 'a branch has at most 20 stations'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'stations_limit';
  END IF;
  INSERT INTO public.stations (tenant_id, id, branch_id, name, position)
  VALUES (public.current_tenant(), gen_random_uuid(), branch, btrim(station_name),
    coalesce(station_position, 0))
  RETURNING * INTO sta;
  RETURN public.operations_station_json(sta);
END
$$;

CREATE FUNCTION update_station(station uuid, expected_version integer, station_name text,
  station_position integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
AS $$
DECLARE
  actor uuid := public.operations_actor('stations.write');
  sta public.stations%ROWTYPE;
BEGIN
  PERFORM public.operations_write_check(expected_version);
  SELECT * INTO sta FROM public.stations AS s WHERE s.id = station FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  IF sta.version <> expected_version THEN
    PERFORM public.operations_version_error('stations');
  END IF;
  UPDATE public.stations AS s
  SET name = coalesce(btrim(station_name), s.name), position = coalesce(station_position, s.position)
  WHERE s.id = station RETURNING * INTO sta;
  RETURN public.operations_station_json(sta);
END
$$;

-- Archived only without routes and live tickets (stations_routed, stations_busy).
CREATE FUNCTION archive_station(station uuid, expected_version integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
AS $$
DECLARE
  actor uuid := public.operations_actor('stations.write');
  sta public.stations%ROWTYPE;
BEGIN
  PERFORM public.operations_write_check(expected_version);
  SELECT * INTO sta FROM public.stations AS s WHERE s.id = station FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  IF sta.version <> expected_version THEN
    PERFORM public.operations_version_error('stations');
  END IF;
  IF sta.archived_at IS NULL THEN
    UPDATE public.stations AS s SET archived_at = now() WHERE s.id = station RETURNING * INTO sta;
  END IF;
  RETURN public.operations_station_json(sta);
END
$$;

-- Routes a key (NULL: any key) in an area (NULL: any area) of a branch to one of its stations.
CREATE FUNCTION set_station_route(branch uuid, area uuid, key_name text, station uuid)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
AS $$
DECLARE
  actor uuid := public.operations_actor('stations.write');
  route public.station_routes%ROWTYPE;
BEGIN
  PERFORM public.operations_write_check(0);
  PERFORM 1 FROM public.branches AS b WHERE b.id = branch;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  PERFORM 1 FROM public.stations AS s WHERE s.id = station AND s.branch_id = branch;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  IF area IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.areas AS a
      WHERE a.id = area AND a.branch_id = branch) THEN
    RETURN NULL;
  END IF;
  INSERT INTO public.station_routes AS r (tenant_id, id, branch_id, area_id, routing_key,
    station_id)
  VALUES (public.current_tenant(), gen_random_uuid(), branch, area, key_name, station)
  ON CONFLICT ON CONSTRAINT station_routes_once DO UPDATE SET station_id = EXCLUDED.station_id
  RETURNING * INTO route;
  RETURN jsonb_build_object('id', route.id, 'branchId', route.branch_id, 'areaId', route.area_id,
    'routingKey', route.routing_key, 'stationId', route.station_id);
END
$$;

CREATE FUNCTION delete_station_route(branch uuid, area uuid, key_name text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
AS $$
DECLARE
  actor uuid := public.operations_actor('stations.write');
BEGIN
  PERFORM public.operations_write_check(0);
  PERFORM 1 FROM public.branches AS b WHERE b.id = branch;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  DELETE FROM public.station_routes AS r
  WHERE r.branch_id = branch AND r.area_id IS NOT DISTINCT FROM area
    AND r.routing_key IS NOT DISTINCT FROM key_name;
  RETURN jsonb_build_object('branchId', branch, 'areaId', area, 'routingKey', key_name,
    'removed', FOUND);
END
$$;

-- ---------------------------------------------------------------------------------------------
-- Read models (orders.read). Each answers NULL for a branch or visit it cannot see, and carries
-- the feed position `seq` it was taken at, from the same snapshot.

CREATE FUNCTION list_stations(branch uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
AS $$
DECLARE
  actor uuid := public.operations_actor('orders.read');
BEGIN
  PERFORM 1 FROM public.branches AS b WHERE b.id = branch;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  RETURN jsonb_build_object('seq', public.feed_head(branch),
    'stations', coalesce((SELECT jsonb_agg(public.operations_station_json(s)
        ORDER BY s.position, s.created_at, s.id)
      FROM public.stations AS s WHERE s.branch_id = branch), '[]'),
    'routes', coalesce((SELECT jsonb_agg(jsonb_build_object('id', r.id, 'areaId', r.area_id,
        'routingKey', r.routing_key, 'stationId', r.station_id)
        ORDER BY r.area_id NULLS FIRST, r.routing_key NULLS FIRST)
      FROM public.station_routes AS r WHERE r.branch_id = branch), '[]'),
    'stockOuts', coalesce((SELECT jsonb_agg(jsonb_build_object('productId', o.product_id,
        'until', o.until, 'createdBy', o.created_by, 'createdAt', o.created_at)
        ORDER BY o.product_id)
      FROM public.branch_stock_outs AS o
      WHERE o.branch_id = branch AND (o.until IS NULL OR o.until > now())), '[]'));
END
$$;

-- Live tickets of a branch, optionally of one station, oldest first.
CREATE FUNCTION station_board(branch uuid, station uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
AS $$
DECLARE
  actor uuid := public.operations_actor('orders.read');
  tenant uuid := public.current_tenant();
BEGIN
  PERFORM 1 FROM public.branches AS b WHERE b.id = branch;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  RETURN jsonb_build_object('seq', public.feed_head(branch),
    'tickets', coalesce((SELECT jsonb_agg(public.operations_ticket_card(t)
        ORDER BY t.created_at, t.id)
      FROM public.tickets AS t
      WHERE t.tenant_id = tenant AND t.branch_id = branch
        AND (station IS NULL OR t.station_id = station)
        AND t.state IN ('NEW', 'IN_PROGRESS', 'READY')), '[]'));
END
$$;

-- What is ready to be served, and the open calls.
CREATE FUNCTION pass_board(branch uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
AS $$
DECLARE
  actor uuid := public.operations_actor('orders.read');
  tenant uuid := public.current_tenant();
BEGIN
  PERFORM 1 FROM public.branches AS b WHERE b.id = branch;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  RETURN jsonb_build_object('seq', public.feed_head(branch),
    'tickets', coalesce((SELECT jsonb_agg(public.operations_ticket_card(t)
        ORDER BY t.ready_at, t.id)
      FROM public.tickets AS t
      WHERE t.tenant_id = tenant AND t.branch_id = branch
        AND t.state = 'READY'), '[]'),
    'calls', coalesce((SELECT jsonb_agg(public.operations_call_json(c) || jsonb_build_object(
        'pointLabel', p.label) ORDER BY c.created_at, c.id)
      FROM public.service_calls AS c
      JOIN public.service_points AS p ON (p.tenant_id, p.id) = (c.tenant_id, c.point_id)
      WHERE c.tenant_id = tenant AND c.branch_id = branch
        AND c.state IN ('OPEN', 'ACKNOWLEDGED')), '[]'));
END
$$;

-- Rounds waiting for a decision (with their lines) and the open calls.
CREATE FUNCTION inbox(branch uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
AS $$
DECLARE
  actor uuid := public.operations_actor('orders.read');
  tenant uuid := public.current_tenant();
BEGIN
  PERFORM 1 FROM public.branches AS b WHERE b.id = branch;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  RETURN jsonb_build_object('seq', public.feed_head(branch),
    'rounds', coalesce((SELECT jsonb_agg(public.operations_round_json(r) || jsonb_build_object(
        'lines', (SELECT jsonb_agg(public.operations_line_json(l) ORDER BY l.position)
                  FROM public.lines AS l WHERE (l.tenant_id, l.round_id) = (r.tenant_id, r.id)))
        ORDER BY r.created_at, r.id)
      FROM public.rounds AS r
      WHERE r.tenant_id = tenant AND r.branch_id = branch
        AND r.state IN ('AWAITING_PAYMENT', 'AWAITING_ROOM_APPROVAL', 'AWAITING_STAFF')), '[]'),
    'calls', coalesce((SELECT jsonb_agg(public.operations_call_json(c) || jsonb_build_object(
        'pointLabel', p.label) ORDER BY c.created_at, c.id)
      FROM public.service_calls AS c
      JOIN public.service_points AS p ON (p.tenant_id, p.id) = (c.tenant_id, c.point_id)
      WHERE c.tenant_id = tenant AND c.branch_id = branch
        AND c.state IN ('OPEN', 'ACKNOWLEDGED')), '[]'));
END
$$;

-- The open bills of a branch.
CREATE FUNCTION open_visits(branch uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
AS $$
DECLARE
  actor uuid := public.operations_actor('orders.read');
  tenant uuid := public.current_tenant();
BEGIN
  PERFORM 1 FROM public.branches AS b WHERE b.id = branch;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  RETURN jsonb_build_object('seq', public.feed_head(branch),
    'visits', coalesce((SELECT jsonb_agg(public.operations_visit_json(v) || jsonb_build_object(
        'pointLabel', p.label,
        'currency', coalesce((SELECT r.currency FROM public.rounds AS r
                   WHERE (r.tenant_id, r.visit_id) = (v.tenant_id, v.id)
                   ORDER BY r.created_at, r.id LIMIT 1), b.currency),
        'rounds', (SELECT count(*) FROM public.rounds AS r
                   WHERE (r.tenant_id, r.visit_id) = (v.tenant_id, v.id)),
        'awaitingRounds', (SELECT count(*) FROM public.rounds AS r
                   WHERE (r.tenant_id, r.visit_id) = (v.tenant_id, v.id)
                     AND r.state IN ('AWAITING_PAYMENT', 'AWAITING_ROOM_APPROVAL',
                       'AWAITING_STAFF')),
        'liveTickets', (SELECT count(*) FROM public.tickets AS t
                   WHERE (t.tenant_id, t.visit_id) = (v.tenant_id, v.id)
                     AND t.state IN ('NEW', 'IN_PROGRESS', 'READY')),
        'openCalls', (SELECT count(*) FROM public.service_calls AS c
                   WHERE (c.tenant_id, c.visit_id) = (v.tenant_id, v.id)
                     AND c.state IN ('OPEN', 'ACKNOWLEDGED')),
        'spendMinor', public.visit_spend(v.id),
        'dueMinor', public.visit_due(v.id),
        'roomChargeMinor', public.visit_room_charge(v.id))
        ORDER BY v.opened_at, v.id)
      FROM public.visits AS v
      JOIN public.service_points AS p ON (p.tenant_id, p.id) = (v.tenant_id, v.point_id)
      JOIN public.branches AS b ON (b.tenant_id, b.id) = (v.tenant_id, v.branch_id)
      WHERE v.tenant_id = tenant AND v.branch_id = branch AND v.closed_at IS NULL), '[]'));
END
$$;

-- One bill: its rounds with lines, voids, tickets and settlements, what each guest session
-- ordered, its calls and what is due. Per round: dueMinor (round_due, refunds included since
-- stage G), payableMinor (round_payable), heldMinor (held by online payments under way),
-- `settlements` (every collection, oldest first) and `settlement` (the oldest, as in stage E).
-- One collection of a round (round_settlements), with the flags of the report: voided after it
-- was settled, or by the same person.
CREATE FUNCTION operations_settlement_json(s public.round_settlements) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog
AS $$
  SELECT jsonb_build_object('id', s.id, 'method', s.method, 'amountMinor', s.amount_minor,
    'reference', s.reference, 'source', s.source, 'paymentId', s.payment_id,
    'afterClose', s.after_close, 'recordedBy', s.recorded_by, 'recordedAt', s.recorded_at,
    'businessDay', s.business_day,
    'voidedAfter', EXISTS (SELECT 1 FROM public.line_voids AS v
      WHERE (v.tenant_id, v.round_id) = (s.tenant_id, s.round_id)
        AND v.voided_at >= s.recorded_at),
    'sameActorVoided', EXISTS (SELECT 1 FROM public.line_voids AS v
      WHERE (v.tenant_id, v.round_id) = (s.tenant_id, s.round_id)
        AND v.voided_by = s.recorded_by))
$$;

CREATE FUNCTION visit_detail(visit uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
AS $$
DECLARE
  actor uuid := public.operations_actor('orders.read');
  vis public.visits%ROWTYPE;
BEGIN
  SELECT * INTO vis FROM public.visits AS x WHERE x.id = visit;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  RETURN jsonb_build_object('seq', public.feed_head(vis.branch_id),
    'visit', public.operations_visit_json(vis),
    'currency', coalesce((SELECT r.currency FROM public.rounds AS r
      WHERE (r.tenant_id, r.visit_id) = (vis.tenant_id, vis.id)
      ORDER BY r.created_at, r.id LIMIT 1),
      (SELECT b.currency FROM public.branches AS b
       WHERE (b.tenant_id, b.id) = (vis.tenant_id, vis.branch_id))),
    'spendMinor', public.visit_spend(vis.id),
    'dueMinor', public.visit_due(vis.id),
    'payableMinor', public.visit_payable(vis.id),
    -- What the visit owes back (rounds that owe less than nothing), as the day-end report counts
    -- it; the panel's manual refund shows it instead of summing dues itself (G3).
    'refundDebtMinor', coalesce((SELECT sum(greatest(-public.round_due(r.id), 0))
      FROM public.rounds AS r WHERE (r.tenant_id, r.visit_id) = (vis.tenant_id, vis.id)), 0)::bigint,
    'roomChargeMinor', public.visit_room_charge(vis.id),
    'rounds', coalesce((SELECT jsonb_agg(public.operations_round_json(r) || jsonb_build_object(
        'dueMinor', public.round_due(r.id),
        'payableMinor', public.round_payable(r.id),
        'refundDebtMinor', greatest(-public.round_due(r.id), 0),
        'heldMinor', ledger.round_held(r.tenant_id, r.id),
        'roomChargeMinor', public.round_room_charge(r.id),
        'lines', (SELECT jsonb_agg(public.operations_line_json(l) ORDER BY l.position)
                  FROM public.lines AS l WHERE (l.tenant_id, l.round_id) = (r.tenant_id, r.id)),
        'tickets', coalesce((SELECT jsonb_agg(public.operations_ticket_json(t)
                    ORDER BY t.created_at, t.id)
                  FROM public.tickets AS t
                  WHERE (t.tenant_id, t.round_id) = (r.tenant_id, r.id)), '[]'),
        'settlement', (SELECT public.operations_settlement_json(s)
                  FROM public.round_settlements AS s
                  WHERE (s.tenant_id, s.round_id) = (r.tenant_id, r.id)
                  ORDER BY s.recorded_at, s.id LIMIT 1),
        'settlements', coalesce((SELECT jsonb_agg(public.operations_settlement_json(s)
                    ORDER BY s.recorded_at, s.id)
                  FROM public.round_settlements AS s
                  WHERE (s.tenant_id, s.round_id) = (r.tenant_id, r.id)), '[]'))
        ORDER BY r.created_at, r.id)
      FROM public.rounds AS r WHERE (r.tenant_id, r.visit_id) = (vis.tenant_id, vis.id)), '[]'),
    'guests', coalesce((SELECT jsonb_agg(jsonb_build_object('guestId', g.guest_id,
        'rounds', g.rounds, 'spendMinor', g.spend) ORDER BY g.first, g.guest_id)
      FROM (SELECT r.guest_id, count(*) AS rounds, min(r.created_at) AS first,
              sum(CASE WHEN r.state NOT IN ('REJECTED', 'WITHDRAWN', 'CANCELLED')
                THEN r.total_minor - coalesce((SELECT sum(v.amount_minor)
                  FROM public.line_voids AS v WHERE (v.tenant_id, v.round_id) = (r.tenant_id, r.id)),
                  0) ELSE 0 END) AS spend
            FROM public.rounds AS r WHERE (r.tenant_id, r.visit_id) = (vis.tenant_id, vis.id)
            GROUP BY r.guest_id) AS g), '[]'),
    'calls', coalesce((SELECT jsonb_agg(public.operations_call_json(c) ORDER BY c.created_at, c.id)
      FROM public.service_calls AS c
      WHERE (c.tenant_id, c.visit_id) = (vis.tenant_id, vis.id)), '[]'));
END
$$;

-- The changes after `after`, oldest first, at most `page_size` (1–500). `seq` is where the next
-- read continues: the last event returned (the head when none); `more` says the page was full
-- and further events exist. reset: the caller's position is gone (purged after 48 hours, or
-- ahead of the head after a restore): it reloads the full view and continues from that view's seq.
CREATE FUNCTION feed_read(branch uuid, after bigint, page_size integer DEFAULT 200)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
AS $$
DECLARE
  actor uuid := public.operations_actor('orders.read');
  tenant uuid := public.current_tenant();
  head bigint;
  events jsonb;
  last bigint;
BEGIN
  IF after IS NULL OR after < 0 OR page_size IS NULL OR page_size NOT BETWEEN 1 AND 500 THEN
    RAISE EXCEPTION 'after is a seq, page_size 1 to 500'
      USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'feed_read_range';
  END IF;
  PERFORM 1 FROM public.branches AS b WHERE b.id = branch;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  head := public.feed_head(branch);
  IF after > head OR (after < head AND NOT EXISTS (
      SELECT 1 FROM public.branch_feed AS f
      WHERE (f.tenant_id, f.branch_id, f.seq) = (tenant, branch, after + 1))) THEN
    RETURN jsonb_build_object('seq', head, 'reset', true, 'more', false, 'events', '[]'::jsonb);
  END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object('seq', e.seq, 'kind', e.kind,
        'entityId', e.entity_id, 'visitId', e.visit_id, 'stationId', e.station_id, 'at', e.at)
        ORDER BY e.seq), '[]'), max(e.seq)
    INTO events, last
  FROM (SELECT f.* FROM public.branch_feed AS f
        WHERE f.tenant_id = tenant AND f.branch_id = branch AND f.seq > after
          AND f.seq <= head
        ORDER BY f.seq LIMIT page_size) AS e;
  RETURN jsonb_build_object('seq', coalesce(last, head), 'reset', false,
    'more', coalesce(last, head) < head, 'events', events);
END
$$;

-- Where the feed of a branch stands now, without reading any event: `{seq}` (orders.read). A
-- live stream opened without a position starts here and sends only what follows. NULL: no such
-- branch for this tenant (404).
CREATE FUNCTION feed_position(branch uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
AS $$
DECLARE
  actor uuid := public.operations_actor('orders.read');
BEGIN
  PERFORM 1 FROM public.branches AS b WHERE b.id = branch;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  RETURN jsonb_build_object('seq', public.feed_head(branch));
END
$$;

-- ---------------------------------------------------------------------------------------------
-- Guest functions (qr_runtime). The guest is the session whose token hash the API sends; a round
-- or call of another session, visit or tenant is not found (NULL).

CREATE FUNCTION guest_session(session_hash text) RETURNS public.guests
LANGUAGE sql STABLE SET search_path = pg_catalog
AS $$
  SELECT g.* FROM public.guests AS g WHERE g.token_hash = session_hash AND g.expires_at > now()
$$;

-- The same session, only while its visit can still be used: open, and an AUTO visit not past its
-- idle deadline (the guest API's sessionAt asks the same first; this is the database's own check,
-- so reading or withdrawing never reaches a closed or idle visit, whoever calls).
CREATE FUNCTION guest_live_session(session_hash text) RETURNS public.guests
LANGUAGE sql STABLE SET search_path = pg_catalog
AS $$
  SELECT g.* FROM public.guests AS g
  JOIN public.visits AS v ON (v.tenant_id, v.id) = (g.tenant_id, g.visit_id)
  WHERE g.token_hash = session_hash AND g.expires_at > now() AND v.closed_at IS NULL
    AND (v.idle_minutes IS NULL OR public.idle_deadline(v.last_activity_at, v.idle_minutes) > now())
$$;

-- What a guest sees of one round.
CREATE FUNCTION guest_round_json(rnd public.rounds) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog
AS $$
  SELECT jsonb_build_object('id', rnd.id, 'number', rnd.number, 'state', rnd.state,
    'status', public.guest_round_status(rnd.state, ARRAY(
      SELECT t.state FROM public.tickets AS t
      WHERE (t.tenant_id, t.round_id) = (rnd.tenant_id, rnd.id))),
    'paymentMethod', rnd.payment_method, 'currency', rnd.currency,
    'totalMinor', rnd.total_minor,
    'voidedMinor', coalesce((SELECT sum(v.amount_minor) FROM public.line_voids AS v
      WHERE (v.tenant_id, v.round_id) = (rnd.tenant_id, rnd.id)), 0),
    'createdAt', rnd.created_at,
    'reason', CASE WHEN rnd.state IN ('REJECTED', 'CANCELLED') THEN rnd.end_reason END,
    'reasonCode', rnd.end_reason_code,
    'lines', (SELECT jsonb_agg(jsonb_build_object('position', l.position, 'name', l.name,
        'quantity', l.quantity, 'unitMinor', l.unit_minor, 'voided', EXISTS (
          SELECT 1 FROM public.line_voids AS v
          WHERE (v.tenant_id, v.round_id, v.line_position) = (l.tenant_id, l.round_id,
            l.position))) ORDER BY l.position)
      FROM public.lines AS l WHERE (l.tenant_id, l.round_id) = (rnd.tenant_id, rnd.id)))
$$;

-- What a guest sees of one service call: no staff identities.
CREATE FUNCTION guest_call_json(cal public.service_calls) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog
AS $$
  SELECT jsonb_build_object('id', cal.id, 'version', cal.version, 'kind', cal.kind,
    'state', cal.state, 'createdAt', cal.created_at, 'acknowledgedAt', cal.acknowledged_at)
$$;

-- Changes whenever anything the guest's answer shows changes: round and ticket versions, the
-- visit's calls still open or acknowledged (a call that ends drops out of the set), and since
-- stage G the visit's payments and their versions (ledger.guest_payments_token). Calls are the
-- table's, not the session's: any session of the visit sees them, as guest_create_call returns
-- the visit's open call of a kind and guest_withdraw_call takes back any call of the visit; no
-- other visit's call is ever counted. The API's ETag, cheap enough to answer a poll with 304
-- before building the list. NULL for a session that is unknown or expired, or whose visit closed
-- or went idle (as guest_rounds).
CREATE FUNCTION guest_rounds_token(session_hash text) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
AS $$
DECLARE
  me public.guests%ROWTYPE := public.guest_live_session(session_hash);
BEGIN
  IF me.id IS NULL THEN
    RETURN NULL;
  END IF;
  RETURN md5(coalesce((
    SELECT string_agg(r.id::text || '.' || r.version || coalesce((
        SELECT string_agg('.' || t.version, '' ORDER BY t.id) FROM public.tickets AS t
        WHERE (t.tenant_id, t.round_id) = (r.tenant_id, r.id)), ''), ',' ORDER BY r.created_at, r.id)
    FROM public.rounds AS r WHERE (r.tenant_id, r.guest_id) = (me.tenant_id, me.id)), '')
    || '|' || coalesce((
    SELECT string_agg(c.id::text || '.' || c.version, ',' ORDER BY c.created_at, c.id)
    FROM public.service_calls AS c
    WHERE (c.tenant_id, c.visit_id) = (me.tenant_id, me.visit_id)
      AND c.state IN ('OPEN', 'ACKNOWLEDGED')), '')
    || '|' || ledger.guest_payments_token(me.tenant_id, me.visit_id));
END
$$;

-- The session's own rounds, oldest first, the visit's open or acknowledged calls, oldest first,
-- and the token above.
CREATE FUNCTION guest_rounds(session_hash text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
AS $$
DECLARE
  me public.guests%ROWTYPE := public.guest_live_session(session_hash);
BEGIN
  IF me.id IS NULL THEN
    RETURN NULL;
  END IF;
  RETURN jsonb_build_object('token', public.guest_rounds_token(session_hash),
    'rounds', coalesce((SELECT jsonb_agg(public.guest_round_json(r) ORDER BY r.created_at, r.id)
      FROM public.rounds AS r WHERE (r.tenant_id, r.guest_id) = (me.tenant_id, me.id)), '[]'),
    'calls', coalesce((SELECT jsonb_agg(public.guest_call_json(c) ORDER BY c.created_at, c.id)
      FROM public.service_calls AS c
      WHERE (c.tenant_id, c.visit_id) = (me.tenant_id, me.visit_id)
        AND c.state IN ('OPEN', 'ACKNOWLEDGED')), '[]'));
END
$$;

-- The guest takes back its own round while it still waits (AWAITING_* → WITHDRAWN), unless an
-- online payment holds part of it (rounds_payment_in_progress, PAYMENT_IN_PROGRESS): the guest
-- gives up the payment first (docs/tahsilat.md "Çakışmalar").
CREATE FUNCTION guest_withdraw_round(session_hash text, round uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
AS $$
DECLARE
  me public.guests%ROWTYPE := public.guest_live_session(session_hash);
  rnd public.rounds%ROWTYPE;
BEGIN
  PERFORM public.operations_write_check(0);
  IF me.id IS NULL THEN
    RETURN NULL;
  END IF;
  SELECT * INTO rnd FROM public.rounds AS x
  WHERE x.id = round AND (x.tenant_id, x.guest_id) = (me.tenant_id, me.id);
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  PERFORM 1 FROM public.visits AS v WHERE v.id = rnd.visit_id FOR NO KEY UPDATE;
  SELECT * INTO rnd FROM public.rounds AS x WHERE x.id = round FOR NO KEY UPDATE;
  IF NOT public.round_transition_allowed(rnd.state, 'WITHDRAWN') THEN
    PERFORM public.operations_transition_error('rounds', rnd.state, 'withdraw');
  END IF;
  IF ledger.round_held(rnd.tenant_id, rnd.id) > 0 THEN
    RAISE EXCEPTION 'an online payment of this round is in progress'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'rounds_payment_in_progress';
  END IF;
  UPDATE public.rounds AS x SET state = 'WITHDRAWN', ended_at = now()
  WHERE x.id = round RETURNING * INTO rnd;
  RETURN public.guest_round_json(rnd);
END
$$;

-- A waiter or bill call for the session's visit, which must be open and not idle. A second
-- press while one of that kind is open returns the open one. A visit creates at most 10 calls in
-- 10 minutes (service_calls_rate; OPERATION_LIMITS in @qr/domain): calling and withdrawing in a
-- loop cannot flood the staff screens or the feed. The visit row lock serialises the count.
CREATE FUNCTION guest_create_call(session_hash text, call_kind text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
AS $$
DECLARE
  me public.guests%ROWTYPE := public.guest_session(session_hash);
  vis public.visits%ROWTYPE;
  cal public.service_calls%ROWTYPE;
BEGIN
  PERFORM public.operations_write_check(0);
  IF call_kind IS NULL OR call_kind NOT IN ('WAITER', 'BILL') THEN
    RAISE EXCEPTION 'unknown call kind'
      USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'service_calls_kind';
  END IF;
  IF me.id IS NULL THEN
    RETURN NULL;
  END IF;
  SELECT * INTO vis FROM public.visits AS v WHERE v.id = me.visit_id FOR NO KEY UPDATE;
  IF vis.closed_at IS NOT NULL OR (vis.idle_minutes IS NOT NULL
      AND public.idle_deadline(vis.last_activity_at, vis.idle_minutes) <= now()) THEN
    RAISE EXCEPTION 'calls need an open visit'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'service_calls_open_visit';
  END IF;
  SELECT * INTO cal FROM public.service_calls AS c
  WHERE (c.tenant_id, c.visit_id, c.kind) = (vis.tenant_id, vis.id, call_kind)
    AND c.state IN ('OPEN', 'ACKNOWLEDGED');
  IF NOT FOUND THEN
    IF (SELECT count(*) FROM public.service_calls AS c
        WHERE (c.tenant_id, c.visit_id) = (vis.tenant_id, vis.id)
          AND c.created_at > now() - interval '10 minutes') >= 10 THEN
      RAISE EXCEPTION 'too many calls from this visit'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'service_calls_rate';
    END IF;
    INSERT INTO public.service_calls (tenant_id, id, visit_id, guest_id, branch_id, point_id,
      kind)
    VALUES (vis.tenant_id, gen_random_uuid(), vis.id, me.id, vis.branch_id, vis.point_id,
      call_kind)
    RETURNING * INTO cal;
  END IF;
  RETURN public.operations_call_json(cal);
END
$$;

-- The guest takes back an OPEN call of its visit.
CREATE FUNCTION guest_withdraw_call(session_hash text, call uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
AS $$
DECLARE
  me public.guests%ROWTYPE := public.guest_live_session(session_hash);
  cal public.service_calls%ROWTYPE;
BEGIN
  PERFORM public.operations_write_check(0);
  IF me.id IS NULL THEN
    RETURN NULL;
  END IF;
  PERFORM 1 FROM public.service_calls AS c
  WHERE c.id = call AND (c.tenant_id, c.visit_id) = (me.tenant_id, me.visit_id);
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  PERFORM 1 FROM public.visits AS v WHERE v.id = me.visit_id FOR NO KEY UPDATE;
  SELECT * INTO cal FROM public.service_calls AS c WHERE c.id = call FOR NO KEY UPDATE;
  IF cal.state <> 'OPEN' THEN
    PERFORM public.operations_transition_error('service_calls', cal.state, 'withdraw');
  END IF;
  UPDATE public.service_calls AS c SET state = 'WITHDRAWN', withdrawn_at = now()
  WHERE c.id = call RETURNING * INTO cal;
  RETURN public.operations_call_json(cal);
END
$$;

-- ---------------------------------------------------------------------------------------------
-- Grants. Nothing is executable by PUBLIC (default privileges, 0001_foundation.sql); these are
-- revoked again by name so the list here is the whole story.

REVOKE ALL ON FUNCTION round_transition_allowed(text, text), ticket_transition_allowed(text, text),
  call_transition_allowed(text, text), guest_round_status(text, text[]),
  business_day(timestamptz, text), stations_guard(), station_routes_guard(),
  branches_default_station(), route_station(uuid, uuid, uuid, text), round_business_day(),
  round_settlements_insert(),
  round_transition(), ticket_transition(), ticket_items_guard(), round_value(uuid),
  round_due(uuid), round_room_charge(uuid), visit_due(uuid), visit_room_charge(uuid),
  visit_spend(uuid), service_call_transition(), lines_stock_check(),
  visits_version(), round_release_tickets(uuid, uuid), round_changed(), release_round(),
  ticket_ended(), line_voided_event(), branch_feed_sealed(), round_initial_state(),
  outbox_dedupe(),
  operations_may(text), operations_actor(text), operations_write_check(integer),
  operations_reason(text, boolean), operations_hold_visit(uuid, boolean),
  operations_version_error(text), operations_transition_error(text, text, text),
  feed_head(uuid), operations_round_json(rounds), operations_ticket_json(tickets),
  operations_call_json(service_calls), operations_visit_json(visits),
  operations_station_json(stations), operations_line_json(lines),
  operations_ticket_card(tickets), operations_settlement_json(round_settlements),
  operations_void_items(uuid, uuid[], integer[], text, uuid, boolean),
  operations_hold_round(uuid, integer, boolean), operations_hold_ticket(uuid, integer),
  operations_hold_call(uuid, integer), guest_session(text), guest_live_session(text),
  guest_round_json(rounds), guest_call_json(service_calls)
  FROM PUBLIC;
-- qr_directory closes a visit's calls (visit_closed), which runs the call transition rule.
GRANT EXECUTE ON FUNCTION call_transition_allowed(text, text) TO qr_directory;
-- qr_staff: the staff API.
GRANT EXECUTE ON FUNCTION accept_round(uuid, integer), reject_round(uuid, integer, text),
  cancel_round(uuid, integer, text),
  record_manual_settlement(uuid, integer, text, bigint, text, boolean),
  approve_room_round(uuid, integer, text), advance_ticket(uuid, integer),
  revert_ticket(uuid, integer), cancel_ticket(uuid, integer, text),
  void_ticket_item(uuid, integer, integer, text), acknowledge_call(uuid, integer),
  finish_call(uuid, integer), open_visit(uuid, text),
  close_visit(uuid, integer, text, boolean), set_stock_out(uuid, text, timestamptz),
  clear_stock_out(uuid, text), create_station(uuid, text, integer),
  update_station(uuid, integer, text, integer), archive_station(uuid, integer),
  set_station_route(uuid, uuid, text, uuid), delete_station_route(uuid, uuid, text),
  list_stations(uuid), station_board(uuid, uuid), pass_board(uuid), inbox(uuid),
  open_visits(uuid), visit_detail(uuid), feed_read(uuid, bigint, integer),
  feed_position(uuid) TO qr_staff;

-- qr_runtime: the guest API. visit_spend is an invoker function over rounds and line_voids;
-- the order path reads stock stops (menu and order checks, lines_stock_check).
GRANT EXECUTE ON FUNCTION guest_rounds_token(text), guest_rounds(text),
  guest_withdraw_round(text, uuid), guest_create_call(text, text),
  guest_withdraw_call(text, uuid), visit_spend(uuid) TO qr_runtime;
GRANT SELECT ON line_voids, branch_stock_outs TO qr_runtime;
