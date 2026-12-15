-- A late re-ask of sessions we cannot close (docs/tahsilat.md "G4a"). Some providers cannot
-- close a hosted payment session (iyzico's Checkout Form): it stays payable for a while after we
-- recorded it FAILED, EXPIRED or CANCELLED. Such a payment, when it has a provider reference and
-- its adapter says how long its sessions outlive their end (sessionOutlivesMs, @qr/payments), gets
-- recheck_at = end + that lifetime; from then on the payments service is handed it once more
-- (claim_payments, action RECHECK) and asks the provider:
--   - CAPTURED: recorded through record_outcome as any late capture (0012);
--   - any other definite answer: recheck_at is cleared, nothing else changes (end_recheck
--     SETTLED);
--   - no definite answer: the usual back-off, recheck_at kept; 24 hours after recheck_at one
--     PROVIDER_RECHECK_UNRESOLVED finding and recheck_at is cleared (end_recheck UNKNOWN).
-- A payment that becomes CAPTURED by any path loses its recheck_at (payments_guard).
--
-- Idempotent like 0013: every object is added if missing or replaced under its own name.

ALTER TABLE ledger.payments ADD COLUMN IF NOT EXISTS recheck_at timestamptz;
ALTER TABLE ledger.payments DROP CONSTRAINT IF EXISTS payments_recheck;
ALTER TABLE ledger.payments ADD CONSTRAINT payments_recheck
  CHECK (recheck_at IS NULL
         OR (state IN ('FAILED', 'EXPIRED', 'CANCELLED') AND provider_ref IS NOT NULL));
-- The service's bookkeeping, like the other lease columns: left out of the audit trail on purpose.
UPDATE identity.audited_tables
SET unaudited = unaudited || '{recheck_at}'::text[]
WHERE table_name = 'ledger.payments' AND NOT ('recheck_at' = ANY (unaudited));
-- The payments service, across tenants: payments to ask once more.
CREATE INDEX IF NOT EXISTS payments_to_recheck ON ledger.payments (recheck_at)
  WHERE recheck_at IS NOT NULL;

-- Mirrors FINDING_KINDS in @qr/domain: PROVIDER_RECHECK_UNRESOLVED added.
ALTER TABLE ledger.reconciliation_findings DROP CONSTRAINT IF EXISTS reconciliation_findings_kind;
ALTER TABLE ledger.reconciliation_findings ADD CONSTRAINT reconciliation_findings_kind
  CHECK (kind IN ('MISSING_PROVIDER', 'MISSING_LOCAL', 'AMOUNT_MISMATCH', 'CURRENCY_MISMATCH',
    'STATE_MISMATCH', 'INVALID_EVENTS', 'REFERENCE_CONFLICT', 'REFUND_STUCK', 'ACCOUNT_UNUSABLE',
    'REFUND_UNRESOLVED', 'HOOK_BACKLOG', 'DUPLICATE_PROVIDER_REF', 'PROVIDER_PENDING_STALE',
    'RECONCILIATION_GAP', 'PROVIDER_DATA_MISSING', 'PROVIDER_RECHECK_UNRESOLVED'));

-- 0011's guard, with recheck_at among the lease columns (the service's bookkeeping, not a change
-- of the payment) and cleared whenever a payment becomes CAPTURED.
CREATE OR REPLACE FUNCTION ledger.payments_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  lease constant text[] := ARRAY['claimed_until', 'claim_token', 'attempts', 'not_before',
    'deferrals', 'check_requested_at', 'recheck_at', 'version'];
  stamps constant text[] := ARRAY['state', 'opened_at', 'ended_at', 'redirect', 'buyer_sealed',
    'buyer_key_version', 'captured_at', 'captured_day', 'late', 'after_close',
    'unallocated_minor', 'captured_minor', 'captured_currency', 'outcome_event_id'];
  free text[] := lease;
