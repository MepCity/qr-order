-- The payment functions (docs/tahsilat.md, contract in its "G1 sözleşmesi" section): what guests,
-- staff, the payments service, the hooks endpoint, the cleanup job and the platform call. The
-- tables, the rules every writer is bound by and the bridges are in 0011_payments.sql.
--
-- Every function here belongs to qr_ledger (hand-over at the end), is SECURITY DEFINER with
-- search_path pg_catalog, pg_temp, and reaches the order tables only through the bridges. A row
-- of another tenant is never found: the function returns NULL (404). Writes run under READ
-- COMMITTED only (operations_read_committed, 409 TRY_AGAIN) and lock in the order of 0011:
-- visit, payment, rounds. Staff functions ask the live session (ledger.staff_actor) as stage E
-- does; service functions refuse any session but qr_payments, the hook functions any but
-- qr_hooks, on top of the grants. The payments service calls each of its functions in a
-- transaction of its own (they enter a row's tenant for the rest of the transaction) and talks to
-- a provider only after the claiming transaction committed (docs/tahsilat.md "G1 sözleşmesi").

-- ---------------------------------------------------------------------------------------------
-- Shared helpers

-- The staff user performing `action` in the tenant it works in, or insufficient_privilege (403).
CREATE FUNCTION ledger.staff_actor(action text) RETURNS uuid
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  ctx record;
BEGIN
  IF session_user = 'qr_staff' THEN
    SELECT c.user_id, c.tenant_id, c.role INTO ctx FROM identity.staff_context() AS c;
    IF FOUND AND ctx.tenant_id IS NOT NULL AND identity.permits(ctx.role, action) THEN
      RETURN ctx.user_id;
    END IF;
  END IF;
  RAISE EXCEPTION 'this needs %', action USING ERRCODE = 'insufficient_privilege';
END
$$;

-- Only the session of `role` (the service or the hooks endpoint) gets past this.
CREATE FUNCTION ledger.session_check(role text) RETURNS void
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF session_user <> role THEN
    RAISE EXCEPTION 'only % calls this', role USING ERRCODE = 'insufficient_privilege';
  END IF;
END
$$;

CREATE FUNCTION ledger.write_check() RETURNS void
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'payments run under READ COMMITTED only'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'operations_read_committed';
  END IF;
END
$$;

-- A staff reason as stored: trimmed, 1–200 characters (operations_reason in 0010).
CREATE FUNCTION ledger.reason(reason text) RETURNS text
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  trimmed text := NULLIF(btrim(reason), '');
BEGIN
  IF trimmed IS NULL THEN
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

CREATE FUNCTION ledger.fail(constraint_name text, message text,
  code text DEFAULT 'check_violation') RETURNS void
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION '%', message USING ERRCODE = code, CONSTRAINT = constraint_name;
END
$$;

-- Whether a service write may touch a row the claims lease out: with a token, only the holder of
-- that token (the row's lease may have run out, as long as nobody claimed it since); without
-- one, only a row nobody holds now. Anything else is a stale claimer: the caller gets the named
-- result STALE and nothing changes.
CREATE FUNCTION ledger.claim_ok(row_token uuid, row_until timestamptz, given uuid)
RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE WHEN given IS NOT NULL THEN given = row_token
              ELSE row_until IS NULL OR row_until < now() END
$$;

-- The wait of the n-th deferral (PAYMENT_LIMITS.deferral): min(600, 10 · 2^n) seconds.
CREATE FUNCTION ledger.backoff(deferrals integer) RETURNS interval
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp
AS $$
  SELECT make_interval(secs => least(600, 10 * power(2, least(greatest(deferrals, 0), 10))))
$$;

-- A page size of the staff lists: 1–100 (default 50).
CREATE FUNCTION ledger.page_size(requested integer) RETURNS integer
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF requested IS NULL OR requested < 1 OR requested > 100 THEN
    PERFORM ledger.fail('payments_page', 'a page has 1 to 100 rows', 'invalid_parameter_value');
  END IF;
  RETURN requested;
END
$$;

-- ---------------------------------------------------------------------------------------------
-- JSON shapes (camelCase, as the API answers)

-- What the guest sees of one of its visit's payments: no provider reference, no order code, no
-- account; the redirect only while the payment waits at the provider.
CREATE FUNCTION ledger.guest_payment_json(p ledger.payments) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_build_object('id', p.id, 'version', p.version, 'state', p.state,
    'scope', p.scope, 'roundId', p.scope_round_id, 'amountMinor', p.amount_minor,
    'currency', p.currency, 'createdAt', p.created_at, 'expiresAt', p.expires_at,
    'returnCode', p.return_code,
    'redirect', CASE WHEN p.state = 'PENDING' THEN p.redirect END,
    'cancelRequested', p.cancel_requested_at IS NOT NULL)
$$;

CREATE FUNCTION ledger.refund_json(f ledger.refunds) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_build_object('id', f.id, 'version', f.version, 'state', f.state,
    'source', f.source, 'method', f.method, 'paymentId', f.payment_id, 'branchId', f.branch_id,
    'visitId', f.visit_id, 'amountMinor', f.amount_minor,
    'unallocatedMinor', f.unallocated_minor, 'currency', f.currency,
    'reasonCode', f.reason_code, 'reason', f.reason, 'reference', f.reference,
    'requestedBy', f.requested_by, 'providerRef', f.provider_ref, 'createdAt', f.created_at,
    'businessDay', f.business_day, 'sentAt', f.sent_at, 'completedAt', f.completed_at,
    'completedDay', f.completed_day, 'resolvedBy', f.resolved_by,
    'resolutionReason', f.resolution_reason,
    'allocations', coalesce((SELECT jsonb_agg(jsonb_build_object('roundId', a.round_id,
        'amountMinor', a.amount_minor) ORDER BY a.round_id)
      FROM ledger.refund_allocations AS a
      WHERE (a.tenant_id, a.refund_id) = (f.tenant_id, f.id)), '[]'))
$$;

-- What staff see of a payment; `holds` are its scope (released once it ended); `inProgress`:
-- still under way within its bound (ledger.within_bound), what holds and visit_paying count.
CREATE FUNCTION ledger.payment_json(p ledger.payments) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_build_object('id', p.id, 'version', p.version, 'state', p.state,
    'scope', p.scope, 'roundId', p.scope_round_id, 'prepaid', p.prepaid,
    'branchId', p.branch_id, 'visitId', p.visit_id, 'amountMinor', p.amount_minor,
    'currency', p.currency, 'orderCode', p.order_code, 'providerRef', p.provider_ref,
    'createdAt', p.created_at, 'businessDay', p.business_day, 'expiresAt', p.expires_at,
    'openedAt', p.opened_at, 'endedAt', p.ended_at, 'capturedAt', p.captured_at,
    'capturedDay', p.captured_day, 'late', p.late, 'afterClose', p.after_close,
    'capturedMinor', p.captured_minor, 'capturedCurrency', p.captured_currency,
    'unallocatedMinor', p.unallocated_minor, 'cancelRequestedAt', p.cancel_requested_at,
    'outcomeEventId', p.outcome_event_id,
    'inProgress', p.state IN ('CREATED', 'PENDING') AND ledger.within_bound(p.expires_at),
    'refundedMinor', (SELECT coalesce(sum(f.amount_minor), 0) FROM ledger.refunds AS f
      WHERE (f.tenant_id, f.payment_id) = (p.tenant_id, p.id) AND f.state = 'SUCCEEDED'),
    'refundingMinor', (SELECT coalesce(sum(f.amount_minor), 0) FROM ledger.refunds AS f
      WHERE (f.tenant_id, f.payment_id) = (p.tenant_id, p.id)
        AND f.state IN ('REQUESTED', 'SENDING', 'UNKNOWN')),
    'holds', coalesce((SELECT jsonb_agg(jsonb_build_object('roundId', h.round_id,
        'amountMinor', h.amount_minor, 'released', h.released_at IS NOT NULL)
        ORDER BY h.position)
      FROM ledger.payment_holds AS h
      WHERE (h.tenant_id, h.payment_id) = (p.tenant_id, p.id)), '[]'))
$$;

-- What staff see of an account, with what the panel shows of its health: whether its provider and
-- mode are enabled on the platform, its unprocessed notifications, its last reconciled day and the
-- time of its last ACCOUNT_UNUSABLE finding (the service could not use it). Never the credential.
CREATE FUNCTION ledger.account_json(a ledger.payment_accounts) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_build_object('id', a.id, 'version', a.version, 'provider', a.provider,
    'mode', a.mode, 'keyVersion', a.key_version, 'credentialVersion', a.credential_version,
    'buyerFields', to_jsonb(a.buyer_fields), 'fingerprint', a.fingerprint,
    'createdAt', a.created_at, 'updatedAt', a.updated_at, 'disabledAt', a.disabled_at,
    'credentialPurged', a.credential IS NULL,
    'enabled', ledger.mode_enabled(a.provider, a.mode),
    'receivedEvents', (SELECT count(*) FROM ledger.payment_events AS e
      WHERE e.account_id = a.id AND e.state = 'RECEIVED'),
    'reconciledThrough', (SELECT r.reconciled_through FROM ledger.reconciliation_state AS r
      WHERE r.account_id = a.id),
    'unusableAt', (SELECT max(f.created_at) FROM ledger.reconciliation_findings AS f
      WHERE (f.tenant_id, f.account_id) = (a.tenant_id, a.id) AND f.kind = 'ACCOUNT_UNUSABLE'))
$$;

-- What staff see of a reconciliation finding (list_findings, payment_detail). refundState: the
-- state its refund is in now (NULL without one), so a REFUND_UNRESOLVED finding whose refund
-- staff settled (resolve_refund) reads as closed; findings themselves are never changed.
CREATE FUNCTION ledger.finding_json(f ledger.reconciliation_findings) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_build_object('id', f.id, 'kind', f.kind, 'accountId', f.account_id,
    'paymentId', f.payment_id, 'refundId', f.refund_id, 'branchId', f.branch_id,
    'providerRef', f.provider_ref, 'businessDay', f.business_day, 'details', f.details,
    'createdAt', f.created_at,
    'refundState', (SELECT r.state FROM ledger.refunds AS r
      WHERE (r.tenant_id, r.id) = (f.tenant_id, f.refund_id)))
$$;

-- What the payments service needs back from a write.
CREATE FUNCTION ledger.service_json(p ledger.payments, result text) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_build_object('result', result, 'id', p.id, 'state', p.state,
    'version', p.version, 'capturedMinor', p.captured_minor,
    'capturedCurrency', p.captured_currency, 'unallocatedMinor', p.unallocated_minor)
$$;

-- A finding about a payment, once per dedupe key (record_outcome, complete_refund). The caller
-- is in the payment's tenant.
CREATE FUNCTION ledger.add_finding(pay ledger.payments, kind text, dedupe text,
  reference text DEFAULT NULL, details jsonb DEFAULT '{}', refund uuid DEFAULT NULL)
RETURNS void
LANGUAGE sql VOLATILE SET search_path = pg_catalog, pg_temp
AS $$
  INSERT INTO ledger.reconciliation_findings (tenant_id, account_id, kind, payment_id, refund_id,
    provider_ref, business_day, details, dedupe_key)
  VALUES (pay.tenant_id, pay.account_id, kind, pay.id, refund,
    coalesce(reference, pay.provider_ref), pay.business_day, details, dedupe)
  ON CONFLICT ON CONSTRAINT reconciliation_findings_dedupe DO NOTHING
$$;

-- ---------------------------------------------------------------------------------------------
-- Ending a payment

-- Ends a payment under way unpaid (FAILED, EXPIRED, CANCELLED), its holds with it
-- (payments_release_holds), and rejects, in the same transaction and by nobody, the prepaid round
-- it was paying, unless another payment under way still holds that round (docs/tahsilat.md
-- "Çakışmalar"). The caller holds the visit and the payment, and is in the payment's tenant.
-- `event`: the stored notification the outcome came from, if any.
CREATE FUNCTION ledger.end_unpaid(pay ledger.payments, outcome text, code text,
  event uuid DEFAULT NULL)
RETURNS ledger.payments
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  ended ledger.payments%ROWTYPE;
BEGIN
  UPDATE ledger.payments AS p
  SET state = outcome, ended_at = now(), buyer_sealed = NULL, buyer_key_version = NULL,
      claimed_until = NULL, check_requested_at = NULL, outcome_event_id = event
  WHERE (p.tenant_id, p.id) = (pay.tenant_id, pay.id)
  RETURNING * INTO ended;
  IF ended.prepaid AND ledger.round_held(ended.tenant_id, ended.scope_round_id) = 0 THEN
    PERFORM public.ledger_reject_round(ended.tenant_id, ended.scope_round_id, code);
  END IF;
  RETURN ended;
END
$$;

-- ---------------------------------------------------------------------------------------------
-- Guest functions (qr_runtime). The session hash is the guest API's; the tenant is qr.tenant.

-- What a scope may still be paid, round by round, oldest first: what each may be paid less what
-- payments under way hold of it. OWN and TABLE cover accepted and completed rounds (of the
-- session, of the visit); ROUND one round of the session, which may also be waiting for payment
-- (its prepayment). Rounds with nothing available are left out. The caller holds the visit
-- (and with `lock` the rounds) when it is about to hold money.
CREATE FUNCTION ledger.scope_rounds(tenant uuid, visit uuid, guest uuid, pay_scope text,
  round uuid, lock boolean)
RETURNS TABLE (round_id uuid, state text, currency text, payable_minor bigint,
  available_minor bigint)
LANGUAGE sql VOLATILE SET search_path = pg_catalog, pg_temp
AS $$
  SELECT x.id, x.state, x.currency, x.payable_minor, x.payable_minor - ledger.round_held(tenant, x.id)
  FROM public.ledger_rounds(tenant, visit, lock) AS x
  WHERE CASE pay_scope
          WHEN 'ROUND' THEN x.id = round AND x.guest_id = guest
            AND x.state IN ('AWAITING_PAYMENT', 'ACCEPTED', 'COMPLETED')
          WHEN 'OWN' THEN x.guest_id = guest AND x.state IN ('ACCEPTED', 'COMPLETED')
          WHEN 'TABLE' THEN x.state IN ('ACCEPTED', 'COMPLETED')
          ELSE false END
    AND x.payable_minor - ledger.round_held(tenant, x.id) > 0
$$;

-- Starts an online payment for the session's visit (docs/tahsilat.md "Misafir akışları"):
-- scope OWN, TABLE or ROUND (`round`); `amount` NULL pays everything the scope may still be
-- paid, else that much of it, at least payment.minAmountMinor unless it pays everything, spread
-- over the scope's rounds oldest first. A prepaid round (waiting for payment) is paid in full.
-- Buyer data, sealed by the API, when the account's provider requires some (its buyer_fields,
-- shown in guest_bill: required then, payments_buyer_required). Writes the payment (CREATED) and
-- its holds; the payments service opens the provider session (notify qr_payments).
-- The same request key returns the same payment (a different request with it: REQUEST_KEY_
-- REUSED). `exact`: `amount` is what the guest was shown as the scope's whole available amount
-- (guest_bill: ownAvailableMinor, tableAvailableMinor, a round's availableMinor); refused with
-- payments_amount_changed when that is no longer exactly what the scope may be paid, so a guest
-- never pays another amount than the one shown. Errors: see the contract.
CREATE FUNCTION ledger.guest_start_payment(session_hash text, request_key uuid, pay_scope text,
  round uuid DEFAULT NULL, amount bigint DEFAULT NULL, buyer bytea DEFAULT NULL,
  buyer_key_version integer DEFAULT NULL, exact boolean DEFAULT false) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  me record;
  vis record;
  cfg record;
  acct ledger.payment_accounts%ROWTYPE;
  pay ledger.payments%ROWTYPE;
  fp text;
  part record;
  total bigint := 0;
  prepaid boolean := false;
  scoped boolean := false;
  pay_currency text;
  wanted bigint;
  remaining bigint;
  share bigint;
  pos integer := 0;
BEGIN
  PERFORM ledger.write_check();
  SELECT * INTO me FROM public.ledger_guest(session_hash, true);
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  IF request_key IS NULL THEN
    PERFORM ledger.fail('payments_request_key_required', 'a request key is required',
      'invalid_parameter_value');
  END IF;
  IF pay_scope IS NULL OR pay_scope NOT IN ('OWN', 'TABLE', 'ROUND')
     OR (pay_scope = 'ROUND') <> (round IS NOT NULL) THEN
    PERFORM ledger.fail('payments_scope', 'scope OWN, TABLE or ROUND with its round',
      'invalid_parameter_value');
  END IF;
  IF (buyer IS NULL) <> (buyer_key_version IS NULL) THEN
    PERFORM ledger.fail('payments_buyer_data', 'sealed buyer data come with their key version',
      'invalid_parameter_value');
  END IF;
  IF exact IS NULL OR (exact AND amount IS NULL) THEN
    PERFORM ledger.fail('payments_scope', 'an exact payment names its amount',
      'invalid_parameter_value');
  END IF;
  fp := md5(concat_ws('|', pay_scope, round::text, amount::text)
    || CASE WHEN exact THEN '|exact' ELSE '' END);
  -- Lock order: the visit first; every start and every change of holds of the visit queues here.
  SELECT * INTO vis FROM public.ledger_visit(me.tenant_id, me.visit_id, true);
  IF vis.closed_at IS NOT NULL THEN
    PERFORM ledger.fail('visits_closed', 'the visit is closed');
  END IF;
  -- Seen after the lock: a request with this key that committed meanwhile.
  SELECT * INTO pay FROM ledger.payments AS p
  WHERE (p.tenant_id, p.visit_id, p.request_key)
    = (me.tenant_id, me.visit_id, guest_start_payment.request_key);
  IF FOUND THEN
    IF pay.fingerprint <> fp THEN
      PERFORM ledger.fail('payments_request_key_reused',
        'this request key was used for another payment');
    END IF;
    RETURN ledger.guest_payment_json(pay);
  END IF;
  SELECT * INTO cfg FROM public.ledger_point_payment(me.tenant_id, vis.point_id);
  SELECT * INTO acct FROM ledger.payment_accounts AS a
  WHERE a.tenant_id = me.tenant_id AND a.disabled_at IS NULL;
  -- Decision 58: the account's provider and mode must be enabled on the platform now.
  IF NOT coalesce(cfg.online, false) OR acct.id IS NULL
     OR NOT ledger.mode_enabled(acct.provider, acct.mode) THEN
    PERFORM ledger.fail('payments_online_disabled', 'online payment is not available here');
  END IF;
  IF cardinality(acct.buyer_fields) > 0 AND buyer IS NULL THEN
    PERFORM ledger.fail('payments_buyer_required', 'this provider needs the buyer''s details');
  END IF;
  IF (SELECT count(*) FROM ledger.payments AS p
      WHERE (p.tenant_id, p.visit_id) = (me.tenant_id, me.visit_id)
        AND p.state IN ('CREATED', 'PENDING')) >= 5
     OR (SELECT count(*) FROM ledger.payments AS p
         WHERE (p.tenant_id, p.visit_id) = (me.tenant_id, me.visit_id)
           AND p.created_at > now() - interval '10 minutes') >= 10 THEN
    PERFORM ledger.fail('payments_limit', 'too many payments for this visit');
  END IF;
  IF pay_scope = 'ROUND' THEN
    SELECT EXISTS (SELECT 1 FROM public.ledger_rounds(me.tenant_id, me.visit_id, false) AS x
                   WHERE x.id = round AND x.guest_id = me.guest_id) INTO scoped;
    IF NOT scoped THEN
      RETURN NULL;
    END IF;
  END IF;
  FOR part IN
    SELECT * FROM ledger.scope_rounds(me.tenant_id, me.visit_id, me.guest_id, pay_scope, round,
      true)
  LOOP
    total := total + part.available_minor;
    prepaid := prepaid OR part.state = 'AWAITING_PAYMENT';
    pay_currency := coalesce(pay_currency, part.currency);
  END LOOP;
  IF total <= 0 THEN
    PERFORM ledger.fail('payments_nothing_due', 'nothing left to pay in this scope');
  END IF;
  IF exact AND amount <> total THEN
    PERFORM ledger.fail('payments_amount_changed',
      'the amount shown is no longer what this scope may be paid');
  END IF;
  wanted := coalesce(amount, total);
  IF wanted <= 0 OR wanted > total OR (wanted < cfg.min_amount_minor AND wanted <> total)
     OR (prepaid AND wanted <> total) THEN
    PERFORM ledger.fail('payments_amount_range', 'the amount is outside what may be paid');
  END IF;
  INSERT INTO ledger.payments (tenant_id, branch_id, visit_id, guest_id, account_id, scope,
    scope_round_id, prepaid, amount_minor, currency, request_key, fingerprint, order_code,
    return_code, buyer_sealed, buyer_key_version, business_day, expires_at)
  VALUES (me.tenant_id, vis.branch_id, me.visit_id, me.guest_id, acct.id, pay_scope, round,
    prepaid, wanted, coalesce(pay_currency, vis.currency), request_key, fp,
    ledger.random_order_code(), ledger.random_token(), buyer, buyer_key_version,
    ledger.business_day(now(), vis.time_zone), now() + make_interval(mins => cfg.timeout_minutes))
  RETURNING * INTO pay;
  remaining := wanted;
  FOR part IN
    SELECT * FROM ledger.scope_rounds(me.tenant_id, me.visit_id, me.guest_id, pay_scope, round,
      false)
  LOOP
    EXIT WHEN remaining = 0;
    share := least(remaining, part.available_minor);
    INSERT INTO ledger.payment_holds (tenant_id, payment_id, visit_id, round_id, position,
      amount_minor)
    VALUES (me.tenant_id, pay.id, me.visit_id, part.round_id, pos, share);
    pos := pos + 1;
    remaining := remaining - share;
  END LOOP;
  RETURN ledger.guest_payment_json(pay);
END
$$;

-- One payment of the session's visit, by id or by its return code; NULL for any other.
CREATE FUNCTION ledger.guest_payment(session_hash text, payment uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  me record;
BEGIN
  SELECT * INTO me FROM public.ledger_guest(session_hash, false);
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  RETURN (SELECT ledger.guest_payment_json(p) FROM ledger.payments AS p
          WHERE (p.tenant_id, p.visit_id, p.id) = (me.tenant_id, me.visit_id, payment));
END
$$;

CREATE FUNCTION ledger.guest_payment_by_return(session_hash text, code text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  me record;
BEGIN
  SELECT * INTO me FROM public.ledger_guest(session_hash, false);
  IF NOT FOUND OR code IS NULL THEN
    RETURN NULL;
  END IF;
  RETURN (SELECT ledger.guest_payment_json(p) FROM ledger.payments AS p
          WHERE p.return_code = code AND (p.tenant_id, p.visit_id) = (me.tenant_id, me.visit_id));
END
$$;

-- The guest gives up a payment it started (decision 57; another guest of the visit finds
-- nothing). CREATED (no provider session yet) → CANCELLED at once: its holds end and a prepaid
-- round it was paying is rejected (PAYMENT_CANCELLED). PENDING (the guest may have paid at the
-- provider): only the request is recorded (cancel_requested_at, shown as cancelRequested) and the
-- payments service is woken; it asks the provider, closes the session where the adapter can,
-- and records CANCELLED or the capture (record_outcome). Again: the same answer. Any other ended
-- payment: payments_transition.
CREATE FUNCTION ledger.guest_cancel_payment(session_hash text, payment uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  me record;
  pay ledger.payments%ROWTYPE;
BEGIN
  PERFORM ledger.write_check();
  SELECT * INTO me FROM public.ledger_guest(session_hash, false);
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  PERFORM 1 FROM ledger.payments AS p
  WHERE (p.tenant_id, p.visit_id, p.id) = (me.tenant_id, me.visit_id, payment)
    AND p.guest_id = me.guest_id;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  PERFORM 1 FROM public.ledger_visit(me.tenant_id, me.visit_id, true);
  SELECT * INTO pay FROM ledger.payments AS p
  WHERE (p.tenant_id, p.id) = (me.tenant_id, payment) FOR UPDATE;
  IF pay.state = 'CANCELLED' THEN
    RETURN ledger.guest_payment_json(pay);
  END IF;
  IF pay.state = 'CREATED' THEN
    pay := ledger.end_unpaid(pay, 'CANCELLED', 'PAYMENT_CANCELLED');
    RETURN ledger.guest_payment_json(pay);
  END IF;
  IF pay.state <> 'PENDING' THEN
    PERFORM ledger.fail('payments_transition', 'the payment has ended');
  END IF;
  IF pay.cancel_requested_at IS NULL THEN
    -- A back-off in force no longer delays it: the guest is waiting.
    UPDATE ledger.payments AS p SET cancel_requested_at = now(), not_before = NULL
    WHERE (p.tenant_id, p.id) = (pay.tenant_id, pay.id) RETURNING * INTO pay;
    PERFORM pg_notify('qr_payments', 'PAYMENT');
  END IF;
  RETURN ledger.guest_payment_json(pay);
END
$$;

-- The guest's return page asks for its payment to be settled now (docs/tahsilat.md "G2b için
-- kesin kurallar"): a PENDING payment of the session's visit, found by its return code, is marked
-- for the payments service to ask the provider at once (claim_payments: ASK, any back-off
-- skipped), at most once per PAYMENT_LIMITS.checkEverySeconds; the service is woken. So a guest
-- whose notification never arrives does not wait for the expiry. Returns the payment as
-- guest_payment_by_return does; NULL for any other.
CREATE FUNCTION ledger.guest_check_payment(session_hash text, code text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  me record;
  pay ledger.payments%ROWTYPE;
BEGIN
  PERFORM ledger.write_check();
  SELECT * INTO me FROM public.ledger_guest(session_hash, false);
  IF NOT FOUND OR code IS NULL THEN
    RETURN NULL;
  END IF;
  SELECT * INTO pay FROM ledger.payments AS p
  WHERE p.return_code = code AND (p.tenant_id, p.visit_id) = (me.tenant_id, me.visit_id)
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  IF pay.state = 'PENDING' AND (pay.check_requested_at IS NULL
       OR pay.check_requested_at < now() - interval '30 seconds') THEN
    UPDATE ledger.payments AS p SET check_requested_at = now(), not_before = NULL
    WHERE (p.tenant_id, p.id) = (pay.tenant_id, pay.id) RETURNING * INTO pay;
    PERFORM pg_notify('qr_payments', 'PAYMENT');
  END IF;
  RETURN ledger.guest_payment_json(pay);
END
$$;

-- The return page of a guest with no session on the device (docs/tahsilat.md "Dönüş"): a guest
-- who paid in another browser, or whose device lost its session, still learns how the payment
-- ended. Found by its globally unique return code alone, before any tenant is known (the
-- return_lookup policy of 0011 admits exactly that row, for this lookup only), and answered only
-- for a payment created within the last 24 hours. Nothing that identifies anything: state, amount,
-- currency, expiry and version; no id, tenant, branch, visit, order code or redirect. A malformed,
-- unknown or older code, and, called in a tenant context, another tenant's code all give NULL. A
-- PENDING payment is marked for the payments service to ask the provider now, at most once per
-- 30 seconds, as guest_check_payment does; for that write the function enters the payment's
-- tenant for the rest of the transaction (the guest API calls it in a transaction of its own).
CREATE FUNCTION ledger.payment_by_return(code text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  outer_tenant uuid := ledger.current_tenant();
  pay ledger.payments%ROWTYPE;
  checked ledger.payments%ROWTYPE;
BEGIN
  PERFORM ledger.write_check();
  IF code IS NULL OR code !~ '^[A-Za-z0-9_-]{43}$' THEN
    RETURN NULL;
  END IF;
  PERFORM set_config('ledger.return_lookup', code, true);
  SELECT * INTO pay FROM ledger.payments AS p
  WHERE p.return_code = code AND p.created_at > now() - interval '24 hours';
  PERFORM set_config('ledger.return_lookup', '', true);
  IF pay.id IS NULL OR (outer_tenant IS NOT NULL AND pay.tenant_id <> outer_tenant) THEN
    RETURN NULL;
  END IF;
  IF pay.state = 'PENDING' AND (pay.check_requested_at IS NULL
       OR pay.check_requested_at < now() - interval '30 seconds') THEN
    PERFORM set_config('qr.tenant', pay.tenant_id::text, true);
    UPDATE ledger.payments AS p SET check_requested_at = now(), not_before = NULL
    WHERE (p.tenant_id, p.id) = (pay.tenant_id, pay.id) AND p.state = 'PENDING'
      AND (p.check_requested_at IS NULL OR p.check_requested_at < now() - interval '30 seconds')
    RETURNING * INTO checked;
    IF checked.id IS NOT NULL THEN
      pay := checked;
      PERFORM pg_notify('qr_payments', 'PAYMENT');
    END IF;
  END IF;
  RETURN jsonb_build_object('state', pay.state, 'amountMinor', pay.amount_minor,
    'currency', pay.currency, 'expiresAt', pay.expires_at, 'version', pay.version);
END
$$;

-- The bill as the guest sees it (decision 50): its own rounds one by one, the rest of the table
-- as one total, what payments under way hold, whether online payment is available here and its
-- minimum, and the session's own payments. What each choice may be paid right now comes from
-- scope_rounds, the code guest_start_payment uses: ownAvailableMinor (OWN), tableAvailableMinor
-- (TABLE), and for a part of the table customMinMinor..customMaxMinor (at least the minimum
-- unless it pays everything). NULL for a session that cannot be used.
CREATE FUNCTION ledger.guest_bill(session_hash text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  me record;
  vis record;
  cfg record;
  own_available bigint;
  table_available bigint;
BEGIN
  SELECT * INTO me FROM public.ledger_guest(session_hash, true);
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  SELECT * INTO vis FROM public.ledger_visit(me.tenant_id, me.visit_id, false);
  SELECT * INTO cfg FROM public.ledger_point_payment(me.tenant_id, vis.point_id);
  SELECT coalesce(sum(x.available_minor), 0) INTO own_available
  FROM ledger.scope_rounds(me.tenant_id, me.visit_id, me.guest_id, 'OWN', NULL, false) AS x;
  SELECT coalesce(sum(x.available_minor), 0) INTO table_available
  FROM ledger.scope_rounds(me.tenant_id, me.visit_id, me.guest_id, 'TABLE', NULL, false) AS x;
  RETURN (
    WITH r AS (
      SELECT x.*, ledger.round_held(me.tenant_id, x.id) AS held_minor,
             x.guest_id = me.guest_id AS own
      FROM public.ledger_rounds(me.tenant_id, me.visit_id, false) AS x
    )
    SELECT jsonb_build_object('currency', vis.currency,
      'online', coalesce(cfg.online, false) AND EXISTS (
        SELECT 1 FROM ledger.payment_accounts AS a
        WHERE a.tenant_id = me.tenant_id AND a.disabled_at IS NULL
          AND ledger.mode_enabled(a.provider, a.mode)),
      'buyerFields', coalesce((SELECT to_jsonb(a.buyer_fields) FROM ledger.payment_accounts AS a
        WHERE a.tenant_id = me.tenant_id AND a.disabled_at IS NULL
          AND ledger.mode_enabled(a.provider, a.mode)), '[]'),
      'minAmountMinor', cfg.min_amount_minor,
      'own', coalesce((SELECT jsonb_agg(jsonb_build_object('roundId', r.id, 'number', r.number,
          'state', r.state, 'totalMinor', r.total_minor, 'payableMinor', r.payable_minor,
          'availableMinor', greatest(r.payable_minor - r.held_minor, 0),
          'refundedMinor', ledger.round_refunded(me.tenant_id, r.id))
          ORDER BY r.created_at, r.id)
        FROM r WHERE r.own AND r.state IN ('AWAITING_PAYMENT', 'ACCEPTED', 'COMPLETED')), '[]'),
      'ownPayableMinor', coalesce((SELECT sum(r.payable_minor) FROM r
        WHERE r.own AND r.state IN ('ACCEPTED', 'COMPLETED')), 0),
      'othersPayableMinor', coalesce((SELECT sum(r.payable_minor) FROM r
        WHERE NOT r.own AND r.state IN ('ACCEPTED', 'COMPLETED')), 0),
      'tablePayableMinor', coalesce((SELECT sum(r.payable_minor) FROM r
        WHERE r.state IN ('ACCEPTED', 'COMPLETED')), 0),
      'ownAvailableMinor', own_available,
      'tableAvailableMinor', table_available,
      'customMinMinor', least(cfg.min_amount_minor, table_available),
      'customMaxMinor', table_available,
      'heldMinor', coalesce((SELECT sum(r.held_minor) FROM r), 0),
      'payments', coalesce((SELECT jsonb_agg(ledger.guest_payment_json(p)
          || jsonb_build_object('refundedMinor', (SELECT coalesce(sum(f.amount_minor), 0)
               FROM ledger.refunds AS f
               WHERE (f.tenant_id, f.payment_id) = (p.tenant_id, p.id)
                 AND f.state = 'SUCCEEDED'))
          ORDER BY p.created_at, p.id)
        FROM ledger.payments AS p
        WHERE (p.tenant_id, p.visit_id, p.guest_id) = (me.tenant_id, me.visit_id, me.guest_id)),
        '[]')));
END
$$;

-- ---------------------------------------------------------------------------------------------
-- Staff functions (qr_staff)

-- A branch's payments, newest first, `page_size` (1–100) at a time after the cursor (the last
-- row's createdAt and id), of one business day (the day they started; NULL: the branch's
-- business day now) or, for one `visit`, of every day unless a day is given, in any state or in
-- the given `states` (PAYMENT_STATES; an empty list or an unknown state is payments_page)
-- (payments.read). The cursor is the same with or without the filters. With the page come, from
-- the same snapshot, the branch's feed position (`seq`: a live screen continues from it), its
-- business day now (`currentBusinessDay`) and the day applied (`day`, NULL for none). NULL for a
-- branch of another tenant.
CREATE FUNCTION ledger.list_payments(branch uuid, day date DEFAULT NULL,
  before_at timestamptz DEFAULT NULL, before_id uuid DEFAULT NULL, page_size integer DEFAULT 50,
  states text[] DEFAULT NULL, visit uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  actor uuid := ledger.staff_actor('payments.read');
  lim integer := ledger.page_size(page_size);
  tenant uuid := ledger.current_tenant();
  page ledger.payments[];
  here record;
  shown date;
BEGIN
  IF (before_at IS NULL) <> (before_id IS NULL) THEN
    PERFORM ledger.fail('payments_page', 'a cursor has a time and an id',
      'invalid_parameter_value');
  END IF;
  IF states IS NOT NULL AND (cardinality(states) NOT BETWEEN 1 AND 6
       OR array_position(states, NULL) IS NOT NULL
       OR NOT states <@ ARRAY['CREATED', 'PENDING', 'CAPTURED', 'FAILED', 'EXPIRED',
                              'CANCELLED']) THEN
    PERFORM ledger.fail('payments_page', 'states are 1 to 6 known payment states',
      'invalid_parameter_value');
  END IF;
  SELECT * INTO here FROM public.ledger_branch_now(tenant, branch);
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  shown := CASE WHEN day IS NOT NULL THEN day WHEN visit IS NULL THEN here.business_day END;
  page := ARRAY(
    SELECT p FROM ledger.payments AS p
    WHERE (p.tenant_id, p.branch_id) = (tenant, branch)
      AND (shown IS NULL OR p.business_day = shown)
      AND (visit IS NULL OR p.visit_id = visit)
      AND (states IS NULL OR p.state = ANY (states))
      AND (before_at IS NULL OR (p.created_at, p.id) < (before_at, before_id))
    ORDER BY p.created_at DESC, p.id DESC LIMIT lim + 1);
  RETURN jsonb_build_object(
    'items', coalesce((SELECT jsonb_agg(ledger.payment_json(page[n]) ORDER BY n)
      FROM generate_subscripts(page, 1) AS n WHERE n <= lim), '[]'),
    'next', CASE WHEN cardinality(page) > lim THEN jsonb_build_object(
      'createdAt', (page[lim]).created_at, 'id', (page[lim]).id) END,
    'seq', here.seq, 'currentBusinessDay', here.business_day, 'day', shown);
END
$$;

-- One payment with its refunds (payments.read); NULL when there is none. With it: the label of
-- its point, what a refund of it may be now and how it would be spread (refundable_parts, the
-- bound request_refund enforces; 0 and none unless captured), why a refund would be refused now
-- whatever the amount (refund_blocked) and all its reconciliation findings, newest first.
CREATE FUNCTION ledger.payment_detail(payment uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  actor uuid := ledger.staff_actor('payments.read');
BEGIN
  RETURN (SELECT ledger.payment_json(p) || jsonb_build_object(
      'pointLabel', (SELECT public.ledger_point_label(p.tenant_id, v.point_id)
        FROM public.ledger_visit(p.tenant_id, p.visit_id, false) AS v),
      'refundableMinor', CASE WHEN p.state = 'CAPTURED' THEN coalesce((SELECT sum(x.cap)
        FROM ledger.refundable_parts(p.tenant_id, p) AS x), 0) ELSE 0 END,
      'refundParts', CASE WHEN p.state = 'CAPTURED' THEN coalesce((SELECT jsonb_agg(
          jsonb_build_object('roundId', x.round_id, 'amountMinor', x.cap) ORDER BY x.n)
        FROM ledger.refundable_parts(p.tenant_id, p) WITH ORDINALITY AS x(round_id, cap, n)),
        '[]') ELSE '[]' END,
      'refundBlocked', ledger.refund_blocked(p.tenant_id, p),
      'findings', coalesce((SELECT jsonb_agg(ledger.finding_json(f)
          ORDER BY f.created_at DESC, f.id DESC)
        FROM ledger.reconciliation_findings AS f
        WHERE (f.tenant_id, f.payment_id) = (p.tenant_id, p.id)), '[]'),
      'shares', coalesce((SELECT jsonb_agg(jsonb_build_object('roundId', s.round_id,
          'amountMinor', s.amount_minor) ORDER BY s.round_id)
        FROM public.ledger_payment_shares(p.tenant_id, p.id) AS s), '[]'),
      'refunds', coalesce((SELECT jsonb_agg(ledger.refund_json(f) ORDER BY f.created_at, f.id)
        FROM ledger.refunds AS f WHERE (f.tenant_id, f.payment_id) = (p.tenant_id, p.id)), '[]'))
    FROM ledger.payments AS p
    WHERE (p.tenant_id, p.id) = (ledger.current_tenant(), payment));
END
$$;

-- One refund of the tenant as list_refunds shows it (payments.read); NULL for any other. The
-- admin API answers the replay of a refund-creating request with it (by the id it recorded).
CREATE FUNCTION ledger.refund_detail(refund uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  actor uuid := ledger.staff_actor('payments.read');
BEGIN
  RETURN (SELECT ledger.refund_json(f) FROM ledger.refunds AS f
          WHERE (f.tenant_id, f.id) = (ledger.current_tenant(), refund));
END
$$;

-- A branch's refunds, newest first, as list_payments (payments.read); `day` is the day they were
-- requested.
CREATE FUNCTION ledger.list_refunds(branch uuid, day date DEFAULT NULL,
  before_at timestamptz DEFAULT NULL, before_id uuid DEFAULT NULL, page_size integer DEFAULT 50)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  actor uuid := ledger.staff_actor('payments.read');
  lim integer := ledger.page_size(page_size);
  tenant uuid := ledger.current_tenant();
  page ledger.refunds[];
BEGIN
  IF (before_at IS NULL) <> (before_id IS NULL) THEN
    PERFORM ledger.fail('payments_page', 'a cursor has a time and an id',
      'invalid_parameter_value');
  END IF;
  page := ARRAY(
    SELECT f FROM ledger.refunds AS f
    WHERE (f.tenant_id, f.branch_id) = (tenant, branch)
      AND (day IS NULL OR f.business_day = day)
      AND (before_at IS NULL OR (f.created_at, f.id) < (before_at, before_id))
    ORDER BY f.created_at DESC, f.id DESC LIMIT lim + 1);
  RETURN jsonb_build_object(
    'items', coalesce((SELECT jsonb_agg(ledger.refund_json(page[n]) ORDER BY n)
      FROM generate_subscripts(page, 1) AS n WHERE n <= lim), '[]'),
    'next', CASE WHEN cardinality(page) > lim THEN jsonb_build_object(
      'createdAt', (page[lim]).created_at, 'id', (page[lim]).id) END);
END
$$;

-- What a captured payment may still refund, round by round, newest round first: the smaller of
-- the round's refund debt (−round_due) and what this payment paid it less this payment's refunds
-- to it that did not fail. Only rounds with something to refund.
CREATE FUNCTION ledger.refund_parts(tenant uuid, payment uuid, visit uuid)
RETURNS TABLE (round_id uuid, cap bigint)
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp
AS $$
  SELECT y.round_id, y.cap FROM (
    SELECT s.round_id, x.created_at, least(greatest(-x.due_minor, 0), s.amount_minor - coalesce((
             SELECT sum(a.amount_minor) FROM ledger.refund_allocations AS a
             JOIN ledger.refunds AS f ON (f.tenant_id, f.id) = (a.tenant_id, a.refund_id)
             WHERE (a.tenant_id, a.round_id) = (tenant, s.round_id)
               AND f.payment_id = payment AND f.state <> 'FAILED'), 0)) AS cap
    FROM public.ledger_payment_shares(tenant, payment) AS s
    JOIN public.ledger_rounds(tenant, visit, false) AS x ON x.id = s.round_id) AS y
  WHERE y.cap > 0
  ORDER BY y.created_at DESC, y.round_id DESC
$$;

-- The bound of a refund of a payment, part by part, in the order a refund consumes it: first
-- the part the distribution left unallocated and not yet refunded (round_id NULL), then
-- refund_parts (rounds newest first). The one definition request_refund enforces and
-- payment_detail shows (refundableMinor, refundParts). Only parts with something to refund.
CREATE FUNCTION ledger.refundable_parts(tenant uuid, pay ledger.payments)
RETURNS TABLE (round_id uuid, cap bigint)
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  loose bigint;
BEGIN
  loose := pay.unallocated_minor - coalesce((SELECT sum(f.unallocated_minor)
    FROM ledger.refunds AS f
    WHERE (f.tenant_id, f.payment_id) = (tenant, pay.id) AND f.state <> 'FAILED'), 0);
  IF loose > 0 THEN
    round_id := NULL;
    cap := loose;
    RETURN NEXT;
  END IF;
  RETURN QUERY SELECT x.round_id, x.cap FROM ledger.refund_parts(tenant, pay.id, pay.visit_id) AS x;
END
$$;

-- Why request_refund would refuse a refund of the payment now whatever the amount, NULL when it
-- would not: NOT_CAPTURED, ACCOUNT_UNAVAILABLE (refunds_account_unavailable) or
-- REFUND_IN_PROGRESS (refunds_one_open), checked in request_refund's order.
CREATE FUNCTION ledger.refund_blocked(tenant uuid, pay ledger.payments) RETURNS text
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE
    WHEN pay.state <> 'CAPTURED' THEN 'NOT_CAPTURED'
    WHEN NOT EXISTS (SELECT 1 FROM ledger.payment_accounts AS a
                     WHERE (a.tenant_id, a.id) = (tenant, pay.account_id)
                       AND a.disabled_at IS NULL AND a.credential IS NOT NULL
                       AND ledger.mode_enabled(a.provider, a.mode)) THEN 'ACCOUNT_UNAVAILABLE'
    WHEN EXISTS (SELECT 1 FROM ledger.refunds AS f
                 WHERE (f.tenant_id, f.payment_id) = (tenant, pay.id)
                   AND f.state IN ('REQUESTED', 'SENDING', 'UNKNOWN')) THEN 'REFUND_IN_PROGRESS'
  END
$$;

-- Refunds part of a captured payment through the provider (payments.refund), with a reason.
-- At most what is still refundable: the part the distribution left unallocated and not yet
-- refunded, plus for each round the payment paid the smaller of the round's refund debt
-- (−round_due) and what this payment paid it less its refunds to it. So money is refunded only
-- for a reason on the bill (void first, docs/tahsilat.md "Personel akışları"). Unallocated money
-- is refunded first, then rounds newest first. One refund under way per payment
-- (refunds_one_open). Refused when the payment's account is disabled, its credential purged or
-- its provider and mode switched off on the platform (refunds_account_unavailable): money then
-- goes back at the till (record_manual_refund). In the captured currency. `expected_version`:
-- the payment version the caller read.
CREATE FUNCTION ledger.request_refund(payment uuid, expected_version integer, amount bigint,
  reason text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  actor uuid := ledger.staff_actor('payments.refund');
  why text := ledger.reason(reason);
  tenant uuid := ledger.current_tenant();
  pay ledger.payments%ROWTYPE;
  vis record;
  refund ledger.refunds%ROWTYPE;
  part record;
  loose bigint;
  first_part bigint;
  remaining bigint;
  share bigint;
  available bigint;
BEGIN
  PERFORM ledger.write_check();
  IF expected_version IS NULL THEN
    PERFORM ledger.fail('operations_version_required', 'the version the caller read is required',
      'invalid_parameter_value');
  END IF;
  SELECT * INTO pay FROM ledger.payments AS p WHERE (p.tenant_id, p.id) = (tenant, payment);
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  SELECT * INTO vis FROM public.ledger_visit(tenant, pay.visit_id, true);
  SELECT * INTO pay FROM ledger.payments AS p WHERE (p.tenant_id, p.id) = (tenant, payment)
  FOR UPDATE;
  IF pay.version <> expected_version THEN
    PERFORM ledger.fail('payments_version', 'the payment changed meanwhile');
  END IF;
  CASE ledger.refund_blocked(tenant, pay)
    WHEN 'NOT_CAPTURED' THEN
      PERFORM ledger.fail('refunds_not_captured', 'only a captured payment is refunded');
    WHEN 'ACCOUNT_UNAVAILABLE' THEN
      PERFORM ledger.fail('refunds_account_unavailable',
        'the payment account can no longer refund; refund at the till');
    WHEN 'REFUND_IN_PROGRESS' THEN
      -- The same answer as the unique index gives a racing request.
      PERFORM ledger.fail('refunds_one_open', 'a refund of this payment is under way',
        'unique_violation');
    ELSE NULL;
  END CASE;
  PERFORM 1 FROM public.ledger_rounds(tenant, pay.visit_id, true);
  loose := coalesce((SELECT x.cap FROM ledger.refundable_parts(tenant, pay) AS x
    WHERE x.round_id IS NULL), 0);
  available := coalesce((SELECT sum(x.cap) FROM ledger.refundable_parts(tenant, pay) AS x), 0);
  IF amount IS NULL OR amount <= 0 OR amount > available THEN
    PERFORM ledger.fail('refunds_amount',
      format('a refund of this payment is at most %s', available));
  END IF;
  first_part := least(amount, loose);
  INSERT INTO ledger.refunds (tenant_id, branch_id, visit_id, payment_id, source, method,
    amount_minor, unallocated_minor, currency, state, reason_code, reason, requested_by,
    business_day)
  VALUES (tenant, pay.branch_id, pay.visit_id, pay.id, 'PROVIDER', 'ONLINE', amount, first_part,
    pay.captured_currency, 'REQUESTED', 'STAFF', why, actor,
    ledger.business_day(now(), vis.time_zone))
  RETURNING * INTO refund;
  remaining := amount - first_part;
  FOR part IN SELECT * FROM ledger.refundable_parts(tenant, pay) AS x
               WHERE x.round_id IS NOT NULL LOOP
    EXIT WHEN remaining = 0;
    share := least(remaining, part.cap);
    INSERT INTO ledger.refund_allocations (tenant_id, refund_id, visit_id, round_id, amount_minor)
    VALUES (tenant, refund.id, pay.visit_id, part.round_id, share);
    remaining := remaining - share;
  END LOOP;
  RETURN ledger.refund_json(refund);
END
$$;

-- Records money given back at the till for a round's refund debt (payments.refund): source
-- MANUAL, born SUCCEEDED, at most −round_due. `expected_version`: the round version the caller
-- read (the round is touched: new version, feed).
CREATE FUNCTION ledger.record_manual_refund(round uuid, expected_version integer,
  pay_method text, amount bigint, reason text, ref text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  actor uuid := ledger.staff_actor('payments.refund');
  why text := ledger.reason(reason);
  tenant uuid := ledger.current_tenant();
  visit uuid;
  vis record;
  touched record;
  debt bigint;
  refund ledger.refunds%ROWTYPE;
BEGIN
  PERFORM ledger.write_check();
  IF expected_version IS NULL THEN
    PERFORM ledger.fail('operations_version_required', 'the version the caller read is required',
      'invalid_parameter_value');
  END IF;
  IF pay_method IS NULL OR pay_method NOT IN ('CASH', 'CARD_TERMINAL', 'OTHER') THEN
    PERFORM ledger.fail('refunds_method', 'unknown refund method', 'invalid_parameter_value');
  END IF;
  IF ref IS NOT NULL AND (btrim(ref) = '' OR char_length(ref) > 64) THEN
    PERFORM ledger.fail('operations_reference', 'a reference has 1 to 64 characters',
      'invalid_parameter_value');
  END IF;
  visit := public.ledger_round_visit(tenant, round);
  IF visit IS NULL THEN
    RETURN NULL;
  END IF;
  SELECT * INTO vis FROM public.ledger_visit(tenant, visit, true);
  SELECT * INTO touched FROM public.ledger_touch_round(tenant, round, expected_version);
  SELECT greatest(-x.due_minor, 0) INTO debt
  FROM public.ledger_rounds(tenant, visit, false) AS x WHERE x.id = round;
  IF debt = 0 THEN
    PERFORM ledger.fail('refunds_nothing_owed', 'the round owes no refund');
  END IF;
  IF amount IS NULL OR amount <= 0 OR amount > debt THEN
    PERFORM ledger.fail('refunds_amount', format('a refund of this round is at most %s', debt));
  END IF;
  INSERT INTO ledger.refunds (tenant_id, branch_id, visit_id, source, method, amount_minor,
    currency, state, reason_code, reason, reference, requested_by, business_day, completed_at,
    completed_day)
  VALUES (tenant, vis.branch_id, visit, 'MANUAL', pay_method, amount, touched.currency, 'SUCCEEDED',
    'STAFF', why, ref, actor, ledger.business_day(now(), vis.time_zone), now(),
    ledger.business_day(now(), vis.time_zone))
  RETURNING * INTO refund;
  INSERT INTO ledger.refund_allocations (tenant_id, refund_id, visit_id, round_id, amount_minor)
  VALUES (tenant, refund.id, visit, round, amount);
  PERFORM public.ledger_outbox(tenant, 'REFUND_SUCCEEDED', jsonb_build_object('refundId',
    refund.id, 'paymentId', NULL, 'visitId', visit, 'branchId', vis.branch_id, 'source', 'MANUAL',
    'method', pay_method, 'amountMinor', amount, 'currency', touched.currency, 'actor', actor,
    'allocations', jsonb_build_array(jsonb_build_object('roundId', round, 'amountMinor', amount))),
    'REFUND_SUCCEEDED:' || refund.id);
  RETURN ledger.refund_json(refund);
END
$$;

-- The day-end report of a branch and business day (payments.read; docs/tahsilat.md "Gün sonu"):
-- every money total is grouped by its own stored currency (never stamped with the branch's
-- current currency and never summing two currencies together): collections by source, method,
-- currency and lateness; captures of the day by captured currency; succeeded and failed refunds
-- completed that day by source, method and currency; what the day's rounds may still be paid and
-- their refund debt by currency; and now: payments under way by currency, refunds under way by
-- currency and state (REQUESTED/SENDING/UNKNOWN), unallocated money not yet refunded and
-- automatic refunds that failed their last attempt (stuckRefunds). `day` NULL: the branch's
-- business day now; `currentBusinessDay` says which day that is. NULL for a branch of another
-- tenant.
CREATE FUNCTION ledger.day_report(branch uuid, day date DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  actor uuid := ledger.staff_actor('payments.read');
  tenant uuid := ledger.current_tenant();
  orders jsonb;
  here record;
BEGIN
  SELECT * INTO here FROM public.ledger_branch_now(tenant, branch);
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  day := coalesce(day, here.business_day);
  orders := public.ledger_day_orders(tenant, branch, day);
  IF orders IS NULL THEN
    RETURN NULL;
  END IF;
  RETURN jsonb_build_object('branchId', branch, 'businessDay', day,
    'currentBusinessDay', here.business_day,
    'settlements', orders -> 'settlements',
    'payable', orders -> 'payable',
    'refundDebt', orders -> 'refundDebt',
    'captures', coalesce((SELECT jsonb_agg(jsonb_build_object('currency', x.currency,
        'count', x.n, 'amountMinor', x.captured_total, 'requestedCount', x.requested_n,
        'requestedMinor', x.requested_total, 'unallocatedMinor', x.unallocated_total,
        'afterCloseMinor', x.after_close_total, 'lateCount', x.late_n, 'mismatchCount', x.mismatch_n,
        'otherCurrencyCount', x.other_currency_n) ORDER BY x.currency)
      FROM (SELECT p.captured_currency AS currency, count(*) AS n,
                   sum(p.captured_minor)::bigint AS captured_total,
                   count(*) FILTER (WHERE p.captured_currency = p.currency) AS requested_n,
                   coalesce(sum(p.amount_minor)
                     FILTER (WHERE p.captured_currency = p.currency), 0)::bigint AS requested_total,
                   sum(p.unallocated_minor)::bigint AS unallocated_total,
                   coalesce(sum(p.captured_minor)
                     FILTER (WHERE p.after_close), 0)::bigint AS after_close_total,
                   count(*) FILTER (WHERE p.late) AS late_n,
                   count(*) FILTER (WHERE p.captured_minor <> p.amount_minor
                     OR p.captured_currency <> p.currency) AS mismatch_n,
                   count(*) FILTER (WHERE p.captured_currency <> p.currency) AS other_currency_n
            FROM ledger.payments AS p
            WHERE (p.tenant_id, p.branch_id, p.captured_day) = (tenant, branch, day)
            GROUP BY p.captured_currency) AS x), '[]'),
    'refunds', coalesce((SELECT jsonb_agg(jsonb_build_object('source', x.source,
        'method', x.method, 'currency', x.currency, 'count', x.n, 'amountMinor', x.total)
        ORDER BY x.source, x.method, x.currency)
      FROM (SELECT f.source, f.method, f.currency, count(*) AS n, sum(f.amount_minor)::bigint AS total
            FROM ledger.refunds AS f
            WHERE (f.tenant_id, f.branch_id, f.completed_day) = (tenant, branch, day)
              AND f.state = 'SUCCEEDED'
            GROUP BY f.source, f.method, f.currency) AS x), '[]'),
    'failedRefunds', coalesce((SELECT jsonb_agg(jsonb_build_object('source', x.source,
        'method', x.method, 'currency', x.currency, 'count', x.n, 'amountMinor', x.total)
        ORDER BY x.source, x.method, x.currency)
      FROM (SELECT f.source, f.method, f.currency, count(*) AS n, sum(f.amount_minor)::bigint AS total
            FROM ledger.refunds AS f
            WHERE (f.tenant_id, f.branch_id, f.completed_day) = (tenant, branch, day)
              AND f.state = 'FAILED'
            GROUP BY f.source, f.method, f.currency) AS x), '[]'),
    'pendingPayments', coalesce((SELECT jsonb_agg(jsonb_build_object('currency', x.currency,
        'count', x.n, 'amountMinor', x.total) ORDER BY x.currency)
      FROM (SELECT p.currency, count(*) AS n, sum(p.amount_minor)::bigint AS total
            FROM ledger.payments AS p
            WHERE (p.tenant_id, p.branch_id) = (tenant, branch)
              AND p.state IN ('CREATED', 'PENDING')
            GROUP BY p.currency) AS x), '[]'),
    'pendingRefunds', coalesce((SELECT jsonb_agg(jsonb_build_object('currency', x.currency,
        'state', x.state, 'count', x.n, 'amountMinor', x.total) ORDER BY x.currency, x.state)
      FROM (SELECT f.currency, f.state, count(*) AS n, sum(f.amount_minor)::bigint AS total
            FROM ledger.refunds AS f
            WHERE (f.tenant_id, f.branch_id) = (tenant, branch)
              AND f.state IN ('REQUESTED', 'SENDING', 'UNKNOWN')
            GROUP BY f.currency, f.state) AS x), '[]'),
    'stuckRefunds', coalesce((SELECT jsonb_agg(jsonb_build_object('refundId', f.id,
        'paymentId', f.payment_id, 'amountMinor', f.amount_minor, 'currency', f.currency,
        'completedAt', f.completed_at) ORDER BY f.completed_at, f.id)
      FROM ledger.refunds AS f
      WHERE (f.tenant_id, f.branch_id) = (tenant, branch) AND f.reason_code = 'UNALLOCATED'
        AND f.state = 'FAILED' AND f.attempt_no = 5), '[]'),
    'unallocated', coalesce((SELECT jsonb_agg(jsonb_build_object('paymentId', u.id,
        'amountMinor', u.left_minor, 'currency', u.captured_currency) ORDER BY u.captured_at, u.id)
      FROM (SELECT p.id, p.captured_at, p.captured_currency, p.unallocated_minor - coalesce((
                SELECT sum(f.unallocated_minor) FROM ledger.refunds AS f
                WHERE (f.tenant_id, f.payment_id) = (p.tenant_id, p.id)
                  AND f.state <> 'FAILED'), 0) AS left_minor
            FROM ledger.payments AS p
            WHERE (p.tenant_id, p.branch_id) = (tenant, branch) AND p.unallocated_minor > 0)
        AS u WHERE u.left_minor > 0), '[]'));
END
$$;

-- The tenant's payment accounts, active first (payments.configure). Never the credential.
CREATE FUNCTION ledger.list_payment_accounts() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  actor uuid := ledger.staff_actor('payments.configure');
BEGIN
  RETURN coalesce((SELECT jsonb_agg(ledger.account_json(a)
      ORDER BY a.disabled_at DESC NULLS FIRST, a.created_at DESC)
    FROM ledger.payment_accounts AS a WHERE a.tenant_id = ledger.current_tenant()), '[]');
END
$$;

-- Sets the tenant's active payment account (payments.configure): the credential arrives sealed
-- (the API seals it; it is never returned) under `credential_version`, which must be higher than
-- every credential version the tenant ever wrote for this provider and mode
-- (payment_accounts_credential_version): a credential sealed earlier cannot be written back.
-- `buyer_fields`: what the provider requires of the buyer with this credential. The same provider
-- and mode as the active account replaces its credential (rotation); another one disables the
-- active account and creates a new one. The provider (payment_accounts_provider_disabled) and LIVE
-- (payment_accounts_live_disabled) need their platform switches.
CREATE FUNCTION ledger.set_payment_account(provider text, account_mode text, credential bytea,
  key_version integer, fingerprint text, credential_version integer,
  buyer_fields text[] DEFAULT '{}') RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  actor uuid := ledger.staff_actor('payments.configure');
  tenant uuid := ledger.current_tenant();
  acct ledger.payment_accounts%ROWTYPE;
BEGIN
  PERFORM ledger.write_check();
  IF credential IS NULL THEN
    PERFORM ledger.fail('payment_accounts_credential', 'a sealed credential is required',
      'invalid_parameter_value');
  END IF;
  IF buyer_fields IS NULL THEN
    PERFORM ledger.fail('payment_accounts_buyer_fields', 'buyer fields are a list',
      'invalid_parameter_value');
  END IF;
  SELECT * INTO acct FROM ledger.payment_accounts AS a
  WHERE a.tenant_id = tenant AND a.disabled_at IS NULL FOR UPDATE;
  -- Every account of the tenant, provider and mode counts, disabled ones too (the active one is
  -- locked above: two writers of the tenant queue there).
  IF set_payment_account.credential_version IS NULL
     OR set_payment_account.credential_version <= coalesce((
       SELECT max(a.credential_version) FROM ledger.payment_accounts AS a
       WHERE (a.tenant_id, a.provider, a.mode)
             = (tenant, set_payment_account.provider, account_mode)), 0) THEN
    PERFORM ledger.fail('payment_accounts_credential_version',
      'the credential version must be higher than any before it');
  END IF;
  IF FOUND AND (acct.provider, acct.mode) = (provider, account_mode) THEN
    UPDATE ledger.payment_accounts AS a
    SET credential = set_payment_account.credential,
        key_version = set_payment_account.key_version,
        credential_version = set_payment_account.credential_version,
        buyer_fields = set_payment_account.buyer_fields,
        fingerprint = set_payment_account.fingerprint
    WHERE (a.tenant_id, a.id) = (tenant, acct.id) RETURNING * INTO acct;
    RETURN ledger.account_json(acct);
  END IF;
  IF FOUND THEN
    UPDATE ledger.payment_accounts AS a SET disabled_at = now()
    WHERE (a.tenant_id, a.id) = (tenant, acct.id);
  END IF;
  INSERT INTO ledger.payment_accounts (tenant_id, provider, mode, credential, key_version,
    credential_version, buyer_fields, fingerprint)
  VALUES (tenant, provider, account_mode, credential, key_version, credential_version,
    buyer_fields, fingerprint)
  RETURNING * INTO acct;
  RETURN ledger.account_json(acct);
END
$$;

-- Settles an UNKNOWN refund by hand (payments.refund, decision 60): staff checked at the provider
-- (its panel, a statement) whether the money went back. SUCCEEDED or FAILED, with a reason; who
-- and why are kept on the refund and in the audit trail. A FAILED automatic (UNALLOCATED) refund
-- is requested again as complete_refund does. Only for an UNKNOWN refund (refunds_not_unknown);
-- `expected_version`: the refund version the caller read (refunds_version).
CREATE FUNCTION ledger.resolve_refund(refund uuid, expected_version integer, outcome text,
  reason text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  actor uuid := ledger.staff_actor('payments.refund');
  why text := ledger.reason(reason);
  tenant uuid := ledger.current_tenant();
  f ledger.refunds%ROWTYPE;
  result jsonb;
BEGIN
  PERFORM ledger.write_check();
  IF outcome IS NULL OR outcome NOT IN ('SUCCEEDED', 'FAILED') THEN
    PERFORM ledger.fail('refunds_outcome', 'an outcome is SUCCEEDED or FAILED',
      'invalid_parameter_value');
  END IF;
  SELECT * INTO f FROM ledger.refunds AS x
  WHERE (x.tenant_id, x.id) = (tenant, refund) AND x.source = 'PROVIDER';
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  PERFORM 1 FROM public.ledger_visit(tenant, f.visit_id, true);
  SELECT * INTO f FROM ledger.refunds AS x WHERE (x.tenant_id, x.id) = (tenant, refund)
  FOR UPDATE;
  IF expected_version IS NULL OR f.version <> expected_version THEN
    PERFORM ledger.fail('refunds_version', 'the refund changed meanwhile');
  END IF;
  IF f.state <> 'UNKNOWN' THEN
    PERFORM ledger.fail('refunds_not_unknown', 'only an unknown refund is settled by hand');
  END IF;
  result := ledger.finish_refund(f, outcome, NULL, actor, why);
  RETURN result - 'result';
END
$$;

-- Disables an account for good (payments.configure); its credential stays for the refund
-- period. NULL when there is none.
CREATE FUNCTION ledger.disable_payment_account(account uuid, expected_version integer)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  actor uuid := ledger.staff_actor('payments.configure');
  tenant uuid := ledger.current_tenant();
  acct ledger.payment_accounts%ROWTYPE;
BEGIN
  PERFORM ledger.write_check();
  SELECT * INTO acct FROM ledger.payment_accounts AS a WHERE (a.tenant_id, a.id) = (tenant, account)
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  IF acct.version IS DISTINCT FROM expected_version THEN
    PERFORM ledger.fail('payment_accounts_version', 'the account changed meanwhile');
  END IF;
  IF acct.disabled_at IS NULL THEN
    UPDATE ledger.payment_accounts AS a SET disabled_at = now()
    WHERE (a.tenant_id, a.id) = (tenant, account) RETURNING * INTO acct;
  END IF;
  RETURN ledger.account_json(acct);
END
$$;

-- Reconciliation findings of the tenant, newest first (payments.read), optionally of one
-- payment, of one branch (its payment's or refund's, reconciliation_findings_branch) and of one
-- business day, or only those about the account alone (account_level: no branch, every day; the
-- day-end screen's account section). A finding is on a day by its business_day (a finding that
-- names a payment or a refund always has one); one without is on the business day of its
-- created_at in the branch's time zone, so a day filter without a branch matches only findings
-- with a day. The cursor is the same with or without the filters.
CREATE FUNCTION ledger.list_findings(before_at timestamptz DEFAULT NULL,
  before_id uuid DEFAULT NULL, page_size integer DEFAULT 50, payment uuid DEFAULT NULL,
  branch uuid DEFAULT NULL, day date DEFAULT NULL, account_level boolean DEFAULT false)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  actor uuid := ledger.staff_actor('payments.read');
  lim integer := ledger.page_size(page_size);
  tenant uuid := ledger.current_tenant();
  zone text;
  page ledger.reconciliation_findings[];
BEGIN
  IF (before_at IS NULL) <> (before_id IS NULL) THEN
    PERFORM ledger.fail('payments_page', 'a cursor has a time and an id',
      'invalid_parameter_value');
  END IF;
  IF account_level IS NULL OR (account_level AND (payment IS NOT NULL OR branch IS NOT NULL
      OR day IS NOT NULL)) THEN
    PERFORM ledger.fail('payments_page', 'account-level findings have no payment, branch or day',
      'invalid_parameter_value');
  END IF;
  IF branch IS NOT NULL AND day IS NOT NULL THEN
    SELECT n.time_zone INTO zone FROM public.ledger_branch_now(tenant, branch) AS n;
  END IF;
  page := ARRAY(
    SELECT f FROM ledger.reconciliation_findings AS f
    WHERE f.tenant_id = tenant
      AND (payment IS NULL OR f.payment_id = payment)
      AND (branch IS NULL OR f.branch_id = branch)
      AND (NOT account_level OR f.branch_id IS NULL)
      AND (day IS NULL OR coalesce(f.business_day, ledger.business_day(f.created_at, zone)) = day)
      AND (before_at IS NULL OR (f.created_at, f.id) < (before_at, before_id))
    ORDER BY f.created_at DESC, f.id DESC LIMIT lim + 1);
  RETURN jsonb_build_object(
    'items', coalesce((SELECT jsonb_agg(ledger.finding_json(page[n]) ORDER BY n)
      FROM generate_subscripts(page, 1) AS n WHERE n <= lim), '[]'),
    'next', CASE WHEN cardinality(page) > lim THEN jsonb_build_object(
      'createdAt', (page[lim]).created_at, 'id', (page[lim]).id) END);
END
$$;

-- ---------------------------------------------------------------------------------------------
-- Payments service (qr_payments), across tenants

-- Claims up to `batch` payments to work on, for `lease_seconds` (SKIP LOCKED: several instances
-- share the work), each with what to do: OPEN (CREATED, never tried: open the provider session
-- with the buyer data), CANCEL (PENDING, the guest gave it up: ask the provider, close the
-- session where the adapter can, record CANCELLED or the capture), ASK (a session may exist:
-- CREATED after a try, PENDING past its expiry, or PENDING whose guest asked for a check
-- (guest_check_payment): ask the provider by order code or reference), EXPIRE (CREATED, never
-- tried, past its expiry: no session exists, record EXPIRED). A payment deferred by the service
-- (defer_claim) waits until its not_before, unless the guest gave it up or asked for a check since.
--
-- Fair across accounts: candidates are ranked within their account (sessions to open first, then
-- cancellations, then payments to ask, each oldest first) and the batch takes every account's
-- first before any account's second, so one account's backlog never fills a batch while another
-- waits. Each row carries a fresh claim_token (every write of the service names it; a stale
-- holder gets STALE) and lease_ms, the lease as granted. Returns the account's sealed credential
-- and its credential_version, and the payment's request_key (the buyer data's sealing context).
-- Payments of an account whose provider and mode are switched off on the platform (decisions 58,
-- 59) are skipped; instead one row per such account that has payments under way reports it:
-- action BLOCKED, the account's columns, no payment, no credential, nothing leased.
CREATE FUNCTION ledger.claim_payments(batch integer, lease_seconds integer DEFAULT 60)
RETURNS TABLE (payment_id uuid, tenant_id uuid, action text, state text, attempts integer,
  account_id uuid, provider text, account_mode text, credential bytea, key_version integer,
  credential_version integer, order_code text, return_code text, provider_ref text,
  amount_minor bigint, currency text, request_key uuid, buyer_sealed bytea,
  buyer_key_version integer, created_at timestamptz, expires_at timestamptz, claim_token uuid,
  lease_ms integer)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  claimed ledger.payments[];
  pay ledger.payments%ROWTYPE;
  acct ledger.payment_accounts%ROWTYPE;
  todo text;
BEGIN
  PERFORM ledger.session_check('qr_payments');
  IF batch IS NULL OR batch < 1 OR batch > 100 OR lease_seconds IS NULL
     OR lease_seconds NOT BETWEEN 5 AND 600 THEN
    PERFORM ledger.fail('payments_claim', 'a batch of 1–100 and a lease of 5–600 seconds',
      'invalid_parameter_value');
  END IF;
  -- Candidates by index (payments_to_open, payments_to_cancel, payments_to_ask), ranked per
  -- account; then locked (SKIP LOCKED) with the readiness checked again on the locked row.
  claimed := ARRAY(
    SELECT p FROM ledger.payments AS p
    WHERE (p.tenant_id, p.id) IN (
        SELECT c.tenant_id, c.id FROM (
          SELECT q.*, row_number() OVER (PARTITION BY q.account_id
                                         ORDER BY q.prio, q.at, q.id) AS rank
          FROM (
            SELECT x.tenant_id, x.id, x.account_id, 0 AS prio, x.created_at AS at
            FROM ledger.payments AS x
            JOIN ledger.payment_accounts AS a ON (a.tenant_id, a.id) = (x.tenant_id, x.account_id)
            WHERE x.state = 'CREATED' AND ledger.mode_enabled(a.provider, a.mode)
              AND (x.claimed_until IS NULL OR x.claimed_until < now())
              AND (x.not_before IS NULL OR x.not_before <= now())
            UNION ALL
            SELECT x.tenant_id, x.id, x.account_id, 1, x.cancel_requested_at
            FROM ledger.payments AS x
            JOIN ledger.payment_accounts AS a ON (a.tenant_id, a.id) = (x.tenant_id, x.account_id)
            WHERE x.state = 'PENDING' AND x.cancel_requested_at IS NOT NULL
              AND x.expires_at > now() AND ledger.mode_enabled(a.provider, a.mode)
              AND (x.claimed_until IS NULL OR x.claimed_until < now())
              AND (x.not_before IS NULL OR x.not_before <= now())
            UNION ALL
            SELECT x.tenant_id, x.id, x.account_id, 2, coalesce(x.check_requested_at, x.expires_at)
            FROM ledger.payments AS x
            JOIN ledger.payment_accounts AS a ON (a.tenant_id, a.id) = (x.tenant_id, x.account_id)
            WHERE x.state = 'PENDING'
              AND (x.expires_at <= now() OR x.check_requested_at IS NOT NULL)
              AND (x.cancel_requested_at IS NULL OR x.expires_at <= now())
              AND ledger.mode_enabled(a.provider, a.mode)
              AND (x.claimed_until IS NULL OR x.claimed_until < now())
              AND (x.not_before IS NULL OR x.not_before <= now())
          ) AS q
        ) AS c
        ORDER BY c.rank, c.prio, c.at, c.id LIMIT batch)
      AND p.state IN ('CREATED', 'PENDING')
      AND (p.claimed_until IS NULL OR p.claimed_until < now())
      AND (p.not_before IS NULL OR p.not_before <= now())
    FOR UPDATE OF p SKIP LOCKED);
  FOREACH pay IN ARRAY claimed
  LOOP
    todo := CASE
      WHEN pay.state = 'PENDING' AND pay.cancel_requested_at IS NOT NULL THEN 'CANCEL'
      WHEN pay.state = 'PENDING' OR pay.attempts > 0 THEN 'ASK'
      WHEN pay.expires_at <= now() THEN 'EXPIRE'
      ELSE 'OPEN' END;
    UPDATE ledger.payments AS p
    SET claimed_until = now() + make_interval(secs => lease_seconds),
        claim_token = gen_random_uuid(),
        attempts = p.attempts + CASE WHEN todo = 'OPEN' THEN 1 ELSE 0 END
    WHERE (p.tenant_id, p.id) = (pay.tenant_id, pay.id) RETURNING * INTO pay;
    SELECT * INTO acct FROM ledger.payment_accounts AS a
    WHERE (a.tenant_id, a.id) = (pay.tenant_id, pay.account_id);
    payment_id := pay.id; tenant_id := pay.tenant_id; action := todo; state := pay.state;
    attempts := pay.attempts; account_id := acct.id; provider := acct.provider;
    account_mode := acct.mode; credential := acct.credential; key_version := acct.key_version;
    credential_version := acct.credential_version;
    order_code := pay.order_code; return_code := pay.return_code;
    provider_ref := pay.provider_ref; amount_minor := pay.amount_minor;
    currency := pay.currency; request_key := pay.request_key; buyer_sealed := pay.buyer_sealed;
    buyer_key_version := pay.buyer_key_version; created_at := pay.created_at;
    expires_at := pay.expires_at; claim_token := pay.claim_token;
    lease_ms := lease_seconds * 1000;
    RETURN NEXT;
  END LOOP;
  -- The report of switched-off accounts with work (few accounts; per account an index probe).
  FOR acct IN
    SELECT a.* FROM ledger.payment_accounts AS a
    WHERE NOT ledger.mode_enabled(a.provider, a.mode) ORDER BY a.created_at, a.id
  LOOP
    CONTINUE WHEN NOT EXISTS (SELECT 1 FROM ledger.payments AS p
                              WHERE p.account_id = acct.id AND p.state IN ('CREATED', 'PENDING'));
    payment_id := NULL; tenant_id := acct.tenant_id; action := 'BLOCKED'; state := NULL;
    attempts := NULL; account_id := acct.id; provider := acct.provider;
    account_mode := acct.mode; credential := NULL; key_version := NULL;
    credential_version := NULL; order_code := NULL; return_code := NULL; provider_ref := NULL;
    amount_minor := NULL; currency := NULL; request_key := NULL; buyer_sealed := NULL;
    buyer_key_version := NULL; created_at := NULL; expires_at := NULL; claim_token := NULL;
    lease_ms := NULL;
    RETURN NEXT;
  END LOOP;
END
$$;

-- The provider session is open: CREATED → PENDING with the provider's reference and the redirect
-- for the guest page; the buyer data are removed. `claim`: the token of the service's claim
-- (claim_ok). Results:
--   - OPENED;
--   - UNCHANGED: PENDING with this reference already;
--   - OPENED_ELSEWHERE: PENDING with another reference (another holder opened a session first):
--     nothing changes, a REFERENCE_CONFLICT finding; the first session stays the payment's, and
--     the service closes nothing at the provider (its order code names the guest's session too);
--   - ENDED: the payment ended meanwhile (the guest gave up): the service may close the session;
--   - STALE: the claim is no longer the caller's; nothing changes, the service does nothing more;
--   - REFERENCE_CONFLICT: the reference is another payment's of the account (a finding; the
--     payment stays CREATED and is asked about later).
CREATE FUNCTION ledger.mark_session_opened(payment uuid, reference text, redirect jsonb,
  claim uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  pay ledger.payments%ROWTYPE;
BEGIN
  PERFORM ledger.session_check('qr_payments');
  PERFORM ledger.write_check();
  SELECT * INTO pay FROM ledger.payments AS p WHERE p.id = payment FOR UPDATE;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  IF pay.state = 'PENDING' AND pay.provider_ref IS NOT DISTINCT FROM reference THEN
    RETURN ledger.service_json(pay, 'UNCHANGED');
  END IF;
  IF pay.state = 'PENDING' THEN
    PERFORM ledger.enter_tenant(pay.tenant_id);
    PERFORM ledger.add_finding(pay, 'REFERENCE_CONFLICT',
      'OPENED_ELSEWHERE:' || pay.id || ':' || coalesce(reference, '-'), reference,
      jsonb_build_object('ourState', pay.state, 'theirState', 'PENDING'));
    RETURN ledger.service_json(pay, 'OPENED_ELSEWHERE');
  END IF;
  IF pay.state <> 'CREATED' THEN
    RETURN ledger.service_json(pay, 'ENDED');
  END IF;
  IF NOT ledger.claim_ok(pay.claim_token, pay.claimed_until, claim) THEN
    RETURN ledger.service_json(pay, 'STALE');
  END IF;
  -- A reference another payment of the account already has: nothing changes, a finding, the
  -- named result REFERENCE_CONFLICT (the payment stays CREATED; the service asks about it).
  -- Two such calls at once: the loser meets the unique index (payments_provider_ref) and the
  -- service retries, which lands here.
  IF reference IS NOT NULL AND EXISTS (
       SELECT 1 FROM ledger.payments AS p
       WHERE p.account_id = pay.account_id AND p.provider_ref = reference AND p.id <> pay.id) THEN
    PERFORM ledger.enter_tenant(pay.tenant_id);
    PERFORM ledger.add_finding(pay, 'REFERENCE_CONFLICT',
      'REFERENCE_CONFLICT:' || pay.id || ':' || reference, reference,
      jsonb_build_object('theirState', 'PENDING'));
    RETURN ledger.service_json(pay, 'REFERENCE_CONFLICT');
  END IF;
  UPDATE ledger.payments AS p
  SET state = 'PENDING', opened_at = now(), redirect = mark_session_opened.redirect,
      provider_ref = coalesce(p.provider_ref, reference), buyer_sealed = NULL,
      buyer_key_version = NULL, claimed_until = NULL, claim_token = NULL, not_before = NULL,
      deferrals = 0
  WHERE (p.tenant_id, p.id) = (pay.tenant_id, pay.id) RETURNING * INTO pay;
  RETURN ledger.service_json(pay, 'OPENED');
END
$$;

-- Records a verified outcome (docs/tahsilat.md "Dağıtım", decisions 55–57). `event`: the stored
-- notification it came from (payment_events of the payment's account), kept on the payment
-- (outcome_event_id). A reference that is not the payment's, or that another payment of the
-- account already has, changes nothing: a REFERENCE_CONFLICT finding and the result
-- REFERENCE_MISMATCH or REFERENCE_CONFLICT (final for that event; the service marks it
-- PROCESSED).
--
-- CAPTURED, with the provider's amount and currency (required): the provider's verified amount is
-- what was captured (decision 55), the payment always ends CAPTURED with captured_minor =
-- `amount`, and the requested amount stays in amount_minor. What goes to the rounds:
--   - same currency, `amount` at least the requested amount, or less on a payment that is not a
--     prepayment: each round of the payment's holds, in their order (oldest first), gets
--     min(hold, what the round may be paid now, what is left of min(amount, requested)) (a late
--     capture: the same over the payment's original holds, so money goes only to its original
--     scope); a prepaid round that owes nothing then is accepted and released;
--   - less than requested on a prepayment, or another currency: nothing, and the prepaid round,
--     if it still waits and no other payment within its bound holds it, is rejected
--     (PAYMENT_FAILED).
-- The rest (captured − shares) stays unallocated and gets an automatic refund (UNALLOCATED, in
-- the captured currency); a different amount writes an AMOUNT_MISMATCH finding, another currency a
-- CURRENCY_MISMATCH one; PAYMENT_CAPTURED goes to the outbox. captured_at: the provider's time,
-- never later than now nor earlier than the payment was created; its business day is the
-- report's (05:00 rule). The result is CAPTURED (with `mismatch`: AMOUNT, CURRENCY or null).
--
-- FAILED, EXPIRED, or CANCELLED (only for a payment the guest asked to give up, decision 57):
-- only from CREATED or PENDING; the holds end, a prepaid round is rejected (PAYMENT_FAILED,
-- PAYMENT_TIMEOUT, PAYMENT_CANCELLED). Reported for a captured payment: unchanged, and a
-- STATE_MISMATCH finding. A repeated or concurrent call finds the outcome in place: UNCHANGED.
--
-- `claim`: the token of the service's claim (claim_ok) — of the event when `event` is given (the
-- event step records what the provider said about the event's payment), else of the payment. A
-- stale claimer gets STALE and nothing changes.
CREATE FUNCTION ledger.record_outcome(payment uuid, outcome text, amount bigint DEFAULT NULL,
  currency text DEFAULT NULL, reference text DEFAULT NULL, occurred_at timestamptz DEFAULT NULL,
  event uuid DEFAULT NULL, claim uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  pay ledger.payments%ROWTYPE;
  vis record;
  hold record;
  captured timestamptz;
  day date;
  settled bigint := 0;
  cap bigint;
  share bigint;
  shares jsonb := '[]';
  left_over bigint;
  was_late boolean;
  same_currency boolean;
  distribute boolean;
  mismatch text;
  holder record;
BEGIN
  PERFORM ledger.session_check('qr_payments');
  PERFORM ledger.write_check();
  IF outcome IS NULL OR outcome NOT IN ('CAPTURED', 'FAILED', 'EXPIRED', 'CANCELLED') THEN
    PERFORM ledger.fail('payments_outcome', 'an outcome is CAPTURED, FAILED, EXPIRED or CANCELLED',
      'invalid_parameter_value');
  END IF;
  IF reference IS NOT NULL AND reference !~ '^[\x21-\x7e]{1,128}$' THEN
    PERFORM ledger.fail('payments_outcome', 'a provider reference is 1–128 printable characters',
      'invalid_parameter_value');
  END IF;
  IF outcome = 'CAPTURED' AND (amount IS NULL OR amount <= 0 OR currency IS NULL
                               OR currency !~ '^[A-Z]{3}$') THEN
    PERFORM ledger.fail('payments_outcome', 'a capture names its amount and currency',
      'invalid_parameter_value');
  END IF;
  SELECT * INTO pay FROM ledger.payments AS p WHERE p.id = payment;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  PERFORM ledger.enter_tenant(pay.tenant_id);
  SELECT * INTO vis FROM public.ledger_visit(pay.tenant_id, pay.visit_id, true);
  SELECT * INTO pay FROM ledger.payments AS p WHERE (p.tenant_id, p.id) = (pay.tenant_id, payment)
  FOR UPDATE;
  IF event IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM ledger.payment_events AS e
       WHERE (e.tenant_id, e.id, e.account_id) = (pay.tenant_id, event, pay.account_id)) THEN
    PERFORM ledger.fail('payments_event', 'the event is not one of this payment''s account',
      'invalid_parameter_value');
  END IF;
  IF event IS NOT NULL THEN
    SELECT e.claim_token, e.claimed_until INTO holder FROM ledger.payment_events AS e
    WHERE (e.tenant_id, e.id) = (pay.tenant_id, event) FOR UPDATE;
  ELSE
    SELECT pay.claim_token, pay.claimed_until INTO holder;
  END IF;
  IF NOT ledger.claim_ok(holder.claim_token, holder.claimed_until, claim) THEN
    RETURN ledger.service_json(pay, 'STALE');
  END IF;
  IF reference IS NOT NULL AND pay.provider_ref IS NOT NULL AND pay.provider_ref <> reference THEN
    PERFORM ledger.add_finding(pay, 'REFERENCE_CONFLICT',
      'REFERENCE_MISMATCH:' || pay.id || ':' || reference, reference,
      jsonb_build_object('theirState', outcome));
    RETURN ledger.service_json(pay, 'REFERENCE_MISMATCH');
  END IF;
  IF reference IS NOT NULL AND pay.provider_ref IS NULL AND EXISTS (
       SELECT 1 FROM ledger.payments AS p
       WHERE p.account_id = pay.account_id AND p.provider_ref = reference AND p.id <> pay.id) THEN
    PERFORM ledger.add_finding(pay, 'REFERENCE_CONFLICT',
      'REFERENCE_CONFLICT:' || pay.id || ':' || reference, reference,
      jsonb_build_object('theirState', outcome));
    RETURN ledger.service_json(pay, 'REFERENCE_CONFLICT');
  END IF;
  IF outcome <> 'CAPTURED' THEN
    IF pay.state = 'CAPTURED' THEN
      PERFORM ledger.add_finding(pay, 'STATE_MISMATCH', 'STATE_MISMATCH:' || pay.id || ':' || outcome,
        reference, jsonb_build_object('ourState', pay.state, 'theirState', outcome));
      RETURN ledger.service_json(pay, 'UNCHANGED');
    END IF;
    IF pay.state NOT IN ('CREATED', 'PENDING') THEN
      RETURN ledger.service_json(pay, 'UNCHANGED');
    END IF;
    IF outcome = 'CANCELLED' AND pay.cancel_requested_at IS NULL THEN
      PERFORM ledger.fail('payments_outcome', 'only a payment the guest gave up is CANCELLED',
        'invalid_parameter_value');
    END IF;
    pay := ledger.end_unpaid(pay, outcome, CASE outcome WHEN 'FAILED' THEN 'PAYMENT_FAILED'
      WHEN 'EXPIRED' THEN 'PAYMENT_TIMEOUT' ELSE 'PAYMENT_CANCELLED' END, event);
    IF reference IS NOT NULL AND pay.provider_ref IS NULL THEN
      UPDATE ledger.payments AS p SET provider_ref = reference
      WHERE (p.tenant_id, p.id) = (pay.tenant_id, pay.id) RETURNING * INTO pay;
    END IF;
    RETURN ledger.service_json(pay, outcome);
  END IF;
  IF pay.state = 'CAPTURED' THEN
    RETURN ledger.service_json(pay, 'UNCHANGED');
  END IF;
  captured := greatest(pay.created_at, least(coalesce(occurred_at, now()), now()));
  day := ledger.business_day(captured, vis.time_zone);
  was_late := pay.state IN ('FAILED', 'EXPIRED', 'CANCELLED');
  same_currency := currency = pay.currency;
  distribute := same_currency AND NOT (pay.prepaid AND amount < pay.amount_minor);
  mismatch := CASE WHEN NOT same_currency THEN 'CURRENCY'
                   WHEN amount <> pay.amount_minor THEN 'AMOUNT' END;
  -- Lock order: the rounds after the payment.
  PERFORM 1 FROM public.ledger_rounds(pay.tenant_id, pay.visit_id, true);
  IF distribute THEN
    cap := least(amount, pay.amount_minor);
    FOR hold IN
      SELECT h.round_id, h.amount_minor, x.payable_minor
      FROM ledger.payment_holds AS h
      JOIN public.ledger_rounds(pay.tenant_id, pay.visit_id, false) AS x ON x.id = h.round_id
      WHERE (h.tenant_id, h.payment_id) = (pay.tenant_id, pay.id)
      ORDER BY h.position
    LOOP
      share := least(hold.amount_minor, greatest(hold.payable_minor, 0), cap - settled);
      IF share > 0 THEN
        PERFORM public.ledger_settle(pay.tenant_id, hold.round_id, pay.id, share,
          vis.closed_at IS NOT NULL, captured, day);
        settled := settled + share;
        shares := shares || jsonb_build_object('roundId', hold.round_id, 'amountMinor', share);
      END IF;
    END LOOP;
  END IF;
  left_over := amount - settled;
  UPDATE ledger.payments AS p
  SET state = 'CAPTURED', ended_at = now(), captured_at = captured, captured_day = day,
      captured_minor = amount, captured_currency = record_outcome.currency, late = was_late,
      after_close = vis.closed_at IS NOT NULL, unallocated_minor = left_over,
      provider_ref = coalesce(p.provider_ref, reference), buyer_sealed = NULL,
      buyer_key_version = NULL, claimed_until = NULL, claim_token = NULL, outcome_event_id = event
  WHERE (p.tenant_id, p.id) = (pay.tenant_id, pay.id) RETURNING * INTO pay;
  IF mismatch IS NOT NULL THEN
    PERFORM ledger.add_finding(pay, mismatch || '_MISMATCH', mismatch || '_MISMATCH:' || pay.id,
      reference, jsonb_build_object('ourAmountMinor', pay.amount_minor,
        'theirAmountMinor', amount, 'currency', pay.currency, 'theirCurrency', currency));
  END IF;
  -- The holds ended with the capture (payments_release_holds): a prepaid round nothing was paid
  -- to, and no other payment within its bound holds, is rejected.
  IF pay.prepaid AND NOT distribute
     AND ledger.round_held(pay.tenant_id, pay.scope_round_id) = 0 THEN
    PERFORM public.ledger_reject_round(pay.tenant_id, pay.scope_round_id, 'PAYMENT_FAILED');
  END IF;
  IF left_over > 0 THEN
    INSERT INTO ledger.refunds (tenant_id, branch_id, visit_id, payment_id, source, method,
      amount_minor, unallocated_minor, currency, state, reason_code, business_day)
    VALUES (pay.tenant_id, pay.branch_id, pay.visit_id, pay.id, 'PROVIDER', 'ONLINE', left_over,
      left_over, record_outcome.currency, 'REQUESTED', 'UNALLOCATED',
      ledger.business_day(now(), vis.time_zone));
  END IF;
  PERFORM public.ledger_outbox(pay.tenant_id, 'PAYMENT_CAPTURED', jsonb_build_object(
    'paymentId', pay.id, 'visitId', pay.visit_id, 'branchId', pay.branch_id,
    'amountMinor', pay.captured_minor, 'currency', pay.captured_currency,
    'requestedMinor', pay.amount_minor, 'capturedAt', pay.captured_at,
    'businessDay', pay.captured_day, 'late', pay.late, 'afterClose', pay.after_close,
    'unallocatedMinor', pay.unallocated_minor, 'shares', shares),
    'PAYMENT_CAPTURED:' || pay.id);
  RETURN ledger.service_json(pay, 'CAPTURED') || jsonb_build_object('mismatch', mismatch);
END
$$;

-- Claims refunds to work on (SKIP LOCKED), each with what to do: SEND (REQUESTED and due, not
-- before its not_before: marked SENDING here, in this transaction, before the provider is
-- called), ASK (UNKNOWN and due, or SENDING whose lease ran out: the send may have reached the
-- provider, so it becomes UNKNOWN and is never sent again). Fair across accounts as
-- claim_payments (every account's first before any account's second); each row carries a fresh
-- claim_token and lease_ms. Returns what the provider call needs. As claim_payments, refunds of
-- an account switched off on the platform are skipped and reported (action BLOCKED, one row per
-- account).
CREATE FUNCTION ledger.claim_refunds(batch integer, lease_seconds integer DEFAULT 60)
RETURNS TABLE (refund_id uuid, tenant_id uuid, action text, state text, attempts integer,
  payment_id uuid, account_id uuid, provider text, account_mode text, credential bytea,
  key_version integer, credential_version integer, order_code text, payment_ref text,
  provider_ref text, amount_minor bigint, currency text, created_at timestamptz,
  sent_at timestamptz, claim_token uuid, lease_ms integer)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  f ledger.refunds%ROWTYPE;
  pay ledger.payments%ROWTYPE;
  acct ledger.payment_accounts%ROWTYPE;
  todo text;
BEGIN
  PERFORM ledger.session_check('qr_payments');
  IF batch IS NULL OR batch < 1 OR batch > 100 OR lease_seconds IS NULL
     OR lease_seconds NOT BETWEEN 5 AND 600 THEN
    PERFORM ledger.fail('payments_claim', 'a batch of 1–100 and a lease of 5–600 seconds',
      'invalid_parameter_value');
  END IF;
  FOR f IN
    SELECT x.* FROM ledger.refunds AS x
    WHERE (x.tenant_id, x.id) IN (
        SELECT c.tenant_id, c.id FROM (
          SELECT y.tenant_id, y.id, y.created_at,
                 row_number() OVER (PARTITION BY p.account_id ORDER BY y.created_at, y.id) AS rank
          FROM ledger.refunds AS y
          JOIN ledger.payments AS p ON (p.tenant_id, p.id) = (y.tenant_id, y.payment_id)
          JOIN ledger.payment_accounts AS a ON (a.tenant_id, a.id) = (p.tenant_id, p.account_id)
          WHERE y.state IN ('REQUESTED', 'SENDING', 'UNKNOWN')
            AND (y.claimed_until IS NULL OR y.claimed_until < now())
            AND (y.state = 'SENDING' OR y.not_before IS NULL OR y.not_before <= now())
            AND ledger.mode_enabled(a.provider, a.mode)
        ) AS c
        ORDER BY c.rank, c.created_at, c.id LIMIT batch)
      AND x.state IN ('REQUESTED', 'SENDING', 'UNKNOWN')
      AND (x.claimed_until IS NULL OR x.claimed_until < now())
      AND (x.state = 'SENDING' OR x.not_before IS NULL OR x.not_before <= now())
    ORDER BY x.created_at, x.id
    FOR UPDATE OF x SKIP LOCKED
  LOOP
    todo := CASE f.state WHEN 'REQUESTED' THEN 'SEND' ELSE 'ASK' END;
    UPDATE ledger.refunds AS x
    SET state = CASE f.state WHEN 'REQUESTED' THEN 'SENDING' ELSE 'UNKNOWN' END,
        sent_at = coalesce(x.sent_at, now()),
        claimed_until = now() + make_interval(secs => lease_seconds),
        claim_token = gen_random_uuid(),
        attempts = x.attempts + 1
    WHERE (x.tenant_id, x.id) = (f.tenant_id, f.id) RETURNING * INTO f;
    SELECT * INTO pay FROM ledger.payments AS p WHERE (p.tenant_id, p.id) = (f.tenant_id, f.payment_id);
    SELECT * INTO acct FROM ledger.payment_accounts AS a
    WHERE (a.tenant_id, a.id) = (pay.tenant_id, pay.account_id);
    refund_id := f.id; tenant_id := f.tenant_id; action := todo; state := f.state;
    attempts := f.attempts; payment_id := pay.id; account_id := acct.id;
    provider := acct.provider; account_mode := acct.mode; credential := acct.credential;
    key_version := acct.key_version; credential_version := acct.credential_version;
    order_code := pay.order_code; payment_ref := pay.provider_ref; provider_ref := f.provider_ref;
    amount_minor := f.amount_minor; currency := f.currency; created_at := f.created_at;
    sent_at := f.sent_at; claim_token := f.claim_token; lease_ms := lease_seconds * 1000;
    RETURN NEXT;
  END LOOP;
  FOR acct IN
    SELECT a.* FROM ledger.payment_accounts AS a
    WHERE NOT ledger.mode_enabled(a.provider, a.mode) ORDER BY a.created_at, a.id
  LOOP
    CONTINUE WHEN NOT EXISTS (
      SELECT 1 FROM ledger.payments AS p
      JOIN ledger.refunds AS x ON (x.tenant_id, x.payment_id) = (p.tenant_id, p.id)
      WHERE p.account_id = acct.id AND x.state IN ('REQUESTED', 'SENDING', 'UNKNOWN'));
    refund_id := NULL; tenant_id := acct.tenant_id; action := 'BLOCKED'; state := NULL;
    attempts := NULL; payment_id := NULL; account_id := acct.id; provider := acct.provider;
    account_mode := acct.mode; credential := NULL; key_version := NULL;
    credential_version := NULL; order_code := NULL; payment_ref := NULL; provider_ref := NULL;
    amount_minor := NULL; currency := NULL; created_at := NULL; sent_at := NULL;
    claim_token := NULL; lease_ms := NULL;
    RETURN NEXT;
  END LOOP;
END
$$;

-- Ends a refund the caller holds (locked, in its tenant, under its visit lock): the state, the
-- provider reference, who settled it by hand and why (resolve_refund), the outbox on SUCCEEDED,
-- and for a FAILED automatic (UNALLOCATED) refund the next attempt or a REFUND_STUCK finding
-- (PAYMENT_LIMITS.refundRetry: attempts 2 … 5, after 5, 20, 80 and 320 minutes). Returns the
-- refund JSON with `result` and `retryId`.
CREATE FUNCTION ledger.finish_refund(f ledger.refunds, verdict text, ref text, actor uuid,
  why text)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  retry ledger.refunds%ROWTYPE;
  pay ledger.payments%ROWTYPE;
  vis record;
BEGIN
  SELECT * INTO vis FROM public.ledger_visit(f.tenant_id, f.visit_id, false);
  SELECT * INTO pay FROM ledger.payments AS p WHERE (p.tenant_id, p.id) = (f.tenant_id, f.payment_id);
  UPDATE ledger.refunds AS x
  SET state = verdict, provider_ref = coalesce(x.provider_ref, ref), claimed_until = NULL,
      claim_token = NULL,
      completed_at = CASE WHEN verdict IN ('SUCCEEDED', 'FAILED') THEN now() END,
      completed_day = CASE WHEN verdict IN ('SUCCEEDED', 'FAILED')
        THEN ledger.business_day(now(), vis.time_zone) END,
      resolved_by = actor, resolution_reason = why
  WHERE (x.tenant_id, x.id) = (f.tenant_id, f.id) RETURNING * INTO f;
  IF verdict = 'SUCCEEDED' THEN
    PERFORM public.ledger_outbox(f.tenant_id, 'REFUND_SUCCEEDED', jsonb_build_object(
      'refundId', f.id, 'paymentId', f.payment_id, 'visitId', f.visit_id,
      'branchId', f.branch_id, 'source', f.source, 'method', f.method,
      'amountMinor', f.amount_minor, 'currency', f.currency, 'reasonCode', f.reason_code,
      'allocations', coalesce((SELECT jsonb_agg(jsonb_build_object('roundId', a.round_id,
          'amountMinor', a.amount_minor) ORDER BY a.round_id)
        FROM ledger.refund_allocations AS a
        WHERE (a.tenant_id, a.refund_id) = (f.tenant_id, f.id)), '[]')),
      'REFUND_SUCCEEDED:' || f.id);
  END IF;
  IF verdict = 'FAILED' AND f.reason_code = 'UNALLOCATED' THEN
    IF f.attempt_no < 5 THEN
      INSERT INTO ledger.refunds (tenant_id, branch_id, visit_id, payment_id, source, method,
        amount_minor, unallocated_minor, currency, state, reason_code, business_day, attempt_no,
        not_before, retry_of)
      VALUES (f.tenant_id, f.branch_id, f.visit_id, f.payment_id, 'PROVIDER', 'ONLINE',
        f.amount_minor, f.unallocated_minor, f.currency, 'REQUESTED', 'UNALLOCATED',
        ledger.business_day(now(), vis.time_zone), f.attempt_no + 1,
        now() + make_interval(mins => (ARRAY[5, 20, 80, 320])[f.attempt_no]), f.id)
      RETURNING * INTO retry;
    ELSE
      PERFORM ledger.add_finding(pay, 'REFUND_STUCK', 'REFUND_STUCK:' || f.id, NULL,
        jsonb_build_object('theirAmountMinor', f.amount_minor, 'currency', f.currency,
          'count', f.attempt_no), f.id);
    END IF;
  END IF;
  RETURN ledger.refund_json(f) || jsonb_build_object('result', verdict, 'retryId', retry.id);
END
$$;

-- What the provider said about a refund: SUCCEEDED or FAILED (final), UNKNOWN (ask again later;
-- never sent again), NOT_FOUND (the provider does not know it): a SENDING or UNKNOWN refund sent
-- at least 24 hours ago (PAYMENT_LIMITS.unknownRefundHours) is then FAILED, a younger one stays
-- (or becomes) UNKNOWN. The service answers NOT_FOUND only through an adapter that can look
-- refunds up (capabilities.refundLookup, decision 60); without one an UNKNOWN refund waits for
-- staff (resolve_refund). From REQUESTED only FAILED (it was never sent). The same answer again:
-- UNCHANGED; a final refund told otherwise: refunds_transition. A refund that is (still) UNKNOWN
-- is asked again only after a back-off (PAYMENT_LIMITS.deferral). `claim`: the token of the
-- service's claim (claim_ok); a stale claimer gets the result STALE and nothing changes.
-- SUCCEEDED writes REFUND_SUCCEEDED to the outbox; a FAILED automatic refund is requested again
-- (finish_refund).
CREATE FUNCTION ledger.complete_refund(refund uuid, outcome text, ref text DEFAULT NULL,
  claim uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  f ledger.refunds%ROWTYPE;
  verdict text := outcome;
  result jsonb;
BEGIN
  PERFORM ledger.session_check('qr_payments');
  PERFORM ledger.write_check();
  IF outcome IS NULL OR outcome NOT IN ('SUCCEEDED', 'FAILED', 'UNKNOWN', 'NOT_FOUND') THEN
    PERFORM ledger.fail('refunds_outcome',
      'an outcome is SUCCEEDED, FAILED, UNKNOWN or NOT_FOUND', 'invalid_parameter_value');
  END IF;
  SELECT * INTO f FROM ledger.refunds AS x WHERE x.id = refund AND x.source = 'PROVIDER';
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  PERFORM ledger.enter_tenant(f.tenant_id);
  PERFORM 1 FROM public.ledger_visit(f.tenant_id, f.visit_id, true);
  SELECT * INTO f FROM ledger.refunds AS x WHERE (x.tenant_id, x.id) = (f.tenant_id, refund)
  FOR UPDATE;
  IF NOT ledger.claim_ok(f.claim_token, f.claimed_until, claim) THEN
    RETURN ledger.refund_json(f) || jsonb_build_object('result', 'STALE');
  END IF;
  IF outcome = 'NOT_FOUND' THEN
    verdict := CASE
      WHEN f.state IN ('SENDING', 'UNKNOWN') AND f.sent_at <= now() - interval '24 hours'
        THEN 'FAILED'
      WHEN f.state IN ('SENDING', 'UNKNOWN') THEN 'UNKNOWN'
      WHEN f.state = 'FAILED' THEN 'FAILED'
      ELSE 'NOT_FOUND' END;
  END IF;
  IF f.state = verdict THEN
    -- Still UNKNOWN: asked again only after a back-off (PAYMENT_LIMITS.deferral).
    UPDATE ledger.refunds AS x SET claimed_until = NULL, claim_token = NULL,
        provider_ref = coalesce(x.provider_ref, ref),
        not_before = CASE WHEN verdict = 'UNKNOWN' THEN now() + ledger.backoff(x.deferrals)
                          ELSE x.not_before END,
        deferrals = x.deferrals + CASE WHEN verdict = 'UNKNOWN' THEN 1 ELSE 0 END
    WHERE (x.tenant_id, x.id) = (f.tenant_id, f.id) RETURNING * INTO f;
    RETURN ledger.refund_json(f) || jsonb_build_object('result', 'UNCHANGED');
  END IF;
  IF NOT ledger.refund_transition_allowed(f.state, verdict) OR verdict = 'REQUESTED' THEN
    PERFORM ledger.fail('refunds_transition',
      format('a refund cannot go from %s to %s', f.state, outcome));
  END IF;
  result := ledger.finish_refund(f, verdict, ref, NULL, NULL);
  IF verdict = 'UNKNOWN' THEN
    UPDATE ledger.refunds AS x
    SET not_before = now() + ledger.backoff(x.deferrals), deferrals = x.deferrals + 1
    WHERE (x.tenant_id, x.id) = (f.tenant_id, f.id);
  END IF;
  RETURN result;
END
$$;

-- The service gives a refund it claimed for SEND back, unsent (decision 60, docs/tahsilat.md
-- "İade gönderilmediyse"): nothing left its process (the breaker was open, the host was refused,
-- the account could not be bound, or the lease was too short for the call). SENDING → REQUESTED,
-- sent_at cleared, not sent again before a back-off (PAYMENT_LIMITS.deferral). Only the holder of
-- the claim (`claim`); RELEASED, STALE (another holder, or the lease ran out and the refund went
-- UNKNOWN: then it is asked about, never re-sent), UNCHANGED (not SENDING), NULL (no such refund).
CREATE FUNCTION ledger.release_refund(refund uuid, claim uuid) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  f ledger.refunds%ROWTYPE;
BEGIN
  PERFORM ledger.session_check('qr_payments');
  PERFORM ledger.write_check();
  SELECT * INTO f FROM ledger.refunds AS x WHERE x.id = refund AND x.source = 'PROVIDER' FOR UPDATE;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  IF claim IS NULL OR f.claim_token IS DISTINCT FROM claim THEN
    RETURN 'STALE';
  END IF;
  IF f.state <> 'SENDING' THEN
    RETURN 'UNCHANGED';
  END IF;
  PERFORM ledger.enter_tenant(f.tenant_id);
  UPDATE ledger.refunds AS x
  SET state = 'REQUESTED', sent_at = NULL, claimed_until = NULL, claim_token = NULL,
      not_before = now() + ledger.backoff(x.deferrals), deferrals = x.deferrals + 1
  WHERE (x.tenant_id, x.id) = (f.tenant_id, f.id);
  RETURN 'RELEASED';
END
$$;

-- The service could not finish an item it claimed (no definite answer, a lease too short for the
-- next call, an account it cannot use, a failure of its own): it waits a back-off before it is
-- claimed again (PAYMENT_LIMITS.deferral: min(600, 10 · 2^n) seconds for the n-th deferral), and
-- the claim ends. `kind`: PAYMENT (CREATED or PENDING), REFUND (REQUESTED or UNKNOWN) or EVENT
-- (RECEIVED). Only the holder of the claim (`claim`). DEFERRED, STALE, UNCHANGED (the item is
-- not in a state that waits), NULL (no such item). A guest's cancel or check request clears the
-- back-off of a payment (guest_cancel_payment, guest_check_payment).
CREATE FUNCTION ledger.defer_claim(kind text, item uuid, claim uuid) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  token uuid;
  current_state text;
  tenant uuid;
BEGIN
  PERFORM ledger.session_check('qr_payments');
  PERFORM ledger.write_check();
  IF kind IS NULL OR kind NOT IN ('PAYMENT', 'REFUND', 'EVENT') THEN
    PERFORM ledger.fail('payments_claim', 'a kind is PAYMENT, REFUND or EVENT',
      'invalid_parameter_value');
  END IF;
  IF kind = 'PAYMENT' THEN
    SELECT x.claim_token, x.state, x.tenant_id INTO token, current_state, tenant
    FROM ledger.payments AS x WHERE x.id = item FOR UPDATE;
  ELSIF kind = 'REFUND' THEN
    SELECT x.claim_token, x.state, x.tenant_id INTO token, current_state, tenant
    FROM ledger.refunds AS x WHERE x.id = item FOR UPDATE;
  ELSE
    SELECT x.claim_token, x.state, x.tenant_id INTO token, current_state, tenant
    FROM ledger.payment_events AS x WHERE x.id = item FOR UPDATE;
  END IF;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  IF claim IS NULL OR token IS DISTINCT FROM claim THEN
    RETURN 'STALE';
  END IF;
  PERFORM ledger.enter_tenant(tenant);
  IF kind = 'PAYMENT' AND current_state IN ('CREATED', 'PENDING') THEN
    UPDATE ledger.payments AS x
    SET claimed_until = NULL, claim_token = NULL, check_requested_at = NULL,
        not_before = now() + ledger.backoff(x.deferrals), deferrals = x.deferrals + 1
    WHERE (x.tenant_id, x.id) = (tenant, item);
  ELSIF kind = 'REFUND' AND current_state IN ('REQUESTED', 'UNKNOWN') THEN
    UPDATE ledger.refunds AS x
    SET claimed_until = NULL, claim_token = NULL,
        not_before = now() + ledger.backoff(x.deferrals), deferrals = x.deferrals + 1
    WHERE (x.tenant_id, x.id) = (tenant, item);
  ELSIF kind = 'EVENT' AND current_state = 'RECEIVED' THEN
    UPDATE ledger.payment_events AS x
    SET claimed_until = NULL, claim_token = NULL,
        not_before = now() + ledger.backoff(x.deferrals), deferrals = x.deferrals + 1
    WHERE (x.tenant_id, x.id) = (tenant, item);
  ELSE
    RETURN 'UNCHANGED';
  END IF;
  RETURN 'DEFERRED';
END
$$;

-- Claims stored notifications to verify (SKIP LOCKED), with the account's sealed credential and
-- the sealed body (NULL once purged: the service marks such an event INVALID). Fair across
-- accounts as claim_payments: every account's oldest before any account's second, so a flood of
-- junk at one account never delays another's genuine notification. A deferred event waits until
-- its not_before. Each row carries a fresh claim_token and lease_ms. As claim_payments, events of
-- an account switched off on the platform are skipped and reported (action BLOCKED, one row per
-- account, no event); stored events carry `action` CHECK.
CREATE FUNCTION ledger.claim_events(batch integer, lease_seconds integer DEFAULT 60)
RETURNS TABLE (event_id uuid, tenant_id uuid, action text, account_id uuid, provider text,
  account_mode text, credential bytea, key_version integer, credential_version integer,
  digest bytea, body_sealed bytea, body_key_version integer, received_at timestamptz,
  attempts integer, claim_token uuid, lease_ms integer)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  e ledger.payment_events%ROWTYPE;
  acct ledger.payment_accounts%ROWTYPE;
BEGIN
  PERFORM ledger.session_check('qr_payments');
  IF batch IS NULL OR batch < 1 OR batch > 100 OR lease_seconds IS NULL
     OR lease_seconds NOT BETWEEN 5 AND 600 THEN
    PERFORM ledger.fail('payments_claim', 'a batch of 1–100 and a lease of 5–600 seconds',
      'invalid_parameter_value');
  END IF;
  FOR e IN
    SELECT x.* FROM ledger.payment_events AS x
    WHERE (x.tenant_id, x.id) IN (
        SELECT c.tenant_id, c.id FROM (
          SELECT y.tenant_id, y.id, y.received_at,
                 row_number() OVER (PARTITION BY y.account_id ORDER BY y.received_at, y.id) AS rank
          FROM ledger.payment_events AS y
          JOIN ledger.payment_accounts AS a ON (a.tenant_id, a.id) = (y.tenant_id, y.account_id)
          WHERE y.state = 'RECEIVED' AND (y.claimed_until IS NULL OR y.claimed_until < now())
            AND (y.not_before IS NULL OR y.not_before <= now())
            AND ledger.mode_enabled(a.provider, a.mode)
        ) AS c
        ORDER BY c.rank, c.received_at, c.id LIMIT batch)
      AND x.state = 'RECEIVED' AND (x.claimed_until IS NULL OR x.claimed_until < now())
      AND (x.not_before IS NULL OR x.not_before <= now())
    ORDER BY x.received_at, x.id
    FOR UPDATE OF x SKIP LOCKED
  LOOP
    UPDATE ledger.payment_events AS x
    SET claimed_until = now() + make_interval(secs => lease_seconds),
        claim_token = gen_random_uuid(), attempts = x.attempts + 1
    WHERE (x.tenant_id, x.id) = (e.tenant_id, e.id) RETURNING * INTO e;
    SELECT * INTO acct FROM ledger.payment_accounts AS a
    WHERE (a.tenant_id, a.id) = (e.tenant_id, e.account_id);
    event_id := e.id; tenant_id := e.tenant_id; action := 'CHECK'; account_id := e.account_id;
    provider := acct.provider; account_mode := acct.mode; credential := acct.credential;
    key_version := acct.key_version; credential_version := acct.credential_version;
    digest := e.digest; body_sealed := e.body_sealed; body_key_version := e.body_key_version;
    received_at := e.received_at; attempts := e.attempts; claim_token := e.claim_token;
    lease_ms := lease_seconds * 1000;
    RETURN NEXT;
  END LOOP;
  FOR acct IN
    SELECT a.* FROM ledger.payment_accounts AS a
    WHERE NOT ledger.mode_enabled(a.provider, a.mode) ORDER BY a.created_at, a.id
  LOOP
    CONTINUE WHEN NOT EXISTS (SELECT 1 FROM ledger.payment_events AS x
                              WHERE x.account_id = acct.id AND x.state = 'RECEIVED');
    event_id := NULL; tenant_id := acct.tenant_id; action := 'BLOCKED'; account_id := acct.id;
    provider := acct.provider; account_mode := acct.mode; credential := NULL;
    key_version := NULL; credential_version := NULL; digest := NULL; body_sealed := NULL;
    body_key_version := NULL; received_at := NULL; attempts := NULL; claim_token := NULL;
    lease_ms := NULL;
    RETURN NEXT;
  END LOOP;
END
$$;

-- Rejects, by nobody, the rounds waiting for payment that no payment holds within its bound any
-- more (decision 56): their payment passed its expiry plus five minutes without a verified
-- outcome, or none was ever started within the point's payment.timeoutMinutes plus five minutes
-- of the round's creation (PAYMENT_TIMEOUT). The payment itself stays PENDING until the provider
-- answers; a capture arriving later finds the round not payable any more and is refunded
-- (record_outcome). Claim-style, as the payments service's other steps: at most `batch`
-- candidates (ledger_waiting_rounds), each visit taken with SKIP LOCKED (a visit another writer
-- holds is left for the next run), every check repeated under the visit and round locks, so two
-- instances or a repeated call reject a round once. Returns one row per candidate: REJECTED,
-- WAITING (still within its bound), BUSY (visit locked) or UNCHANGED (no longer waiting).
CREATE FUNCTION ledger.expire_prepaid_rounds(batch integer)
RETURNS TABLE (round_id uuid, tenant_id uuid, result text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  c record;
  vis record;
  cfg record;
BEGIN
  PERFORM ledger.session_check('qr_payments');
  PERFORM ledger.write_check();
  IF batch IS NULL OR batch < 1 OR batch > 100 THEN
    PERFORM ledger.fail('payments_claim', 'a batch of 1–100', 'invalid_parameter_value');
  END IF;
  FOR c IN SELECT * FROM public.ledger_waiting_rounds(batch) LOOP
    round_id := c.round_id; tenant_id := c.tenant_id;
    PERFORM ledger.enter_tenant(c.tenant_id);
    IF NOT public.ledger_try_visit(c.tenant_id, c.visit_id) THEN
      result := 'BUSY';
      RETURN NEXT;
      CONTINUE;
    END IF;
    SELECT * INTO vis FROM public.ledger_visit(c.tenant_id, c.visit_id, false);
    SELECT * INTO cfg FROM public.ledger_point_payment(c.tenant_id, vis.point_id);
    -- Lock order: the rounds after the visit.
    PERFORM 1 FROM public.ledger_rounds(c.tenant_id, c.visit_id, true);
    IF NOT EXISTS (SELECT 1 FROM public.ledger_rounds(c.tenant_id, c.visit_id, false) AS x
                   WHERE x.id = c.round_id AND x.state = 'AWAITING_PAYMENT') THEN
      result := 'UNCHANGED';
    ELSIF c.created_at + make_interval(mins => cfg.timeout_minutes + 5) > now()
       OR EXISTS (SELECT 1 FROM ledger.payments AS p
                  WHERE (p.tenant_id, p.scope_round_id) = (c.tenant_id, c.round_id)
                    AND p.state IN ('CREATED', 'PENDING') AND ledger.within_bound(p.expires_at))
    THEN
      result := 'WAITING';
    ELSE
      PERFORM public.ledger_reject_round(c.tenant_id, c.round_id, 'PAYMENT_TIMEOUT');
      result := 'REJECTED';
    END IF;
    RETURN NEXT;
  END LOOP;
END
$$;

-- A verified event: PROCESSED with the allow-listed fields the service parsed (reference,
-- amount, currency, status, time) and the payment it names (by provider reference or order
-- code, within the event's account); or INVALID with a short reason code (bad signature, body
-- gone, no adapter or credential for the account), whose sealed body is removed at once (the
-- digest stays: the same delivery again is still recognised). Once only: the same outcome again
-- is UNCHANGED, another one payment_events_transition. `claim`: the token of the service's claim
-- (claim_ok); a stale claimer gets the result STALE and nothing changes.
CREATE FUNCTION ledger.mark_event(event uuid, outcome text, invalid_reason text DEFAULT NULL,
  reference text DEFAULT NULL, amount bigint DEFAULT NULL, currency text DEFAULT NULL,
  status text DEFAULT NULL, at timestamptz DEFAULT NULL, claim uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  e ledger.payment_events%ROWTYPE;
  matched uuid;
BEGIN
  PERFORM ledger.session_check('qr_payments');
  IF outcome IS NULL OR outcome NOT IN ('PROCESSED', 'INVALID') THEN
    PERFORM ledger.fail('payment_events_outcome', 'an outcome is PROCESSED or INVALID',
      'invalid_parameter_value');
  END IF;
  SELECT * INTO e FROM ledger.payment_events AS x WHERE x.id = event FOR UPDATE;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  IF e.state <> 'RECEIVED' THEN
    IF e.state = outcome THEN
      RETURN jsonb_build_object('result', 'UNCHANGED', 'id', e.id, 'state', e.state,
        'paymentId', e.payment_id);
    END IF;
    PERFORM ledger.fail('payment_events_transition', 'the event was processed already');
  END IF;
  IF NOT ledger.claim_ok(e.claim_token, e.claimed_until, claim) THEN
    RETURN jsonb_build_object('result', 'STALE', 'id', e.id, 'state', e.state,
      'paymentId', e.payment_id);
  END IF;
  IF outcome = 'PROCESSED' AND reference IS NOT NULL THEN
    SELECT p.id INTO matched FROM ledger.payments AS p
    WHERE p.account_id = e.account_id AND (p.provider_ref = reference OR p.order_code = reference)
    LIMIT 1;
  END IF;
  UPDATE ledger.payment_events AS x
  SET state = outcome, processed_at = now(), claimed_until = NULL, claim_token = NULL,
      body_sealed = CASE WHEN outcome = 'INVALID' THEN NULL ELSE x.body_sealed END,
      body_purged_at = CASE WHEN outcome = 'INVALID' THEN coalesce(x.body_purged_at, now())
        ELSE x.body_purged_at END,
      invalid_reason = CASE WHEN outcome = 'INVALID' THEN coalesce(mark_event.invalid_reason,
        'INVALID') END,
      parsed_ref = CASE WHEN outcome = 'PROCESSED' THEN reference END,
      parsed_amount_minor = CASE WHEN outcome = 'PROCESSED' THEN amount END,
      parsed_currency = CASE WHEN outcome = 'PROCESSED' THEN currency END,
      parsed_status = CASE WHEN outcome = 'PROCESSED' THEN status END,
      parsed_at = CASE WHEN outcome = 'PROCESSED' THEN at END,
      payment_id = matched
  WHERE (x.tenant_id, x.id) = (e.tenant_id, e.id) RETURNING * INTO e;
  RETURN jsonb_build_object('result', e.state, 'id', e.id, 'state', e.state,
    'paymentId', e.payment_id);
END
$$;

-- A payment of an account by the provider's reference or our order code (events, reconciliation).
CREATE FUNCTION ledger.find_payment(account uuid, reference text)
RETURNS TABLE (payment_id uuid, tenant_id uuid, state text, amount_minor bigint, currency text,
  order_code text, provider_ref text, expires_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM ledger.session_check('qr_payments');
  RETURN QUERY
    SELECT p.id, p.tenant_id, p.state, p.amount_minor, p.currency, p.order_code, p.provider_ref,
           p.expires_at
    FROM ledger.payments AS p WHERE p.account_id = account AND p.provider_ref = reference
    UNION ALL
    SELECT p.id, p.tenant_id, p.state, p.amount_minor, p.currency, p.order_code, p.provider_ref,
           p.expires_at
    FROM ledger.payments AS p WHERE p.account_id = account AND p.order_code = reference
      AND p.provider_ref IS DISTINCT FROM reference
    LIMIT 1;
END
$$;

-- Claims accounts to reconcile, one UTC day each (docs/tahsilat.md "Mutabakat"): an account that
-- still has its credential and whose provider and mode are enabled, the day after the last one it
-- reconciled (reconciliation_state; a new account starts with yesterday, one far behind with
-- PAYMENT_LIMITS.reconcileCatchUpDays ago — recording an idempotent account-level
-- RECONCILIATION_GAP finding whenever unreconciled days are skipped), once that day ended more
-- than 90 minutes ago (late captures and the window's margin). SKIP LOCKED, leased for
-- `lease_seconds`, with a fresh claim_token; a lease that runs out hands the account on (that is
-- the back-off of a failed run). Its own schedule and lane in the service: never in the way of
-- events and payments.
CREATE FUNCTION ledger.claim_reconciliation(batch integer, lease_seconds integer DEFAULT 300)
RETURNS TABLE (account_id uuid, tenant_id uuid, provider text, account_mode text,
  credential bytea, key_version integer, credential_version integer, day date, claim_token uuid,
  lease_ms integer)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  today date := (now() AT TIME ZONE 'UTC')::date;
  st ledger.reconciliation_state%ROWTYPE;
  acct ledger.payment_accounts%ROWTYPE;
  next_day date;
  gap_from date;
  gap_to date;
BEGIN
  PERFORM ledger.session_check('qr_payments');
  PERFORM ledger.write_check();
  IF batch IS NULL OR batch < 1 OR batch > 100 OR lease_seconds IS NULL
     OR lease_seconds NOT BETWEEN 5 AND 600 THEN
    PERFORM ledger.fail('payments_claim', 'a batch of 1–100 and a lease of 5–600 seconds',
      'invalid_parameter_value');
  END IF;
  INSERT INTO ledger.reconciliation_state (tenant_id, account_id)
  SELECT a.tenant_id, a.id FROM ledger.payment_accounts AS a WHERE a.credential IS NOT NULL
  ON CONFLICT DO NOTHING;
  FOR st IN
    SELECT r.* FROM ledger.reconciliation_state AS r
    JOIN ledger.payment_accounts AS a ON (a.tenant_id, a.id) = (r.tenant_id, r.account_id)
    WHERE a.credential IS NOT NULL AND ledger.mode_enabled(a.provider, a.mode)
      AND (r.claimed_until IS NULL OR r.claimed_until < now())
      AND greatest(coalesce(r.reconciled_through + 1, today - 1), today - 7) + 1
          + interval '90 minutes' <= (now() AT TIME ZONE 'UTC')
    ORDER BY r.reconciled_through NULLS FIRST, r.account_id LIMIT batch
    FOR UPDATE OF r SKIP LOCKED
  LOOP
    next_day := greatest(coalesce(st.reconciled_through + 1, today - 1), today - 7);
    IF st.reconciled_through IS NOT NULL AND st.reconciled_through + 1 < next_day THEN
      gap_from := st.reconciled_through + 1;
      gap_to := next_day - 1;
      PERFORM ledger.record_finding(
        st.account_id,
        'RECONCILIATION_GAP',
        'RECONCILIATION_GAP:' || st.account_id::text || ':' || gap_from::text || '..' || gap_to::text,
        NULL,
        NULL,
        NULL,
        gap_from,
        jsonb_build_object(
          'at', gap_from::text || '..' || gap_to::text,
          'count', (gap_to - gap_from) + 1,
          'reason', 'CATCH_UP_WINDOW'
        )
      );
    END IF;
    UPDATE ledger.reconciliation_state AS r
    SET claimed_until = now() + make_interval(secs => lease_seconds),
        claim_token = gen_random_uuid(), updated_at = now()
    WHERE (r.tenant_id, r.account_id) = (st.tenant_id, st.account_id) RETURNING * INTO st;
    SELECT * INTO acct FROM ledger.payment_accounts AS a
    WHERE (a.tenant_id, a.id) = (st.tenant_id, st.account_id);
    account_id := acct.id; tenant_id := acct.tenant_id; provider := acct.provider;
    account_mode := acct.mode; credential := acct.credential; key_version := acct.key_version;
    credential_version := acct.credential_version; day := next_day;
    claim_token := st.claim_token; lease_ms := lease_seconds * 1000;
    RETURN NEXT;
  END LOOP;
END
$$;

-- The account's `day` is reconciled (its findings written): its progress moves to that day and
-- the claim ends. Only the holder of the claim: RECONCILED, STALE, or NULL (no such account).
CREATE FUNCTION ledger.mark_reconciled(account uuid, claim uuid, day date) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  st ledger.reconciliation_state%ROWTYPE;
BEGIN
  PERFORM ledger.session_check('qr_payments');
  PERFORM ledger.write_check();
  SELECT * INTO st FROM ledger.reconciliation_state AS r WHERE r.account_id = account FOR UPDATE;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  IF claim IS NULL OR st.claim_token IS DISTINCT FROM claim OR day IS NULL THEN
    RETURN 'STALE';
  END IF;
  UPDATE ledger.reconciliation_state AS r
  SET reconciled_through = greatest(r.reconciled_through, mark_reconciled.day),
      claimed_until = NULL, claim_token = NULL, updated_at = now()
  WHERE (r.tenant_id, r.account_id) = (st.tenant_id, st.account_id);
  RETURN 'RECONCILED';
END
$$;

-- Our side of a reconciliation window of an account (at most three days: the provider lists by
-- calendar day, so a business day is matched over a window covering two): payments created or
-- captured in it and refunds created or completed in it.
CREATE FUNCTION ledger.reconcile_window(account uuid, from_at timestamptz, to_at timestamptz)
RETURNS TABLE (kind text, id uuid, tenant_id uuid, state text, amount_minor bigint,
  currency text, order_code text, provider_ref text, at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM ledger.session_check('qr_payments');
  IF from_at IS NULL OR to_at IS NULL OR to_at <= from_at OR to_at - from_at > interval '3 days'
  THEN
    PERFORM ledger.fail('payments_window', 'a window of at most three days',
      'invalid_parameter_value');
  END IF;
  RETURN QUERY
    SELECT 'PAYMENT'::text, p.id, p.tenant_id, p.state,
           coalesce(p.captured_minor, p.amount_minor),
           coalesce(p.captured_currency, p.currency),
           p.order_code, p.provider_ref, coalesce(p.captured_at, p.created_at)
    FROM ledger.payments AS p
    WHERE p.account_id = account
      AND ((p.created_at >= from_at AND p.created_at < to_at)
        OR (p.captured_at >= from_at AND p.captured_at < to_at))
    UNION ALL
    SELECT 'REFUND'::text, f.id, f.tenant_id, f.state, f.amount_minor, f.currency, p.order_code,
           f.provider_ref, coalesce(f.completed_at, f.created_at)
    FROM ledger.refunds AS f
    JOIN ledger.payments AS p ON (p.tenant_id, p.id) = (f.tenant_id, f.payment_id)
    WHERE p.account_id = account
      AND ((f.created_at >= from_at AND f.created_at < to_at)
        OR (f.completed_at >= from_at AND f.completed_at < to_at));
END
$$;

-- Writes a reconciliation finding once per dedupe key. details: only the allow-listed keys
-- ourAmountMinor, theirAmountMinor, ourState, theirState, currency, theirCurrency, at, count,
-- reason, each a number or a string of at most 64 characters. Returns whether it was new.
CREATE FUNCTION ledger.record_finding(account uuid, kind text, dedupe text,
  payment uuid DEFAULT NULL, refund uuid DEFAULT NULL, reference text DEFAULT NULL,
  day date DEFAULT NULL, details jsonb DEFAULT '{}') RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  acct ledger.payment_accounts%ROWTYPE;
  inserted uuid;
BEGIN
  PERFORM ledger.session_check('qr_payments');
  IF details IS NULL OR jsonb_typeof(details) <> 'object' OR EXISTS (
       SELECT 1 FROM jsonb_each(details) AS d
       WHERE d.key NOT IN ('ourAmountMinor', 'theirAmountMinor', 'ourState', 'theirState',
               'currency', 'theirCurrency', 'at', 'count', 'reason')
          OR jsonb_typeof(d.value) NOT IN ('number', 'string', 'null')
          OR (jsonb_typeof(d.value) = 'string' AND char_length(d.value #>> '{}') > 64)) THEN
    PERFORM ledger.fail('reconciliation_findings_details', 'details: allow-listed scalars only',
      'invalid_parameter_value');
  END IF;
  SELECT * INTO acct FROM ledger.payment_accounts AS a WHERE a.id = account;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  INSERT INTO ledger.reconciliation_findings (tenant_id, account_id, kind, payment_id, refund_id,
    provider_ref, business_day, details, dedupe_key)
  VALUES (acct.tenant_id, acct.id, kind, payment, refund, reference, day, details, dedupe)
  ON CONFLICT ON CONSTRAINT reconciliation_findings_dedupe DO NOTHING
  RETURNING id INTO inserted;
  RETURN inserted IS NOT NULL;
END
$$;

-- ---------------------------------------------------------------------------------------------
-- Hooks endpoint (qr_hooks)

-- The provider of an account, active or not (a late notification still counts); NULL for an
-- unknown id (the endpoint answers 404).
CREATE FUNCTION ledger.hook_account(account uuid) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM ledger.session_check('qr_hooks');
  RETURN (SELECT a.provider FROM ledger.payment_accounts AS a WHERE a.id = account);
END
$$;

-- Stores a notification: the SHA-256 of the envelope and the envelope sealed by the endpoint.
-- Returns STORED when new, DUPLICATE for an envelope already stored for the account, FULL when
-- the account already has PAYMENT_LIMITS.receivedEventsPerAccount (1000) notifications waiting
-- (RECEIVED): nothing is stored, a HOOK_BACKLOG finding is written once a day per account, and
-- the endpoint answers 429 so the provider sends again later. NULL for an unknown account.
CREATE FUNCTION ledger.hook_record(account uuid, digest bytea, body bytea,
  body_key_version integer) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  acct ledger.payment_accounts%ROWTYPE;
  inserted uuid;
BEGIN
  PERFORM ledger.session_check('qr_hooks');
  SELECT * INTO acct FROM ledger.payment_accounts AS a WHERE a.id = account;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  IF EXISTS (SELECT 1 FROM ledger.payment_events AS e
             WHERE e.account_id = account AND e.digest = hook_record.digest) THEN
    RETURN 'DUPLICATE';
  END IF;
  IF (SELECT count(*) FROM (SELECT 1 FROM ledger.payment_events AS e
                            WHERE e.account_id = account AND e.state = 'RECEIVED'
                            LIMIT 1000) AS waiting) >= 1000 THEN
    INSERT INTO ledger.reconciliation_findings (tenant_id, account_id, kind, details, dedupe_key)
    VALUES (acct.tenant_id, acct.id, 'HOOK_BACKLOG', jsonb_build_object('count', 1000),
      'HOOK_BACKLOG:' || acct.id || ':' || (now() AT TIME ZONE 'UTC')::date)
    ON CONFLICT ON CONSTRAINT reconciliation_findings_dedupe DO NOTHING;
    RETURN 'FULL';
  END IF;
  INSERT INTO ledger.payment_events (tenant_id, account_id, digest, body_sealed,
    body_key_version)
  VALUES (acct.tenant_id, account, digest, body, body_key_version)
  ON CONFLICT ON CONSTRAINT payment_events_digest DO NOTHING
  RETURNING id INTO inserted;
  RETURN CASE WHEN inserted IS NULL THEN 'DUPLICATE' ELSE 'STORED' END;
END
$$;

-- ---------------------------------------------------------------------------------------------
-- Cleanup job (qr_worker) and platform (qr_platform)

-- Removes, at most `batch` of each per call, the sealed bodies of events older than 30 days and
-- the credentials of accounts disabled more than 400 days ago. Returns how many it removed.
CREATE FUNCTION ledger.purge_payment_data(batch integer) RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  bodies integer;
  credentials integer;
BEGIN
  WITH doomed AS (
    SELECT x.tenant_id, x.id FROM ledger.payment_events AS x
    WHERE x.body_sealed IS NOT NULL AND x.received_at < now() - interval '30 days'
    ORDER BY x.received_at LIMIT batch FOR UPDATE SKIP LOCKED
  )
  UPDATE ledger.payment_events AS e SET body_sealed = NULL, body_purged_at = now()
  FROM doomed AS d WHERE (e.tenant_id, e.id) = (d.tenant_id, d.id);
  GET DIAGNOSTICS bodies = ROW_COUNT;
  WITH doomed AS (
    SELECT x.tenant_id, x.id FROM ledger.payment_accounts AS x
    WHERE x.credential IS NOT NULL AND x.disabled_at < now() - interval '400 days'
    ORDER BY x.disabled_at LIMIT batch FOR UPDATE SKIP LOCKED
  )
  UPDATE ledger.payment_accounts AS a SET credential = NULL, credential_purged_at = now()
  FROM doomed AS d WHERE (a.tenant_id, a.id) = (d.tenant_id, d.id);
  GET DIAGNOSTICS credentials = ROW_COUNT;
  RETURN bodies + credentials;
END
$$;

-- The platform switches (decisions 58, 59): payments.liveEnabled (LIVE accounts; stage I turns it
-- on), payments.simulatorEnabled (the simulator; the lab's sample data, the tests and the demo
-- turn it on), payments.iyzicoEnabled and payments.paytrEnabled (each real provider, G4 with its
-- adapter). Returns the new value.
CREATE FUNCTION ledger.set_platform_switch(setting text, enabled boolean) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF setting IS NULL OR enabled IS NULL
     OR setting NOT IN ('payments.liveEnabled', 'payments.simulatorEnabled',
                        'payments.iyzicoEnabled', 'payments.paytrEnabled') THEN
    PERFORM ledger.fail('payments_platform_switch',
      'payments.liveEnabled, simulatorEnabled, iyzicoEnabled or paytrEnabled, on or off',
      'invalid_parameter_value');
  END IF;
  UPDATE ledger.platform_settings AS s
  SET live_enabled = CASE WHEN setting = 'payments.liveEnabled' THEN enabled
                          ELSE s.live_enabled END,
      simulator_enabled = CASE WHEN setting = 'payments.simulatorEnabled' THEN enabled
                               ELSE s.simulator_enabled END,
      iyzico_enabled = CASE WHEN setting = 'payments.iyzicoEnabled' THEN enabled
                            ELSE s.iyzico_enabled END,
      paytr_enabled = CASE WHEN setting = 'payments.paytrEnabled' THEN enabled
                           ELSE s.paytr_enabled END,
      updated_at = now();
  RETURN enabled;
END
$$;

-- ---------------------------------------------------------------------------------------------
-- Hand-over (as in 0011) and grants. Nothing is executable by PUBLIC; the lists below are the
-- whole story (a schema test enumerates them).

DO $$
DECLARE
  object record;
BEGIN
  FOR object IN
    SELECT p.oid::regprocedure AS name FROM pg_catalog.pg_proc AS p
    WHERE p.pronamespace = 'ledger'::regnamespace AND p.proowner <> 'qr_ledger'::regrole
  LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO qr_ledger', object.name);
  END LOOP;
END
$$;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA ledger FROM PUBLIC;
REVOKE ALL ON ALL TABLES IN SCHEMA ledger FROM PUBLIC;

GRANT USAGE ON SCHEMA ledger TO qr_owner, qr_directory, qr_runtime, qr_staff, qr_payments,
  qr_hooks, qr_worker, qr_platform;
-- What ledger code calls of schema identity: the live staff session and its permissions.
GRANT USAGE ON SCHEMA identity TO qr_ledger;
GRANT EXECUTE ON FUNCTION identity.staff_context(), identity.staff_tenant(),
  identity.permits(text, text) TO qr_ledger;
-- Public code: the debt definitions, the bill, the currency guard and the guest's ETag (qr_owner's
-- definer functions), visit_busy (qr_directory).
GRANT EXECUTE ON FUNCTION ledger.branch_has_unsettled(uuid, uuid),
  ledger.round_refunded(uuid, uuid), ledger.round_held(uuid, uuid),
  ledger.guest_payments_token(uuid, uuid), ledger.visit_paying(uuid, uuid) TO qr_owner;
GRANT EXECUTE ON FUNCTION ledger.visit_paying(uuid, uuid) TO qr_directory;
-- qr_runtime: the guest API.
GRANT EXECUTE ON FUNCTION
  ledger.guest_start_payment(text, uuid, text, uuid, bigint, bytea, integer, boolean),
  ledger.guest_payment(text, uuid), ledger.guest_payment_by_return(text, text),
  ledger.guest_cancel_payment(text, uuid), ledger.guest_check_payment(text, text),
  ledger.guest_bill(text), ledger.payment_by_return(text) TO qr_runtime;
-- qr_staff: the admin API.
GRANT EXECUTE ON FUNCTION
  ledger.list_payments(uuid, date, timestamptz, uuid, integer, text[], uuid),
  ledger.payment_detail(uuid), ledger.refund_detail(uuid),
  ledger.list_refunds(uuid, date, timestamptz, uuid, integer),
  ledger.request_refund(uuid, integer, bigint, text),
  ledger.record_manual_refund(uuid, integer, text, bigint, text, text),
  ledger.resolve_refund(uuid, integer, text, text),
  ledger.day_report(uuid, date), ledger.list_payment_accounts(),
  ledger.set_payment_account(text, text, bytea, integer, text, integer, text[]),
  ledger.disable_payment_account(uuid, integer),
  ledger.list_findings(timestamptz, uuid, integer, uuid, uuid, date, boolean) TO qr_staff;
-- The 05:00 rule itself, so the admin API's branch answers carry the branch's business day now
-- (currentBusinessDay) from the one definition rather than a copy (0009_operations.sql).
GRANT EXECUTE ON FUNCTION public.business_day(timestamptz, text) TO qr_staff;
-- qr_payments: the payments service.
GRANT EXECUTE ON FUNCTION ledger.claim_payments(integer, integer),
  ledger.mark_session_opened(uuid, text, jsonb, uuid),
  ledger.record_outcome(uuid, text, bigint, text, text, timestamptz, uuid, uuid),
  ledger.claim_refunds(integer, integer), ledger.complete_refund(uuid, text, text, uuid),
  ledger.release_refund(uuid, uuid), ledger.defer_claim(text, uuid, uuid),
  ledger.claim_events(integer, integer), ledger.expire_prepaid_rounds(integer),
  ledger.mark_event(uuid, text, text, text, bigint, text, text, timestamptz, uuid),
  ledger.find_payment(uuid, text), ledger.claim_reconciliation(integer, integer),
  ledger.mark_reconciled(uuid, uuid, date),
  ledger.reconcile_window(uuid, timestamptz, timestamptz),
  ledger.record_finding(uuid, text, text, uuid, uuid, text, date, jsonb) TO qr_payments;
-- qr_hooks: the notification endpoint.
GRANT EXECUTE ON FUNCTION ledger.hook_account(uuid), ledger.hook_record(uuid, bytea, bytea, integer)
  TO qr_hooks;
-- qr_worker: the cleanup job.
GRANT EXECUTE ON FUNCTION ledger.purge_payment_data(integer) TO qr_worker;
-- qr_platform (inherited by qr_owner): the platform switches.
GRANT EXECUTE ON FUNCTION ledger.set_platform_switch(text, boolean) TO qr_platform;