BEGIN
  IF NEW.state IS DISTINCT FROM OLD.state THEN
    IF NOT ledger.payment_transition_allowed(OLD.state, NEW.state) THEN
      RAISE EXCEPTION 'a payment cannot go from % to %', OLD.state, NEW.state
        USING ERRCODE = 'check_violation', CONSTRAINT = 'payments_transition';
    END IF;
    free := free || stamps;
  END IF;
  IF NEW.state = 'CAPTURED' THEN
    NEW.recheck_at := NULL;
  END IF;
  IF OLD.provider_ref IS NULL THEN
    free := free || 'provider_ref'::text;
  END IF;
  IF OLD.cancel_requested_at IS NULL THEN
    free := free || 'cancel_requested_at'::text;
  END IF;
  IF NEW.buyer_sealed IS NOT NULL AND NEW.buyer_sealed IS DISTINCT FROM OLD.buyer_sealed THEN
    RAISE EXCEPTION 'buyer data are only ever removed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'payments_immutable';
  END IF;
  IF to_jsonb(NEW) - free IS DISTINCT FROM to_jsonb(OLD) - free THEN
    RAISE EXCEPTION 'a payment changes only by its transitions'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'payments_immutable';
  END IF;
  NEW.version := OLD.version
    + CASE WHEN to_jsonb(NEW) - lease IS DISTINCT FROM to_jsonb(OLD) - lease THEN 1 ELSE 0 END;
  RETURN NEW;
END
$$;

-- record_outcome (0012) for an adapter whose sessions outlive their end: `recheck_ms`, its
-- sessionOutlivesMs (NULL: never asked again). When this call ended the payment unpaid (FAILED,
-- EXPIRED, CANCELLED) and the payment has a provider reference, recheck_at = now + recheck_ms.
-- Anything else is exactly record_outcome, in the same transaction.
CREATE OR REPLACE FUNCTION ledger.record_outcome(payment uuid, outcome text, amount bigint,
  currency text, reference text, occurred_at timestamptz, event uuid, claim uuid,
  recheck_ms integer)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  answer jsonb;
BEGIN
  PERFORM ledger.session_check('qr_payments');
  IF recheck_ms IS NOT NULL AND recheck_ms NOT BETWEEN 1 AND 86400000 THEN
    PERFORM ledger.fail('payments_outcome', 'a session outlives its end by at most a day',
      'invalid_parameter_value');
  END IF;
  answer := ledger.record_outcome(payment, outcome, amount, currency, reference, occurred_at,
    event, claim);
  IF recheck_ms IS NOT NULL AND answer->>'result' IN ('FAILED', 'EXPIRED', 'CANCELLED') THEN
    UPDATE ledger.payments AS p
    SET recheck_at = now() + make_interval(secs => recheck_ms / 1000.0)
    WHERE p.id = payment AND p.provider_ref IS NOT NULL
      AND p.state IN ('FAILED', 'EXPIRED', 'CANCELLED');
  END IF;
  RETURN answer;
END
$$;

-- What the service learned when it asked about a payment handed out for RECHECK. `answer`:
-- SETTLED (a definite answer other than a capture: recheck_at is cleared, nothing else changes)
-- or UNKNOWN (no definite answer: the payment waits its back-off, recheck_at kept; once
-- recheck_at is 24 hours past, one PROVIDER_RECHECK_UNRESOLVED finding and recheck_at cleared).
-- Only the holder of the claim. CLEARED, DEFERRED, UNRESOLVED, UNCHANGED (nothing to ask any
-- more), STALE, NULL (no such payment).
CREATE OR REPLACE FUNCTION ledger.end_recheck(payment uuid, answer text, claim uuid)
RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  pay ledger.payments%ROWTYPE;
BEGIN
  PERFORM ledger.session_check('qr_payments');
  PERFORM ledger.write_check();
  IF answer IS NULL OR answer NOT IN ('SETTLED', 'UNKNOWN') THEN
    PERFORM ledger.fail('payments_claim', 'an answer is SETTLED or UNKNOWN',
      'invalid_parameter_value');
  END IF;
  SELECT * INTO pay FROM ledger.payments AS p WHERE p.id = payment FOR UPDATE;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  IF claim IS NULL OR pay.claim_token IS DISTINCT FROM claim THEN
    RETURN 'STALE';
  END IF;
  PERFORM ledger.enter_tenant(pay.tenant_id);
  IF pay.recheck_at IS NULL THEN
    UPDATE ledger.payments AS p SET claimed_until = NULL, claim_token = NULL
    WHERE (p.tenant_id, p.id) = (pay.tenant_id, pay.id);
    RETURN 'UNCHANGED';
  END IF;
  IF answer = 'SETTLED' THEN
    UPDATE ledger.payments AS p
    SET recheck_at = NULL, claimed_until = NULL, claim_token = NULL, not_before = NULL
    WHERE (p.tenant_id, p.id) = (pay.tenant_id, pay.id);
    RETURN 'CLEARED';
  END IF;
  IF pay.recheck_at <= now() - interval '24 hours' THEN
    PERFORM ledger.add_finding(pay, 'PROVIDER_RECHECK_UNRESOLVED',
      'PROVIDER_RECHECK_UNRESOLVED:' || pay.id, NULL,
      jsonb_build_object('ourState', pay.state));
    UPDATE ledger.payments AS p
    SET recheck_at = NULL, claimed_until = NULL, claim_token = NULL, not_before = NULL
    WHERE (p.tenant_id, p.id) = (pay.tenant_id, pay.id);
    RETURN 'UNRESOLVED';
  END IF;
  UPDATE ledger.payments AS p
  SET claimed_until = NULL, claim_token = NULL,
      not_before = now() + ledger.backoff(p.deferrals), deferrals = p.deferrals + 1
  WHERE (p.tenant_id, p.id) = (pay.tenant_id, pay.id);
  RETURN 'DEFERRED';
END
$$;

-- claim_payments (0012) with a fourth kind of work: RECHECK, an unpaid payment whose recheck_at
-- has passed (lowest priority, fair across accounts as the others). A switched-off account's
-- rechecks wait and are reported (BLOCKED) like its other work.
CREATE OR REPLACE FUNCTION ledger.claim_payments(batch integer, lease_seconds integer DEFAULT 60)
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
            UNION ALL
            SELECT x.tenant_id, x.id, x.account_id, 3, x.recheck_at
            FROM ledger.payments AS x
            JOIN ledger.payment_accounts AS a ON (a.tenant_id, a.id) = (x.tenant_id, x.account_id)
            WHERE x.recheck_at <= now() AND ledger.mode_enabled(a.provider, a.mode)
              AND (x.claimed_until IS NULL OR x.claimed_until < now())
              AND (x.not_before IS NULL OR x.not_before <= now())
          ) AS q
        ) AS c
        ORDER BY c.rank, c.prio, c.at, c.id LIMIT batch)
      AND (p.state IN ('CREATED', 'PENDING') OR p.recheck_at <= now())
      AND (p.claimed_until IS NULL OR p.claimed_until < now())
      AND (p.not_before IS NULL OR p.not_before <= now())
    FOR UPDATE OF p SKIP LOCKED);
  FOREACH pay IN ARRAY claimed
  LOOP
    todo := CASE
      WHEN pay.state NOT IN ('CREATED', 'PENDING') THEN 'RECHECK'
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
  FOR acct IN
    SELECT a.* FROM ledger.payment_accounts AS a
    WHERE NOT ledger.mode_enabled(a.provider, a.mode) ORDER BY a.created_at, a.id
  LOOP
    CONTINUE WHEN NOT EXISTS (SELECT 1 FROM ledger.payments AS p
                              WHERE p.account_id = acct.id AND p.state IN ('CREATED', 'PENDING'))
              AND NOT EXISTS (SELECT 1 FROM ledger.payments AS p
                              WHERE p.account_id = acct.id AND p.recheck_at IS NOT NULL);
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

-- Hand-over and grants as in 0012: every ledger function is qr_ledger's, none is PUBLIC's.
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
GRANT EXECUTE ON FUNCTION
  ledger.record_outcome(uuid, text, bigint, text, text, timestamptz, uuid, uuid, integer),
  ledger.end_recheck(uuid, text, uuid) TO qr_payments;
