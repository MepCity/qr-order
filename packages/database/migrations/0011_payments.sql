-- Payments (stage G, docs/tahsilat.md, contract in its "G1 sözleşmesi" section): payment
-- accounts, payments and what they hold, refunds, provider events and reconciliation findings,
-- the rules every writer is bound by, the debt definitions and the bridges to the order tables.
-- The functions guests, staff and the payment processes call are in 0012_payments_api.sql.
--
-- Ownership (as schema identity, 0006_identity.sql): everything here lives in schema `ledger`
-- and belongs to qr_ledger (NOLOGIN): tables, functions, trigger functions and private copies of
-- the helpers they call. qr_owner creates it inside the migration window and loses every right
-- on it when the window closes (provisioning, closeMigrationWindow). Every function pins
-- search_path to pg_catalog, pg_temp and names objects with their schema.
--
-- Ledger code reads and writes no table of schema public itself and runs no code qr_owner could
-- replace under its own name: what it needs of rounds, visits, settings, outbox and the manual
-- collections goes through the `ledger_*` bridge functions of schema public below (owned by
-- qr_owner, SECURITY DEFINER, executable by qr_ledger only), which run with qr_owner's rights
-- under qr_owner's row policies. The links the other way are definer functions of ledger that
-- public code calls (round_refunded, round_held, visit_paying, guest_payments_token). Residual
-- trust: qr_owner owns the bridges and could redefine them; the provider credentials and buyer
-- data are sealed with a key the database never holds (docs/tahsilat.md "Mühürleme"), so neither
-- qr_owner nor a copy of these tables can use them.
--
-- Who may do what (grants at the end of 0012_payments_api.sql):
--   - qr_runtime (guest API): start, read and give up its visit's payments, read its bill;
--   - qr_staff (admin API): read payments and the day-end report, request and record refunds,
--     set the payment account (permissions payments.read, payments.refund, payments.configure);
--   - qr_hooks (provider notifications): learn whether an account exists and its provider, store
--     a raw event; nothing else;
--   - qr_payments (payments service): everything that verifies or advances a payment or refund,
--     writes provider shares (round_settlements source PROVIDER), reads sealed credentials and
--     buyer data, processes events and writes reconciliation findings, in every tenant;
--   - qr_worker (cleanup job): visit_busy, and the purge of raw event bodies and old credentials;
--   - qr_platform: the platform switches for LIVE accounts and for the simulator (decision 58).
-- No login role has a right on any ledger table; everything goes through the functions.
--
-- Tenant context of ledger code (ledger.current_tenant, the row policies): the staff session's
-- pinned tenant for qr_staff, qr.tenant for the guest API and owner tooling. The payments
-- service works across tenants: its functions find a row by id, then enter that row's tenant
-- (ledger.enter_tenant sets qr.tenant transaction-locally; the next function that enters
-- another row's tenant replaces it) before calling a bridge, so qr_owner's policies on the order
-- tables see exactly that tenant. Deferred work at commit (feed numbering) is qr_directory's and
-- needs no tenant. qr_payments, and for their few rows qr_hooks and qr_worker, are
-- admitted to every tenant's rows of the tables they need by the row policies; they can reach
-- those rows only through the functions granted to them.
--
-- Lock order, extending 0009_operations.sql: visit, then the hierarchy, then the payment (several
-- by id), then the rounds (by id), then tickets and items; holds, settlements, refunds and their
-- allocations are written under the visit and payment locks. Every change of holds happens under
-- the visit lock, so a writer holding the visit (manual collection, withdrawal) sees a stable
-- set of holds. The service's claims lock payments, refunds or events alone (SKIP LOCKED) and
-- commit before anything else.

CREATE SCHEMA ledger AUTHORIZATION qr_ledger;

-- ---------------------------------------------------------------------------------------------
-- Private helpers

-- The tenant ledger code works in (see the header). NULL for the hooks, the cleanup job and the
-- mailer: they never select a tenant by a setting.
CREATE FUNCTION ledger.current_tenant() RETURNS uuid
LANGUAGE plpgsql STABLE PARALLEL RESTRICTED SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF session_user = 'qr_staff' THEN
    RETURN identity.staff_tenant();
  END IF;
  IF session_user IN ('qr_hooks', 'qr_worker', 'qr_mailer') THEN
    RETURN NULL;
  END IF;
  RETURN NULLIF(current_setting('qr.tenant', true), '')::uuid;
END
$$;

-- The payments service enters the tenant of the row it works on, transaction-locally. Anyone
-- else must already be in that tenant.
CREATE FUNCTION ledger.enter_tenant(tenant uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF session_user = 'qr_payments' THEN
    PERFORM set_config('qr.tenant', tenant::text, true);
  ELSIF tenant IS DISTINCT FROM ledger.current_tenant() THEN
    RAISE EXCEPTION 'not in the tenant of this payment' USING ERRCODE = 'insufficient_privilege';
  END IF;
END
$$;

CREATE FUNCTION ledger.reject_change() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION '% rows are never changed or deleted', TG_TABLE_NAME
    USING ERRCODE = 'insufficient_privilege';
END
$$;

-- A private copy of public.business_day (05:00 rule).
CREATE FUNCTION ledger.business_day(at timestamptz, time_zone text) RETURNS date
LANGUAGE sql STABLE PARALLEL SAFE SET search_path = pg_catalog, pg_temp
AS $$ SELECT ((at AT TIME ZONE time_zone) - interval '5 hours')::date $$;

-- An unguessable URL-safe token: 256 bits from two version-4 UUIDs (244 random bits, the
-- strong random source), hashed, base64url without padding (43 characters).
CREATE FUNCTION ledger.random_token() RETURNS text
LANGUAGE sql VOLATILE SET search_path = pg_catalog, pg_temp
AS $$
  SELECT rtrim(translate(encode(sha256(uuid_send(gen_random_uuid())
    || uuid_send(gen_random_uuid())), 'base64'), '+/', '-_'), '=')
$$;

-- The order number sent to the provider: 20 letters and digits, never a UUID (providers limit
-- the format), 80 random bits; unique per account.
CREATE FUNCTION ledger.random_order_code() RETURNS text
LANGUAGE sql VOLATILE SET search_path = pg_catalog, pg_temp
AS $$ SELECT upper(left(replace(gen_random_uuid()::text, '-', ''), 20)) $$;

-- Mirrors PAYMENT_TRANSITIONS in @qr/domain (a schema test compares every pair). From CREATED the
-- service may also record a definite outcome before the session opened (the provider refused to
-- open it, or answered a status query); a late capture turns a payment that ended unpaid into a
-- captured one.
CREATE FUNCTION ledger.payment_transition_allowed(from_state text, to_state text) RETURNS boolean
LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path = pg_catalog, pg_temp
AS $$
  SELECT coalesce(CASE from_state
    WHEN 'CREATED' THEN to_state IN ('PENDING', 'CAPTURED', 'FAILED', 'EXPIRED', 'CANCELLED')
    WHEN 'PENDING' THEN to_state IN ('CAPTURED', 'FAILED', 'EXPIRED', 'CANCELLED')
    WHEN 'FAILED' THEN to_state = 'CAPTURED'
    WHEN 'EXPIRED' THEN to_state = 'CAPTURED'
    WHEN 'CANCELLED' THEN to_state = 'CAPTURED'
  END, false)
$$;

-- Mirrors REFUND_TRANSITIONS in @qr/domain. REQUESTED → FAILED: never sent (the account is gone).
-- SENDING → REQUESTED: the service knows the send never left its process (ledger.release_refund,
-- 0012). UNKNOWN is asked about, never sent again.
CREATE FUNCTION ledger.refund_transition_allowed(from_state text, to_state text) RETURNS boolean
LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path = pg_catalog, pg_temp
AS $$
  SELECT coalesce(CASE from_state
    WHEN 'REQUESTED' THEN to_state IN ('SENDING', 'FAILED')
    WHEN 'SENDING' THEN to_state IN ('REQUESTED', 'SUCCEEDED', 'FAILED', 'UNKNOWN')
    WHEN 'UNKNOWN' THEN to_state IN ('SUCCEEDED', 'FAILED')
  END, false)
$$;

-- ---------------------------------------------------------------------------------------------
-- Platform switches (decisions 58, 59)

-- One row, every switch off by default; only qr_platform changes them
-- (ledger.set_platform_switch, 0012): payments.liveEnabled (LIVE accounts; stage I turns it on),
-- payments.simulatorEnabled (the simulator; the lab, the tests and the demo turn it on), and one
-- per real provider, payments.iyzicoEnabled and payments.paytrEnabled (decision 59: a provider
-- without an adapter does not exist for the system; G4 turns each on with its adapter). A
-- provider and mode that is not enabled cannot be written as an active account, cannot be paid
-- with, and its work is skipped by the payments service's claims (ledger.mode_enabled).
CREATE TABLE ledger.platform_settings (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  live_enabled boolean NOT NULL DEFAULT false,
  simulator_enabled boolean NOT NULL DEFAULT false,
  iyzico_enabled boolean NOT NULL DEFAULT false,
  paytr_enabled boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO ledger.platform_settings DEFAULT VALUES;

-- Whether accounts of this provider and mode may be used now: the simulator by its switch, a real
-- provider by its own switch, and a LIVE account also by the live switch.
CREATE FUNCTION ledger.mode_enabled(provider text, account_mode text) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE provider WHEN 'SIMULATOR' THEN s.simulator_enabled
                       WHEN 'IYZICO' THEN s.iyzico_enabled
                       WHEN 'PAYTR' THEN s.paytr_enabled
                       ELSE false END
         AND (account_mode <> 'LIVE' OR s.live_enabled)
  FROM ledger.platform_settings AS s
$$;

-- ---------------------------------------------------------------------------------------------
-- Payment accounts

-- A tenant's account at a provider. The credential is sealed by the admin API with the payments
-- service's public key (docs/tahsilat.md "Mühürleme": X25519, HKDF-SHA-256, AES-256-GCM, the
-- tenant, provider, mode and credential_version as additional data); only the payments service
-- can open it, and no function returns it to anyone else. credential_version rises with every
-- credential written for the tenant, provider and mode (ledger.set_payment_account), so an old
-- sealed credential cannot be written back: sealed under its own version, it does not open under a
-- newer one. buyer_fields: what the provider requires of the buyer with this credential (the admin
-- API derives it from the credential; guests see it in guest_bill). The fingerprint and the
-- creation time are what the panel shows. One active account per tenant; a disabled one is kept,
-- credential included, for the refund period (400 days, then ledger.purge_payment_data drops the
-- credential).
CREATE TABLE ledger.payment_accounts (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  -- Mirrors PAYMENT_PROVIDERS in @qr/domain.
  provider text NOT NULL CONSTRAINT payment_accounts_provider
    CHECK (provider IN ('SIMULATOR', 'IYZICO', 'PAYTR')),
  mode text NOT NULL CONSTRAINT payment_accounts_mode CHECK (mode IN ('TEST', 'LIVE')),
  credential bytea CONSTRAINT payment_accounts_credential
    CHECK (octet_length(credential) BETWEEN 1 AND 8192),
  key_version integer NOT NULL CONSTRAINT payment_accounts_key_version CHECK (key_version > 0),
  credential_version integer NOT NULL CONSTRAINT payment_accounts_credential_version
    CHECK (credential_version > 0),
  -- Mirrors BuyerField in @qr/payments.
  buyer_fields text[] NOT NULL DEFAULT '{}' CONSTRAINT payment_accounts_buyer_fields
    CHECK (buyer_fields <@ ARRAY['name', 'surname', 'email', 'phone', 'identityNumber',
      'address'] AND cardinality(buyer_fields) <= 6 AND array_position(buyer_fields, NULL) IS NULL),
  fingerprint text NOT NULL CONSTRAINT payment_accounts_fingerprint
    CHECK (fingerprint ~ '^[A-Za-z0-9_-]{8,64}$'),
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  disabled_at timestamptz,
  credential_purged_at timestamptz,
  PRIMARY KEY (tenant_id, id),
  -- The notification address carries the account id alone.
  CONSTRAINT payment_accounts_id UNIQUE (id),
  -- The simulator is never a live account.
  CONSTRAINT payment_accounts_simulator_test CHECK (provider <> 'SIMULATOR' OR mode = 'TEST'),
  CONSTRAINT payment_accounts_purge CHECK (
    (credential IS NULL) = (credential_purged_at IS NOT NULL)
    AND (credential_purged_at IS NULL OR disabled_at IS NOT NULL))
);
CREATE UNIQUE INDEX payment_accounts_one_active ON ledger.payment_accounts (tenant_id)
  WHERE disabled_at IS NULL;
-- The purge of credentials of accounts disabled long ago.
CREATE INDEX payment_accounts_disabled ON ledger.payment_accounts (disabled_at)
  WHERE credential IS NOT NULL AND disabled_at IS NOT NULL;

-- Provider and mode never change (a new account is a new row); a credential is replaced while the
-- account is active (rotation), always with a higher credential_version, and removed only by the
-- purge; an account is disabled once and for good. An active account needs its provider and mode
-- enabled on the platform, now (payment_accounts_provider_disabled, payment_accounts_live_disabled,
-- payment_accounts_simulator_disabled).
CREATE FUNCTION ledger.payment_accounts_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF (NEW.tenant_id, NEW.id, NEW.provider, NEW.mode, NEW.created_at)
       IS DISTINCT FROM (OLD.tenant_id, OLD.id, OLD.provider, OLD.mode, OLD.created_at)
       OR (OLD.disabled_at IS NOT NULL AND NEW.disabled_at IS DISTINCT FROM OLD.disabled_at)
       OR (OLD.credential_purged_at IS NOT NULL
           AND NEW.credential_purged_at IS DISTINCT FROM OLD.credential_purged_at)
       OR (NEW.credential IS DISTINCT FROM OLD.credential AND NEW.credential IS NOT NULL
           AND OLD.disabled_at IS NOT NULL)
       OR (NEW.credential IS NULL AND NEW.credential_version <> OLD.credential_version)
       OR (NEW.credential IS NULL AND NEW.buyer_fields IS DISTINCT FROM OLD.buyer_fields) THEN
      RAISE EXCEPTION 'a payment account changes only its credential, once its state'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'payment_accounts_immutable';
    END IF;
    IF NEW.credential IS NOT NULL AND NEW.credential IS DISTINCT FROM OLD.credential
       AND NEW.credential_version <= OLD.credential_version THEN
      RAISE EXCEPTION 'a new credential has a higher credential version'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'payment_accounts_credential_version';
    END IF;
    NEW.version := OLD.version + 1;
    NEW.updated_at := now();
  END IF;
  -- An unknown provider or mode is left to the table's checks (payment_accounts_provider).
  IF NEW.disabled_at IS NULL AND NEW.provider IN ('SIMULATOR', 'IYZICO', 'PAYTR')
     AND NOT ledger.mode_enabled(NEW.provider, NEW.mode) THEN
    IF NEW.provider = 'SIMULATOR' THEN
      RAISE EXCEPTION 'the payment simulator is not enabled on this platform'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'payment_accounts_simulator_disabled';
    END IF;
    IF NOT ledger.mode_enabled(NEW.provider, 'TEST') THEN
      RAISE EXCEPTION 'this payment provider is not enabled on this platform'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'payment_accounts_provider_disabled';
    END IF;
    RAISE EXCEPTION 'live payment accounts are not enabled on this platform'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'payment_accounts_live_disabled';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER guard BEFORE INSERT OR UPDATE ON ledger.payment_accounts
  FOR EACH ROW EXECUTE FUNCTION ledger.payment_accounts_guard();
CREATE TRIGGER no_delete BEFORE DELETE ON ledger.payment_accounts
  FOR EACH ROW EXECUTE FUNCTION ledger.reject_change();

-- ---------------------------------------------------------------------------------------------
-- Payments

-- One attempt to collect money for a visit online (docs/tahsilat.md "Kavramlar"). The amount is
-- the server's (0012: what the scope may still be paid, or the part the guest chose within it);
-- the currency is the branch's. scope: OWN (the session's rounds), TABLE (the visit's) or ROUND
-- (one round, the way a round waiting for payment is paid: prepaid, always in full). The holds
-- (payment_holds) say which rounds and how much, in the order the money is distributed.
--
-- order_code goes to the provider; return_code is the guest's return address (/odeme/{code}),
-- unguessable and good for nothing but reading this payment's state within the guest's own
-- session. Buyer data (sealed like credentials) exist only while CREATED: the service sends them
-- to the provider and they are gone when the session opens (payments_buyer). redirect: what the
-- payments service got from the provider (address or form) for the guest page.
--
-- expires_at: created_at plus payment.timeoutMinutes. The provider session ends two minutes
-- earlier (the service asks for that). Past expires_at the service asks the provider; only a
-- definite "not paid" makes it EXPIRED (docs/tahsilat.md "Durum makineleri"). Its bound is
-- expires_at plus five minutes (decision 56): from then on, even while it is still PENDING at
-- the provider, its holds count for nothing (ledger.round_held), it keeps no visit busy
-- (ledger.visit_paying) and no prepaid round waits for it (ledger.expire_prepaid_rounds, 0012).
--
-- amount_minor is what was requested; captured_minor and captured_currency what the provider
-- verifiably captured (decision 55): that is what the payment collected, whatever was asked.
-- What the distribution could not put on a round is unallocated_minor, in the captured
-- currency: captured = provider shares + unallocated. cancel_requested_at: the guest gave up
-- while the guest was at the provider (decision 57); the service asks the provider and records
-- CANCELLED or the capture. outcome_event_id: the stored notification the outcome was recorded
-- from, when it came from one.
CREATE TABLE ledger.payments (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  branch_id uuid NOT NULL,
  visit_id uuid NOT NULL,
  -- The guest session that started it. No foreign key: the cleanup job deletes expired sessions.
  guest_id uuid,
  account_id uuid NOT NULL,
  -- Mirrors PAYMENT_SCOPES in @qr/domain.
  scope text NOT NULL CONSTRAINT payments_scope CHECK (scope IN ('OWN', 'TABLE', 'ROUND')),
  scope_round_id uuid,
  -- For a round waiting for payment (its prepayment).
  prepaid boolean NOT NULL DEFAULT false,
  amount_minor bigint NOT NULL CHECK (amount_minor > 0),
  currency text NOT NULL CHECK (currency IN ('TRY', 'EUR', 'USD', 'GBP')),
  -- Mirrors PAYMENT_STATES in @qr/domain.
  state text NOT NULL DEFAULT 'CREATED' CONSTRAINT payments_state
    CHECK (state IN ('CREATED', 'PENDING', 'CAPTURED', 'FAILED', 'EXPIRED', 'CANCELLED')),
  request_key uuid NOT NULL,
  -- md5 of what the request asked for: the same key with another request is refused.
  fingerprint text NOT NULL CHECK (fingerprint ~ '^[a-f0-9]{32}$'),
  order_code text NOT NULL CHECK (order_code ~ '^[A-Za-z0-9]{20}$'),
  return_code text NOT NULL CHECK (return_code ~ '^[A-Za-z0-9_-]{43}$'),
  -- The provider's reference, printable ASCII; known once the session opened or an event named
  -- it, then never changed.
  provider_ref text CONSTRAINT payments_provider_ref_text
    CHECK (provider_ref ~ '^[\x21-\x7e]{1,128}$'),
  redirect jsonb CHECK (jsonb_typeof(redirect) = 'object' AND octet_length(redirect::text) <= 16384),
  buyer_sealed bytea CHECK (octet_length(buyer_sealed) BETWEEN 1 AND 4096),
  buyer_key_version integer CHECK (buyer_key_version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  -- The business day the payment started on (branch time, 05:00 rule).
  business_day date NOT NULL,
  expires_at timestamptz NOT NULL,
  opened_at timestamptz,
  ended_at timestamptz,
  -- When the provider captured it (its own time, never later than when we learned it nor
  -- earlier than the payment) and that instant's business day: the day-end report counts it
  -- there.
  captured_at timestamptz,
  captured_day date,
  captured_minor bigint CHECK (captured_minor > 0),
  captured_currency text CHECK (captured_currency ~ '^[A-Z]{3}$'),
  cancel_requested_at timestamptz,
  outcome_event_id uuid,
  -- Captured after it had ended unpaid (EXPIRED, FAILED, CANCELLED).
  late boolean NOT NULL DEFAULT false,
  -- Captured after its visit closed.
  after_close boolean NOT NULL DEFAULT false,
  -- What the distribution could not put on a round (docs/tahsilat.md "Dağıtım", 3); refunded.
  unallocated_minor bigint NOT NULL DEFAULT 0
    CHECK (unallocated_minor >= 0 AND unallocated_minor <= coalesce(captured_minor, 0)),
  version integer NOT NULL DEFAULT 1,
  -- The payments service's lease on the row (claims, 0012) and the token of its holder: a write
  -- naming another token is refused (STALE). Not a change of the payment.
  claimed_until timestamptz,
  claim_token uuid,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  -- Back-off: an item the service could not finish waits until not_before (ledger.defer_claim);
  -- deferrals counts the waits.
  not_before timestamptz,
  deferrals integer NOT NULL DEFAULT 0 CHECK (deferrals >= 0),
  -- The guest's return page asked the service to ask the provider now (guest_check_payment).
  check_requested_at timestamptz,
  PRIMARY KEY (tenant_id, id),
  CONSTRAINT payments_request_key UNIQUE (tenant_id, visit_id, request_key),
  CONSTRAINT payments_order_code UNIQUE (account_id, order_code),
  CONSTRAINT payments_return_code UNIQUE (return_code),
  CONSTRAINT payments_provider_ref UNIQUE (account_id, provider_ref),
  -- The target of the foreign keys that keep holds, refunds and provider shares in this visit.
  CONSTRAINT payments_in_visit UNIQUE (tenant_id, visit_id, id),
  CONSTRAINT payments_scope_round CHECK ((scope = 'ROUND') = (scope_round_id IS NOT NULL)
    AND (NOT prepaid OR scope = 'ROUND')),
  CONSTRAINT payments_buyer CHECK ((buyer_sealed IS NULL) = (buyer_key_version IS NULL)
    AND (state = 'CREATED' OR buyer_sealed IS NULL)),
  CONSTRAINT payments_expiry CHECK (expires_at > created_at),
  CONSTRAINT payments_stamps CHECK (
    (captured_at IS NOT NULL) = (state = 'CAPTURED')
    AND (captured_day IS NOT NULL) = (state = 'CAPTURED')
    AND (captured_minor IS NOT NULL) = (state = 'CAPTURED')
    AND (captured_currency IS NOT NULL) = (state = 'CAPTURED')
    AND (cancel_requested_at IS NULL OR opened_at IS NOT NULL)
    AND (ended_at IS NOT NULL) = (state IN ('CAPTURED', 'FAILED', 'EXPIRED', 'CANCELLED'))
    AND (state <> 'PENDING' OR (opened_at IS NOT NULL AND redirect IS NOT NULL))
    AND (redirect IS NULL OR opened_at IS NOT NULL)
    AND (unallocated_minor = 0 OR state = 'CAPTURED')
    AND (NOT late OR state = 'CAPTURED')
    AND (NOT after_close OR state = 'CAPTURED')),
  FOREIGN KEY (tenant_id, visit_id) REFERENCES public.visits (tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES public.branches (tenant_id, id),
  FOREIGN KEY (tenant_id, scope_round_id) REFERENCES public.rounds (tenant_id, id),
  FOREIGN KEY (tenant_id, account_id) REFERENCES ledger.payment_accounts (tenant_id, id)
);
-- A visit's payments under way (visit_paying, limits) and all of them (limits, guest token).
CREATE INDEX payments_visit_open ON ledger.payments (tenant_id, visit_id)
  WHERE state IN ('CREATED', 'PENDING');
CREATE INDEX payments_visit ON ledger.payments (tenant_id, visit_id, created_at);
-- Staff lists, newest first, and the day-end report.
CREATE INDEX payments_branch ON ledger.payments (tenant_id, branch_id, created_at, id);
-- Staff lists filtered by state (ledger.list_payments, `states`), newest first.
CREATE INDEX payments_branch_state
  ON ledger.payments (tenant_id, branch_id, state, created_at DESC, id DESC);
CREATE INDEX payments_captured_day ON ledger.payments (tenant_id, branch_id, captured_day)
  WHERE captured_day IS NOT NULL;
CREATE INDEX payments_business_day ON ledger.payments (tenant_id, branch_id, business_day);
-- The payments service, across tenants: sessions to open, payments past their expiry.
CREATE INDEX payments_to_open ON ledger.payments (created_at) WHERE state = 'CREATED';
CREATE INDEX payments_to_ask ON ledger.payments (expires_at) WHERE state = 'PENDING';
CREATE INDEX payments_to_cancel ON ledger.payments (cancel_requested_at)
  WHERE state = 'PENDING' AND cancel_requested_at IS NOT NULL;
-- The claims' report of accounts whose provider or mode is switched off and that have work.
CREATE INDEX payments_account_open ON ledger.payments (account_id)
  WHERE state IN ('CREATED', 'PENDING');
CREATE INDEX payments_round ON ledger.payments (tenant_id, scope_round_id)
  WHERE scope_round_id IS NOT NULL;
-- Reconciliation: an account's payments created or captured in a window.
CREATE INDEX payments_account_created ON ledger.payments (account_id, created_at);
CREATE INDEX payments_account_captured ON ledger.payments (account_id, captured_at)
  WHERE captured_at IS NOT NULL;

-- A payment changes only by its transitions (ledger.payment_transition_allowed): the state and
-- what that transition stamps. Outside a transition only the provider reference and the guest's
-- cancel request may be filled in once and the service's lease (claim, token, back-off, the
-- guest's check request) may move. Buyer data are only ever removed. The version rises with every
-- change but the lease.
CREATE FUNCTION ledger.payments_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  lease constant text[] := ARRAY['claimed_until', 'claim_token', 'attempts', 'not_before',
    'deferrals', 'check_requested_at', 'version'];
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
CREATE TRIGGER guard BEFORE UPDATE ON ledger.payments
  FOR EACH ROW EXECUTE FUNCTION ledger.payments_guard();
CREATE TRIGGER no_delete BEFORE DELETE ON ledger.payments
  FOR EACH ROW EXECUTE FUNCTION ledger.reject_change();

-- A payment that ended (any state but CREATED and PENDING) holds nothing any more.
CREATE FUNCTION ledger.payments_release_holds() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  UPDATE ledger.payment_holds AS h SET released_at = now()
  WHERE (h.tenant_id, h.payment_id) = (NEW.tenant_id, NEW.id) AND h.released_at IS NULL;
  RETURN NULL;
END
$$;

-- The payments service listens on qr_payments: PAYMENT (a session to open), REFUND (a refund to
-- send), EVENT (a notification to verify). Delivered at commit; one per kind and transaction.
CREATE FUNCTION ledger.notify_service() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM pg_notify('qr_payments', TG_ARGV[0]);
  RETURN NULL;
END
$$;
CREATE TRIGGER notify AFTER INSERT ON ledger.payments
  FOR EACH ROW EXECUTE FUNCTION ledger.notify_service('PAYMENT');

-- ---------------------------------------------------------------------------------------------
-- Holds

-- What a payment under way holds of each round, written with the payment (0012) in the order the
-- money is distributed (position: oldest round first). A hold is active until its payment ends
-- (released_at, payments_release_holds); the released rows stay as the payment's original scope,
-- which a late capture may still pay (docs/tahsilat.md "Dağıtım", 2). Active holds of a round
-- never exceed what it may be paid when they were written (0012, under the visit lock).
CREATE TABLE ledger.payment_holds (
  tenant_id uuid NOT NULL,
  payment_id uuid NOT NULL,
  -- The payment's visit: the round held is one of it (the foreign keys below).
  visit_id uuid NOT NULL,
  round_id uuid NOT NULL,
  position smallint NOT NULL CHECK (position >= 0),
  amount_minor bigint NOT NULL CHECK (amount_minor > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  released_at timestamptz,
  PRIMARY KEY (tenant_id, payment_id, round_id),
  CONSTRAINT payment_holds_position UNIQUE (tenant_id, payment_id, position),
  CONSTRAINT payment_holds_payment_visit FOREIGN KEY (tenant_id, visit_id, payment_id)
    REFERENCES ledger.payments (tenant_id, visit_id, id),
  CONSTRAINT payment_holds_round_visit FOREIGN KEY (tenant_id, visit_id, round_id)
    REFERENCES public.rounds (tenant_id, visit_id, id)
);
CREATE INDEX payment_holds_active ON ledger.payment_holds (tenant_id, round_id)
  WHERE released_at IS NULL;
CREATE INDEX payment_holds_round ON ledger.payment_holds (tenant_id, round_id);

-- A hold is written for a payment that has not ended (CREATED, the only state a payment is born
-- in) and afterwards only released, once.
CREATE FUNCTION ledger.payment_holds_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NOT EXISTS (SELECT 1 FROM ledger.payments AS p
                   WHERE (p.tenant_id, p.id) = (NEW.tenant_id, NEW.payment_id)
                     AND p.state = 'CREATED') THEN
      RAISE EXCEPTION 'only a payment that has not ended holds money'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'payment_holds_open_payment';
    END IF;
    NEW.released_at := NULL;
    RETURN NEW;
  END IF;
  IF OLD.released_at IS NOT NULL OR NEW.released_at IS NULL
     OR (to_jsonb(NEW) - 'released_at') IS DISTINCT FROM (to_jsonb(OLD) - 'released_at') THEN
    RAISE EXCEPTION 'a hold is only released, once'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'payment_holds_immutable';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER guard BEFORE INSERT OR UPDATE ON ledger.payment_holds
  FOR EACH ROW EXECUTE FUNCTION ledger.payment_holds_guard();
CREATE TRIGGER no_delete BEFORE DELETE ON ledger.payment_holds
  FOR EACH ROW EXECUTE FUNCTION ledger.reject_change();
CREATE TRIGGER release_holds AFTER UPDATE OF state ON ledger.payments
  FOR EACH ROW WHEN (NEW.state NOT IN ('CREATED', 'PENDING'))
  EXECUTE FUNCTION ledger.payments_release_holds();

-- ---------------------------------------------------------------------------------------------
-- Refunds

-- Money given back. PROVIDER: through the provider, for a captured payment (REQUESTED → SENDING →
-- SUCCEEDED | FAILED | UNKNOWN; the payments service sends and asks). MANUAL: at the till, for a
-- round's refund debt, recorded SUCCEEDED by staff. reason_code UNALLOCATED: opened by the
-- distribution for what it could not put on a round (no person, no allocation); STAFF: requested
-- by a person, with a reason. unallocated_minor: the part not allocated to a round (refund_
-- allocations hold the rest); it never exceeds what the payment left unallocated.
-- REQUESTED, SENDING and UNKNOWN count as sent in every debt (docs/tahsilat.md "Borç tanımları").
-- A payment has at most one refund under way (refunds_one_open): a new one only after the last
-- one ended. An automatic refund that failed is requested again by the payments service
-- (ledger.complete_refund, 0012): attempt_no 2 … 5, each not sent before not_before, retry_of the
-- one that failed; after the fifth a REFUND_STUCK finding (PAYMENT_LIMITS.refundRetry).
CREATE TABLE ledger.refunds (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  branch_id uuid NOT NULL,
  visit_id uuid NOT NULL,
  payment_id uuid,
  -- Mirrors REFUND_SOURCES in @qr/domain.
  source text NOT NULL CONSTRAINT refunds_source CHECK (source IN ('PROVIDER', 'MANUAL')),
  method text NOT NULL CONSTRAINT refunds_method
    CHECK (method IN ('ONLINE', 'CASH', 'CARD_TERMINAL', 'OTHER')),
  amount_minor bigint NOT NULL CHECK (amount_minor > 0),
  unallocated_minor bigint NOT NULL DEFAULT 0
    CHECK (unallocated_minor >= 0 AND unallocated_minor <= amount_minor),
  -- The captured currency of the payment (decision 55), the branch's for a manual refund.
  currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  -- Mirrors REFUND_STATES in @qr/domain.
  state text NOT NULL CONSTRAINT refunds_state
    CHECK (state IN ('REQUESTED', 'SENDING', 'SUCCEEDED', 'FAILED', 'UNKNOWN')),
  reason_code text NOT NULL CONSTRAINT refunds_reason_code
    CHECK (reason_code IN ('STAFF', 'UNALLOCATED')),
  reason text CONSTRAINT refunds_reason_text
    CHECK (btrim(reason) <> '' AND char_length(reason) <= 200),
  reference text CHECK (btrim(reference) <> '' AND char_length(reference) <= 64),
  requested_by uuid,
  provider_ref text CONSTRAINT refunds_provider_ref_text
    CHECK (provider_ref ~ '^[\x21-\x7e]{1,128}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  business_day date NOT NULL,
  sent_at timestamptz,
  completed_at timestamptz,
  completed_day date,
  version integer NOT NULL DEFAULT 1,
  claimed_until timestamptz,
  claim_token uuid,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  attempt_no smallint NOT NULL DEFAULT 1 CHECK (attempt_no BETWEEN 1 AND 5),
  -- Not sent (or asked) before this: a retry's delay, or the back-off of a deferral.
  not_before timestamptz,
  deferrals integer NOT NULL DEFAULT 0 CHECK (deferrals >= 0),
  retry_of uuid,
  -- An UNKNOWN refund staff settled by hand (ledger.resolve_refund, decision 60): who and why.
  resolved_by uuid,
  resolution_reason text CONSTRAINT refunds_resolution_reason
    CHECK (btrim(resolution_reason) <> '' AND char_length(resolution_reason) <= 200),
  PRIMARY KEY (tenant_id, id),
  CONSTRAINT refunds_in_visit UNIQUE (tenant_id, visit_id, id),
  CONSTRAINT refunds_retry CHECK ((retry_of IS NULL) = (attempt_no = 1)
    AND (retry_of IS NULL OR (reason_code = 'UNALLOCATED' AND not_before IS NOT NULL))),
  CONSTRAINT refunds_kind CHECK (
    (source = 'PROVIDER') = (payment_id IS NOT NULL)
    AND (source = 'PROVIDER') = (method = 'ONLINE')
    AND (source = 'PROVIDER' OR (reason_code = 'STAFF' AND unallocated_minor = 0))
    AND (reason_code = 'STAFF') = (reason IS NOT NULL)
    AND (reason_code = 'STAFF') = (requested_by IS NOT NULL)
    AND (reason_code <> 'UNALLOCATED' OR unallocated_minor = amount_minor)
    AND (reference IS NULL OR source = 'MANUAL')),
  CONSTRAINT refunds_stamps CHECK (
    (completed_at IS NOT NULL) = (state IN ('SUCCEEDED', 'FAILED'))
    AND (completed_day IS NOT NULL) = (state IN ('SUCCEEDED', 'FAILED'))
    AND (state NOT IN ('SENDING', 'UNKNOWN') OR sent_at IS NOT NULL)
    AND (state <> 'REQUESTED' OR sent_at IS NULL)
    AND (resolved_by IS NULL) = (resolution_reason IS NULL)
    AND (resolved_by IS NULL OR (state IN ('SUCCEEDED', 'FAILED') AND source = 'PROVIDER'))),
  CONSTRAINT refunds_payment FOREIGN KEY (tenant_id, visit_id, payment_id)
    REFERENCES ledger.payments (tenant_id, visit_id, id),
  FOREIGN KEY (tenant_id, visit_id) REFERENCES public.visits (tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES public.branches (tenant_id, id),
  FOREIGN KEY (tenant_id, retry_of) REFERENCES ledger.refunds (tenant_id, id)
);
CREATE UNIQUE INDEX refunds_one_open ON ledger.refunds (tenant_id, payment_id)
  WHERE state IN ('REQUESTED', 'SENDING', 'UNKNOWN');
CREATE INDEX refunds_payment ON ledger.refunds (tenant_id, payment_id);
CREATE INDEX refunds_branch ON ledger.refunds (tenant_id, branch_id, created_at, id);
CREATE INDEX refunds_completed_day ON ledger.refunds (tenant_id, branch_id, completed_day)
  WHERE completed_day IS NOT NULL;
-- The payments service, across tenants: refunds to send or to ask about, and those of a
-- reconciliation window.
CREATE INDEX refunds_to_process ON ledger.refunds (created_at)
  WHERE state IN ('REQUESTED', 'SENDING', 'UNKNOWN');
CREATE INDEX refunds_created ON ledger.refunds (created_at) WHERE payment_id IS NOT NULL;
CREATE INDEX refunds_completed ON ledger.refunds (completed_at)
  WHERE payment_id IS NOT NULL AND completed_at IS NOT NULL;

-- Born REQUESTED (provider) or SUCCEEDED (manual); changes only by its transitions
-- (ledger.refund_transition_allowed), the provider reference filled in once, and the lease
-- (claim, token, back-off).
CREATE FUNCTION ledger.refunds_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  lease constant text[] := ARRAY['claimed_until', 'claim_token', 'attempts', 'not_before',
    'deferrals', 'version'];
  free text[] := lease;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.state <> (CASE NEW.source WHEN 'PROVIDER' THEN 'REQUESTED' ELSE 'SUCCEEDED' END)
       OR NEW.sent_at IS NOT NULL OR NEW.provider_ref IS NOT NULL
       OR NEW.resolved_by IS NOT NULL THEN
      RAISE EXCEPTION 'a provider refund starts REQUESTED, a manual one SUCCEEDED'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'refunds_transition';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.state IS DISTINCT FROM OLD.state THEN
    IF NOT ledger.refund_transition_allowed(OLD.state, NEW.state) THEN
      RAISE EXCEPTION 'a refund cannot go from % to %', OLD.state, NEW.state
        USING ERRCODE = 'check_violation', CONSTRAINT = 'refunds_transition';
    END IF;
    free := free || ARRAY['state', 'sent_at', 'completed_at', 'completed_day', 'resolved_by',
      'resolution_reason'];
  END IF;
  IF OLD.provider_ref IS NULL THEN
    free := free || 'provider_ref'::text;
  END IF;
  IF to_jsonb(NEW) - free IS DISTINCT FROM to_jsonb(OLD) - free THEN
    RAISE EXCEPTION 'a refund changes only by its transitions'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'refunds_immutable';
  END IF;
  NEW.version := OLD.version
    + CASE WHEN to_jsonb(NEW) - lease IS DISTINCT FROM to_jsonb(OLD) - lease THEN 1 ELSE 0 END;
  RETURN NEW;
END
$$;
CREATE TRIGGER guard BEFORE INSERT OR UPDATE ON ledger.refunds
  FOR EACH ROW EXECUTE FUNCTION ledger.refunds_guard();
CREATE TRIGGER no_delete BEFORE DELETE ON ledger.refunds
  FOR EACH ROW EXECUTE FUNCTION ledger.reject_change();
CREATE TRIGGER notify AFTER INSERT ON ledger.refunds
  FOR EACH ROW WHEN (NEW.state = 'REQUESTED') EXECUTE FUNCTION ledger.notify_service('REFUND');

-- Which rounds a refund gives back to, and how much; append-only.
-- The round is one of the refund's visit (the foreign keys).
CREATE TABLE ledger.refund_allocations (
  tenant_id uuid NOT NULL,
  refund_id uuid NOT NULL,
  visit_id uuid NOT NULL,
  round_id uuid NOT NULL,
  amount_minor bigint NOT NULL CHECK (amount_minor > 0),
  PRIMARY KEY (tenant_id, refund_id, round_id),
  CONSTRAINT refund_allocations_refund_visit FOREIGN KEY (tenant_id, visit_id, refund_id)
    REFERENCES ledger.refunds (tenant_id, visit_id, id),
  CONSTRAINT refund_allocations_round_visit FOREIGN KEY (tenant_id, visit_id, round_id)
    REFERENCES public.rounds (tenant_id, visit_id, id)
);
CREATE INDEX refund_allocations_round ON ledger.refund_allocations (tenant_id, round_id);
CREATE TRIGGER append_only BEFORE UPDATE OR DELETE ON ledger.refund_allocations
  FOR EACH ROW EXECUTE FUNCTION ledger.reject_change();

-- ---------------------------------------------------------------------------------------------
-- Provider events and reconciliation

-- Every notification the hooks endpoint accepted for an account: the SHA-256 of the stored
-- envelope (headers of the profile and raw body; one row per envelope, payment_events_digest), the
-- envelope sealed like credentials (the hooks endpoint cannot verify it: it has no key), and once
-- the payments service verified it, only the allow-listed fields it parsed (reference, amount,
-- currency, status, time). The sealed body is removed when the event is marked INVALID, otherwise
-- after 30 days (ledger.purge_payment_data); the digest and the parsed fields stay. An account has
-- at most PAYMENT_LIMITS.receivedEventsPerAccount events RECEIVED (ledger.hook_record).
CREATE TABLE ledger.payment_events (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL,
  digest bytea NOT NULL CHECK (octet_length(digest) = 32),
  -- The sealed raw body: at most 64 KiB of body plus the sealing overhead.
  body_sealed bytea CHECK (octet_length(body_sealed) BETWEEN 1 AND 66560),
  body_key_version integer NOT NULL CHECK (body_key_version > 0),
  received_at timestamptz NOT NULL DEFAULT now(),
  body_purged_at timestamptz,
  -- Mirrors PAYMENT_EVENT_STATES in @qr/domain.
  state text NOT NULL DEFAULT 'RECEIVED' CONSTRAINT payment_events_state
    CHECK (state IN ('RECEIVED', 'PROCESSED', 'INVALID')),
  processed_at timestamptz,
  invalid_reason text CHECK (invalid_reason ~ '^[A-Z][A-Z_]{0,39}$'),
  parsed_ref text CHECK (parsed_ref ~ '^[\x21-\x7e]{1,128}$'),
  parsed_amount_minor bigint CHECK (parsed_amount_minor >= 0),
  parsed_currency text CHECK (parsed_currency ~ '^[A-Z]{3}$'),
  parsed_status text CHECK (parsed_status ~ '^[A-Z][A-Z_]{0,39}$'),
  parsed_at timestamptz,
  payment_id uuid,
  claimed_until timestamptz,
  claim_token uuid,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  not_before timestamptz,
  deferrals integer NOT NULL DEFAULT 0 CHECK (deferrals >= 0),
  PRIMARY KEY (tenant_id, id),
  CONSTRAINT payment_events_digest UNIQUE (account_id, digest),
  CONSTRAINT payment_events_stamps CHECK (
    (processed_at IS NOT NULL) = (state <> 'RECEIVED')
    AND (invalid_reason IS NOT NULL) = (state = 'INVALID')
    AND (body_sealed IS NULL) = (body_purged_at IS NOT NULL)),
  FOREIGN KEY (tenant_id, account_id) REFERENCES ledger.payment_accounts (tenant_id, id),
  FOREIGN KEY (tenant_id, payment_id) REFERENCES ledger.payments (tenant_id, id)
);
CREATE INDEX payment_events_to_process ON ledger.payment_events (received_at)
  WHERE state = 'RECEIVED';
-- The per-account cap on unprocessed events and the claims' fair order across accounts.
CREATE INDEX payment_events_received_account ON ledger.payment_events (account_id, received_at)
  WHERE state = 'RECEIVED';
CREATE INDEX payment_events_with_body ON ledger.payment_events (received_at)
  WHERE body_sealed IS NOT NULL;
CREATE INDEX payment_events_payment ON ledger.payment_events (tenant_id, payment_id)
  WHERE payment_id IS NOT NULL;

-- Received → processed or invalid, once, with what was parsed; the body is only ever removed.
CREATE FUNCTION ledger.payment_events_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  free text[] := ARRAY['claimed_until', 'claim_token', 'attempts', 'not_before', 'deferrals'];
BEGIN
  IF NEW.state IS DISTINCT FROM OLD.state THEN
    IF OLD.state <> 'RECEIVED' THEN
      RAISE EXCEPTION 'an event is processed once'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'payment_events_transition';
    END IF;
    free := free || ARRAY['state', 'processed_at', 'invalid_reason', 'parsed_ref',
      'parsed_amount_minor', 'parsed_currency', 'parsed_status', 'parsed_at', 'payment_id'];
  END IF;
  IF OLD.body_sealed IS NOT NULL AND NEW.body_sealed IS NULL THEN
    free := free || ARRAY['body_sealed', 'body_purged_at'];
  END IF;
  IF to_jsonb(NEW) - free IS DISTINCT FROM to_jsonb(OLD) - free THEN
    RAISE EXCEPTION 'an event changes only when it is processed or its body purged'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'payment_events_immutable';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER guard BEFORE UPDATE ON ledger.payment_events
  FOR EACH ROW EXECUTE FUNCTION ledger.payment_events_guard();
CREATE TRIGGER no_delete BEFORE DELETE ON ledger.payment_events
  FOR EACH ROW EXECUTE FUNCTION ledger.reject_change();
CREATE TRIGGER notify AFTER INSERT ON ledger.payment_events
  FOR EACH ROW EXECUTE FUNCTION ledger.notify_service('EVENT');

-- A difference between our records and the provider's (docs/tahsilat.md "Mutabakat"), a run of
-- events that failed verification, an account the service cannot use, an unknown refund it cannot
-- settle, or a full notification backlog. Never corrected automatically; append-only, one row per
-- dedupe key (the same difference found again is not a new finding). details: allow-listed keys
-- only (0012, ledger.record_finding).
CREATE TABLE ledger.reconciliation_findings (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL,
  -- Mirrors FINDING_KINDS in @qr/domain.
  kind text NOT NULL CONSTRAINT reconciliation_findings_kind CHECK (kind IN ('MISSING_PROVIDER',
    'MISSING_LOCAL', 'AMOUNT_MISMATCH', 'CURRENCY_MISMATCH', 'STATE_MISMATCH', 'INVALID_EVENTS',
    'REFERENCE_CONFLICT', 'REFUND_STUCK', 'ACCOUNT_UNUSABLE', 'REFUND_UNRESOLVED', 'HOOK_BACKLOG',
    'DUPLICATE_PROVIDER_REF', 'PROVIDER_PENDING_STALE', 'RECONCILIATION_GAP',
    'PROVIDER_DATA_MISSING')),
  payment_id uuid,
  refund_id uuid,
  -- The branch of its payment or refund (reconciliation_findings_branch); NULL for a finding
  -- about the account alone (ACCOUNT_UNUSABLE, HOOK_BACKLOG, a provider payment we do not know).
  branch_id uuid,
  provider_ref text CHECK (provider_ref ~ '^[\x21-\x7e]{1,128}$'),
  business_day date,
  details jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(details) = 'object'),
  dedupe_key text NOT NULL CHECK (char_length(dedupe_key) BETWEEN 1 AND 200),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  CONSTRAINT reconciliation_findings_dedupe UNIQUE (tenant_id, dedupe_key),
  FOREIGN KEY (tenant_id, account_id) REFERENCES ledger.payment_accounts (tenant_id, id),
  FOREIGN KEY (tenant_id, payment_id) REFERENCES ledger.payments (tenant_id, id),
  FOREIGN KEY (tenant_id, refund_id) REFERENCES ledger.refunds (tenant_id, id)
);
CREATE INDEX reconciliation_findings_list ON ledger.reconciliation_findings
  (tenant_id, created_at, id);
-- The list's filters (ledger.list_findings): one payment's findings (its detail) and a branch's.
CREATE INDEX reconciliation_findings_payment ON ledger.reconciliation_findings
  (tenant_id, payment_id, created_at, id) WHERE payment_id IS NOT NULL;
CREATE INDEX reconciliation_findings_branch ON ledger.reconciliation_findings
  (tenant_id, branch_id, created_at, id) WHERE branch_id IS NOT NULL;
-- The findings about an account alone (no branch: the day-end screen's account section).
CREATE INDEX reconciliation_findings_account_level ON ledger.reconciliation_findings
  (tenant_id, created_at, id) WHERE branch_id IS NULL;
-- An account's findings of a kind (the panel's account status: ACCOUNT_UNUSABLE).
CREATE INDEX reconciliation_findings_account ON ledger.reconciliation_findings
  (account_id, kind, created_at);
CREATE TRIGGER append_only BEFORE UPDATE OR DELETE ON ledger.reconciliation_findings
  FOR EACH ROW EXECUTE FUNCTION ledger.reject_change();

-- A finding's branch is its payment's, else its refund's; never given by the writer. So is its
-- business day when it names a refund or a payment: the refund's (the day staff asked for it),
-- else the payment's (the day it started), whatever the writer gave (the payments service gives
-- none). The writer's day stands only for a finding about the account alone.
CREATE FUNCTION ledger.reconciliation_findings_branch() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  pay ledger.payments%ROWTYPE;
  ref ledger.refunds%ROWTYPE;
BEGIN
  IF NEW.payment_id IS NOT NULL THEN
    SELECT * INTO pay FROM ledger.payments AS p
    WHERE (p.tenant_id, p.id) = (NEW.tenant_id, NEW.payment_id);
  END IF;
  IF NEW.refund_id IS NOT NULL THEN
    SELECT * INTO ref FROM ledger.refunds AS f
    WHERE (f.tenant_id, f.id) = (NEW.tenant_id, NEW.refund_id);
  END IF;
  NEW.branch_id := coalesce(pay.branch_id, ref.branch_id);
  IF NEW.payment_id IS NOT NULL OR NEW.refund_id IS NOT NULL THEN
    NEW.business_day := coalesce(ref.business_day, pay.business_day, NEW.business_day);
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER reconciliation_findings_branch BEFORE INSERT ON ledger.reconciliation_findings
  FOR EACH ROW EXECUTE FUNCTION ledger.reconciliation_findings_branch();

-- Reconciliation progress per account (docs/tahsilat.md "Mutabakat"): the last UTC day compared,
-- and the lease of the service instance comparing the next one (ledger.claim_reconciliation).
CREATE TABLE ledger.reconciliation_state (
  tenant_id uuid NOT NULL,
  account_id uuid NOT NULL,
  reconciled_through date,
  claimed_until timestamptz,
  claim_token uuid,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, account_id),
  CONSTRAINT reconciliation_state_account UNIQUE (account_id),
  FOREIGN KEY (tenant_id, account_id) REFERENCES ledger.payment_accounts (tenant_id, id)
);
CREATE TRIGGER no_delete BEFORE DELETE ON ledger.reconciliation_state
  FOR EACH ROW EXECUTE FUNCTION ledger.reject_change();

-- The stored notification an outcome was recorded from (payments.outcome_event_id).
ALTER TABLE ledger.payments ADD CONSTRAINT payments_outcome_event
  FOREIGN KEY (tenant_id, outcome_event_id) REFERENCES ledger.payment_events (tenant_id, id);

-- ---------------------------------------------------------------------------------------------
-- Collections of rounds: the provider share's payment (round_settlements, 0009_operations.sql).

-- A provider share's payment is one of the share's visit (payments_in_visit); its round is too
-- (round_settlements_in_visit, 0009_operations.sql).
ALTER TABLE public.round_settlements ADD CONSTRAINT round_settlements_payment
  FOREIGN KEY (tenant_id, visit_id, payment_id) REFERENCES ledger.payments (tenant_id, visit_id, id);

-- ---------------------------------------------------------------------------------------------
-- Row-level security: only qr_ledger, through its functions; each row of the tenant ledger code
-- works in (ledger.current_tenant), and of every tenant for the processes that work across
-- tenants, each on the tables it needs.

ALTER TABLE ledger.platform_settings ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY ledger_only ON ledger.platform_settings TO qr_ledger USING (true) WITH CHECK (true);

DO $$
DECLARE
  t record;
BEGIN
  FOR t IN SELECT * FROM (VALUES
      ('payment_accounts', '''qr_payments'', ''qr_hooks'', ''qr_worker'''),
      ('payments', '''qr_payments'', ''qr_worker'''),
      ('payment_holds', '''qr_payments'''),
      ('refunds', '''qr_payments'''),
      ('refund_allocations', '''qr_payments'''),
      ('payment_events', '''qr_payments'', ''qr_hooks'', ''qr_worker'''),
      ('reconciliation_findings', '''qr_payments'', ''qr_hooks'''),
      ('reconciliation_state', '''qr_payments''')) AS x (name, roles)
  LOOP
    EXECUTE format(
      'ALTER TABLE ledger.%I ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY', t.name);
    EXECUTE format('CREATE POLICY ledger_scope ON ledger.%I TO qr_ledger '
      'USING (tenant_id = ledger.current_tenant() OR session_user IN (%s)) '
      'WITH CHECK (tenant_id = ledger.current_tenant() OR session_user IN (%s))',
      t.name, t.roles, t.roles);
  END LOOP;
END
$$;
-- The return page of a guest with no session on the device (ledger.payment_by_return, 0012)
-- looks a payment up by its return code before any tenant is known. Only for the guest API's
-- role, only for reading, and only the row whose code ledger.return_lookup names: that function
-- sets it transaction-locally for its one lookup and clears it. A caller setting it by hand
-- learns nothing more than the code it already holds gives (every other guest function also
-- matches the session's visit).
CREATE POLICY return_lookup ON ledger.payments FOR SELECT TO qr_ledger
  USING (session_user = 'qr_runtime'
         AND return_code = NULLIF(current_setting('ledger.return_lookup', true), ''));

-- ---------------------------------------------------------------------------------------------
-- The debt definitions (docs/tahsilat.md "Borç tanımları"), shared with public code

-- What refunds give back to a round: every allocation of a refund that did not fail (REQUESTED,
-- SENDING and UNKNOWN count as sent).
CREATE FUNCTION ledger.round_refunded(tenant uuid, round uuid) RETURNS bigint
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT coalesce(sum(a.amount_minor), 0)::bigint
  FROM ledger.refund_allocations AS a
  JOIN ledger.refunds AS f ON (f.tenant_id, f.id) = (a.tenant_id, a.refund_id)
  WHERE (a.tenant_id, a.round_id) = (tenant, round) AND f.state <> 'FAILED'
$$;

-- Whether a payment still counts as under way (decision 56): until its expiry plus five
-- minutes (PAYMENT_LIMITS.busyGraceMinutes), even while it stays PENDING at the provider. The one
-- definition of the bound: round_held, visit_paying and the rejection of prepaid rounds use it.
CREATE FUNCTION ledger.within_bound(expires_at timestamptz) RETURNS boolean
LANGUAGE sql STABLE PARALLEL SAFE SET search_path = pg_catalog, pg_temp
AS $$ SELECT expires_at + interval '5 minutes' > now() $$;

-- What payments under way hold of a round: active holds of payments still within their bound.
-- What this counts is what payable arithmetic, the PAYMENT_IN_PROGRESS refusals and the guest's
-- bill see.
CREATE FUNCTION ledger.round_held(tenant uuid, round uuid) RETURNS bigint
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT coalesce(sum(h.amount_minor), 0)::bigint FROM ledger.payment_holds AS h
  JOIN ledger.payments AS p ON (p.tenant_id, p.id) = (h.tenant_id, h.payment_id)
  WHERE (h.tenant_id, h.round_id) = (tenant, round) AND h.released_at IS NULL
    AND ledger.within_bound(p.expires_at)
$$;

-- Whether an online payment of the visit is still under way (CREATED or PENDING), within its
-- bound (ledger.within_bound): part of visit_busy
-- (0009_operations.sql), which the cleanup job, the guest API and close_visit consult.
CREATE FUNCTION ledger.visit_paying(tenant uuid, visit uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (SELECT 1 FROM ledger.payments AS p
                 WHERE (p.tenant_id, p.visit_id) = (tenant, visit)
                   AND p.state IN ('CREATED', 'PENDING')
                   AND ledger.within_bound(p.expires_at))
$$;

-- Part of the guest's ETag (guest_rounds_token, 0010): changes with any payment of the visit.
CREATE FUNCTION ledger.guest_payments_token(tenant uuid, visit uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT coalesce(string_agg(p.id::text || '.' || p.version, ',' ORDER BY p.created_at, p.id), '')
  FROM ledger.payments AS p WHERE (p.tenant_id, p.visit_id) = (tenant, visit)
$$;

-- A round's due now counts its refunds back in (replaces the definition of 0009_operations.sql):
-- value − collections + refunds sent.
CREATE OR REPLACE FUNCTION round_due(round uuid) RETURNS bigint
LANGUAGE sql STABLE SET search_path = pg_catalog
AS $$
  SELECT CASE WHEN r.payment_method = 'ROOM_CHARGE' THEN 0
           ELSE public.round_value(r.id) END
       - coalesce((SELECT sum(s.amount_minor) FROM public.round_settlements AS s
           WHERE (s.tenant_id, s.round_id) = (r.tenant_id, r.id)), 0)
       + ledger.round_refunded(r.tenant_id, r.id)
  FROM public.rounds AS r WHERE r.id = round
$$;

-- What a round may still be paid, the one amount holds, provider shares and manual collections
-- use: a round waiting for payment its total (less anything already collected for it), an
-- accepted or completed one what it still owes (never below 0: a round's refund debt does not
-- lower another's), any other round nothing. A room charge is never paid here. Invoker, like
-- round_due: the caller's row policies limit it to its tenant.
CREATE FUNCTION round_payable(round uuid) RETURNS bigint
LANGUAGE sql STABLE SET search_path = pg_catalog
AS $$
  SELECT CASE
    WHEN r.payment_method = 'ROOM_CHARGE' THEN 0
    WHEN r.state = 'AWAITING_PAYMENT' THEN greatest(r.total_minor
      - coalesce((SELECT sum(s.amount_minor) FROM public.round_settlements AS s
          WHERE (s.tenant_id, s.round_id) = (r.tenant_id, r.id)), 0)
      + ledger.round_refunded(r.tenant_id, r.id), 0)
    WHEN r.state IN ('ACCEPTED', 'COMPLETED') THEN greatest(public.round_due(r.id), 0)
    ELSE 0 END
  FROM public.rounds AS r WHERE r.id = round
$$;

-- The visit's payable debt: the sum over its rounds.
CREATE FUNCTION visit_payable(visit uuid) RETURNS bigint
LANGUAGE sql STABLE SET search_path = pg_catalog
AS $$
  SELECT coalesce(sum(public.round_payable(r.id)), 0)::bigint
  FROM public.rounds AS r WHERE r.visit_id = visit
$$;

-- ---------------------------------------------------------------------------------------------
-- Bridges: what ledger code needs of the order tables, with qr_owner's rights and policies
-- (current_tenant(): the staff tenant, or qr.tenant, which the payments service sets with
-- ledger.enter_tenant). Each takes the tenant it expects and finds nothing in another.

-- Whether a branch still has online payment work in flight in ledger tables (decision 66):
-- any payment in a non-terminal state (CREATED, PENDING), any refund in a non-terminal state
-- (REQUESTED, SENDING, UNKNOWN), or any active (unreleased) payment hold. Finished payments
-- with unallocated remainders and unpaid/overpaid closed visits no longer block currency changes
-- because every money record carries its historical currency.
CREATE FUNCTION ledger.branch_has_unsettled(tenant uuid, branch uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM ledger.payments AS p
    WHERE (p.tenant_id, p.branch_id) = (tenant, branch)
      AND p.state IN ('CREATED', 'PENDING')
  ) OR EXISTS (
    SELECT 1 FROM ledger.refunds AS f
    WHERE (f.tenant_id, f.branch_id) = (tenant, branch)
      AND f.state IN ('REQUESTED', 'SENDING', 'UNKNOWN')
  ) OR EXISTS (
    SELECT 1 FROM ledger.payment_holds AS h
    JOIN ledger.payments AS p ON (p.tenant_id, p.id) = (h.tenant_id, h.payment_id)
    WHERE (p.tenant_id, p.branch_id) = (tenant, branch)
      AND h.released_at IS NULL
  )
$$;

-- A branch keeps its currency while work is in flight on it (decision 66): open visits (checked
-- first by currency_guard in 0004_ordering.sql, which runs alphabetically before this trigger and
-- enforces READ COMMITTED), non-terminal payments (CREATED/PENDING), non-terminal refunds
-- (REQUESTED/SENDING/UNKNOWN), or active holds. Debt on closed visits and unallocated amounts on
-- finished payments no longer block: every historical record preserves its own currency and later
-- manual settlements or refunds stay in that currency. SECURITY DEFINER: checks every ledger row
-- regardless of caller role; if a BYPASSRLS role updates branches without qr.tenant, pins
-- qr.tenant locally for the check and restores it before returning. Takes SELECT ... FOR UPDATE on
-- the branch row inside the guard as a defence layer against concurrent writers.
CREATE FUNCTION branches_currency_unsettled_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $$
DECLARE
  prev_tenant text;
  pinned boolean := false;
  unsettled boolean;
BEGIN
  IF NEW.currency IS NOT DISTINCT FROM OLD.currency THEN
    RETURN NEW;
  END IF;
  IF public.current_tenant() IS NULL THEN
    prev_tenant := current_setting('qr.tenant', true);
    PERFORM set_config('qr.tenant', OLD.tenant_id::text, true);
    pinned := true;
  END IF;
  -- Defence layer: lock the branch row FOR UPDATE before reading in-flight state.
  PERFORM 1 FROM public.branches AS b
  WHERE (b.tenant_id, b.id) = (OLD.tenant_id, OLD.id)
  FOR UPDATE;
  unsettled := ledger.branch_has_unsettled(OLD.tenant_id, OLD.id);
  IF pinned THEN
    PERFORM set_config('qr.tenant', coalesce(prev_tenant, ''), true);
  END IF;
  IF unsettled THEN
    RAISE EXCEPTION 'branch currency cannot change while payment work is in flight'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'branches_currency_unsettled';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER currency_unsettled_guard BEFORE UPDATE OF currency ON branches
  FOR EACH ROW EXECUTE FUNCTION branches_currency_unsettled_guard();

-- The visit, locked FOR NO KEY UPDATE first when `lock` (lock order), with its historical
-- currency (from its earliest round when it has one, else the branch currency) and time zone.
CREATE FUNCTION ledger_visit(tenant uuid, visit uuid, lock boolean)
RETURNS TABLE (branch_id uuid, point_id uuid, closed_at timestamptz, currency text,
  time_zone text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $$
BEGIN
  IF lock THEN
    PERFORM 1 FROM public.visits AS v WHERE (v.tenant_id, v.id) = (tenant, visit)
    FOR NO KEY UPDATE;
  END IF;
  RETURN QUERY
    SELECT v.branch_id, v.point_id, v.closed_at,
           coalesce((SELECT r.currency FROM public.rounds AS r
                     WHERE (r.tenant_id, r.visit_id) = (v.tenant_id, v.id)
                     ORDER BY r.created_at, r.id LIMIT 1), b.currency),
           b.time_zone
    FROM public.visits AS v
    JOIN public.branches AS b ON (b.tenant_id, b.id) = (v.tenant_id, v.branch_id)
    WHERE (v.tenant_id, v.id) = (tenant, visit);
END
$$;

-- The visit's rounds, oldest first, with their historical currency, what each owes (due, may be
-- negative) and may still be paid; locked FOR NO KEY UPDATE by id first when `lock` (after the
-- visit).
CREATE FUNCTION ledger_rounds(tenant uuid, visit uuid, lock boolean)
RETURNS TABLE (id uuid, guest_id uuid, state text, number integer, total_minor bigint,
  currency text, version integer, created_at timestamptz, due_minor bigint, payable_minor bigint)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $$
BEGIN
  IF lock THEN
    PERFORM 1 FROM public.rounds AS r WHERE (r.tenant_id, r.visit_id) = (tenant, visit)
    ORDER BY r.id FOR NO KEY UPDATE;
  END IF;
  RETURN QUERY
    SELECT r.id, r.guest_id, r.state, r.number, r.total_minor, r.currency, r.version, r.created_at,
           public.round_due(r.id), public.round_payable(r.id)
    FROM public.rounds AS r WHERE (r.tenant_id, r.visit_id) = (tenant, visit)
    ORDER BY r.created_at, r.id;
END
$$;

-- Writes a provider share (source PROVIDER, method ONLINE; round_settlements_insert admits it
-- only in a qr_payments session) and touches the round (new version, feed); a round waiting for
-- payment that owes nothing any more is accepted, by nobody, and released to the kitchen
-- (round_changed, 0009_operations.sql): the second door of docs/tahsilat.md "Dağıtım", 4.
CREATE FUNCTION ledger_settle(tenant uuid, round uuid, payment uuid, amount bigint,
  closed boolean, captured timestamptz, day date) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $$
DECLARE
  rnd public.rounds%ROWTYPE;
BEGIN
  SELECT * INTO rnd FROM public.rounds AS x WHERE (x.tenant_id, x.id) = (tenant, round)
  FOR NO KEY UPDATE;
  INSERT INTO public.round_settlements (tenant_id, round_id, visit_id, method, amount_minor,
    source, payment_id, after_close, recorded_at, business_day)
  VALUES (tenant, round, rnd.visit_id, 'ONLINE', amount, 'PROVIDER', payment, closed, captured,
    day);
  IF rnd.state = 'AWAITING_PAYMENT' AND public.round_payable(round) = 0 THEN
    UPDATE public.rounds AS x SET state = 'ACCEPTED', accepted_at = now()
    WHERE (x.tenant_id, x.id) = (tenant, round);
  ELSE
    UPDATE public.rounds AS x SET version = x.version WHERE (x.tenant_id, x.id) = (tenant, round);
  END IF;
END
$$;

-- Rejects a round still waiting for payment, by nobody, with a reason code (its payment failed,
-- expired or was given up). Returns whether it did.
CREATE FUNCTION ledger_reject_round(tenant uuid, round uuid, code text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $$
BEGIN
  UPDATE public.rounds AS x SET state = 'REJECTED', ended_at = now(), end_reason_code = code
  WHERE (x.tenant_id, x.id) = (tenant, round) AND x.state = 'AWAITING_PAYMENT';
  RETURN FOUND;
END
$$;

-- Locks a round after its visit for a manual refund, compares the version the caller read and
-- touches it (new version, feed). Returns the round's historical currency too. NULL when none.
CREATE FUNCTION ledger_touch_round(tenant uuid, round uuid, expected_version integer)
RETURNS TABLE (visit_id uuid, version integer, currency text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $$
DECLARE
  rnd public.rounds%ROWTYPE;
BEGIN
  SELECT * INTO rnd FROM public.rounds AS x WHERE (x.tenant_id, x.id) = (tenant, round)
  FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  IF rnd.version <> expected_version THEN
    RAISE EXCEPTION 'rounds changed meanwhile'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'rounds_version';
  END IF;
  UPDATE public.rounds AS x SET version = x.version WHERE (x.tenant_id, x.id) = (tenant, round)
  RETURNING * INTO rnd;
  RETURN QUERY SELECT rnd.visit_id, rnd.version, rnd.currency;
END
$$;

-- The round a manual refund is about (unlocked), to find its visit first.
CREATE FUNCTION ledger_round_visit(tenant uuid, round uuid) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog
AS $$ SELECT r.visit_id FROM public.rounds AS r WHERE (r.tenant_id, r.id) = (tenant, round) $$;

-- What a payment's capture put on each round (its provider shares).
CREATE FUNCTION ledger_payment_shares(tenant uuid, payment uuid)
RETURNS TABLE (round_id uuid, amount_minor bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog
AS $$
  SELECT s.round_id, s.amount_minor FROM public.round_settlements AS s
  WHERE (s.tenant_id, s.payment_id) = (tenant, payment) ORDER BY s.round_id
$$;

-- PAYMENT_CAPTURED and REFUND_SUCCEEDED for the fiscal documents of stage H, once each.
CREATE FUNCTION ledger_outbox(tenant uuid, event text, payload jsonb, dedupe text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $$
BEGIN
  IF event NOT IN ('PAYMENT_CAPTURED', 'REFUND_SUCCEEDED') THEN
    RAISE EXCEPTION 'ledger events are PAYMENT_CAPTURED and REFUND_SUCCEEDED'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  INSERT INTO public.outbox (tenant_id, id, event_type, payload, dedupe_key)
  VALUES (tenant, gen_random_uuid(), event, payload, dedupe)
  ON CONFLICT ON CONSTRAINT outbox_dedupe DO NOTHING;
END
$$;

-- The payment settings of a service point (mirrors resolvePaymentSettings in @qr/domain, a
-- schema test compares the two): online is on when some level turns it on and none turns it
-- off; the minimum amount and the timeout are the most specific level's, else the defaults
-- (PAYMENT_SETTINGS_DEFAULTS).
CREATE FUNCTION ledger_point_payment(tenant uuid, point uuid)
RETURNS TABLE (online boolean, min_amount_minor bigint, timeout_minutes integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog
AS $$
  WITH place AS (
    SELECT p.branch_id, p.area_id FROM public.service_points AS p
    WHERE (p.tenant_id, p.id) = (tenant, point)
  ), docs AS (
    SELECT s.document -> 'payment' AS payment,
           CASE s.scope_type WHEN 'TENANT' THEN 0 WHEN 'BRANCH' THEN 1 WHEN 'AREA' THEN 2
             ELSE 3 END AS level
    FROM public.settings AS s, place
    WHERE s.tenant_id = tenant
      AND ((s.scope_type = 'TENANT' AND s.scope_id = tenant)
        OR (s.scope_type = 'BRANCH' AND s.scope_id = place.branch_id)
        OR (s.scope_type = 'AREA' AND s.scope_id = place.area_id)
        OR (s.scope_type = 'POINT' AND s.scope_id = point))
  )
  SELECT coalesce((SELECT bool_and((d.payment ->> 'online')::boolean) FROM docs AS d
                   WHERE d.payment ? 'online'), false),
         coalesce((SELECT (d.payment ->> 'minAmountMinor')::bigint FROM docs AS d
                   WHERE d.payment ? 'minAmountMinor' ORDER BY d.level DESC LIMIT 1), 100),
         coalesce((SELECT (d.payment ->> 'timeoutMinutes')::integer FROM docs AS d
                   WHERE d.payment ? 'timeoutMinutes' ORDER BY d.level DESC LIMIT 1), 15)
  FROM place
$$;

-- Where a branch stands now, for the staff lists, the findings and the day-end report: its
-- business day (the 05:00 rule in its time zone, business_day), its feed position (feed_head),
-- read in the caller's snapshot, and its time zone. No row for a branch of another tenant.
CREATE FUNCTION ledger_branch_now(tenant uuid, branch uuid)
RETURNS TABLE (business_day date, seq bigint, time_zone text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog
AS $$
  SELECT public.business_day(now(), b.time_zone),
         coalesce((SELECT h.seq FROM public.branch_feed_heads AS h
                   WHERE (h.tenant_id, h.branch_id) = (tenant, b.id)), 0),
         b.time_zone
  FROM public.branches AS b WHERE (b.tenant_id, b.id) = (tenant, branch)
$$;

-- The label of a service point (LocalizedText), as visit_detail shows it; NULL for another
-- tenant's.
CREATE FUNCTION ledger_point_label(tenant uuid, point uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog
AS $$
  SELECT p.label FROM public.service_points AS p WHERE (p.tenant_id, p.id) = (tenant, point)
$$;

-- The guest session behind a hash: live (open, usable visit) for writes, any unexpired one for
-- reads (a guest back from the provider after the visit closed still reads its payment).
CREATE FUNCTION ledger_guest(session_hash text, live boolean)
RETURNS TABLE (tenant_id uuid, guest_id uuid, visit_id uuid)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
AS $$
DECLARE
  me public.guests%ROWTYPE;
BEGIN
  IF live THEN
    me := public.guest_live_session(session_hash);
  ELSE
    me := public.guest_session(session_hash);
  END IF;
  IF me.id IS NOT NULL THEN
    RETURN QUERY SELECT me.tenant_id, me.id, me.visit_id;
  END IF;
END
$$;

-- The order side of the day-end report of a branch: its collections of the business day by
-- source, method, historical round currency and lateness, and for its rounds of that day what may
-- still be paid and the refund debt (rounds that owe less than nothing), each grouped by round
-- currency so currencies are never mixed. NULL for a branch of another tenant.
CREATE FUNCTION ledger_day_orders(tenant uuid, branch uuid, day date) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog
AS $$
  SELECT CASE WHEN EXISTS (SELECT 1 FROM public.branches AS b
                            WHERE (b.tenant_id, b.id) = (tenant, branch)) THEN jsonb_build_object(
    'settlements', coalesce((
      SELECT jsonb_agg(jsonb_build_object('source', x.source, 'method', x.method,
          'currency', x.currency, 'afterClose', x.after_close, 'count', x.n,
          'amountMinor', x.total)
        ORDER BY x.source, x.method, x.currency, x.after_close)
      FROM (SELECT s.source, s.method, r.currency, s.after_close, count(*) AS n,
                   sum(s.amount_minor)::bigint AS total
            FROM public.round_settlements AS s
            JOIN public.rounds AS r ON (r.tenant_id, r.id) = (s.tenant_id, s.round_id)
            WHERE s.tenant_id = tenant AND s.business_day = day AND r.branch_id = branch
            GROUP BY s.source, s.method, r.currency, s.after_close) AS x), '[]'),
    'payable', coalesce((
      SELECT jsonb_agg(jsonb_build_object('currency', x.currency, 'amountMinor', x.total)
        ORDER BY x.currency)
      FROM (SELECT r.currency, sum(public.round_payable(r.id))::bigint AS total
            FROM public.rounds AS r
            WHERE (r.tenant_id, r.branch_id, r.business_day) = (tenant, branch, day)
            GROUP BY r.currency
            HAVING sum(public.round_payable(r.id)) > 0) AS x), '[]'),
    'refundDebt', coalesce((
      SELECT jsonb_agg(jsonb_build_object('currency', x.currency, 'amountMinor', x.total)
        ORDER BY x.currency)
      FROM (SELECT r.currency, sum(greatest(-public.round_due(r.id), 0))::bigint AS total
            FROM public.rounds AS r
            WHERE (r.tenant_id, r.branch_id, r.business_day) = (tenant, branch, day)
            GROUP BY r.currency
            HAVING sum(greatest(-public.round_due(r.id), 0)) > 0) AS x), '[]')) END
$$;

-- The visit, locked FOR NO KEY UPDATE unless another transaction holds it (SKIP LOCKED): whether
-- this transaction holds it now. For the service's sweep of prepaid rounds, which never waits on
-- a visit another writer has.
CREATE FUNCTION ledger_try_visit(tenant uuid, visit uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $$
BEGIN
  PERFORM 1 FROM public.visits AS v WHERE (v.tenant_id, v.id) = (tenant, visit)
  FOR NO KEY UPDATE SKIP LOCKED;
  RETURN FOUND;
END
$$;

-- Rounds waiting for payment, of every tenant, created at least ten minutes ago (the shortest
-- timeout, 5, plus the bound's five), oldest first: candidates for the rejection of decision 56
-- (ledger.expire_prepaid_rounds, 0012), which checks each against its own point's timeout and
-- its payments. Unlocked. Owned by qr_directory (below), the one role that reads these columns of
-- rounds in every tenant (0005_access.sql, 0009_operations.sql); qr_owner's policies would show
-- one tenant only.
CREATE FUNCTION ledger_waiting_rounds(batch integer)
RETURNS TABLE (tenant_id uuid, round_id uuid, visit_id uuid, created_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog
AS $$
  SELECT r.tenant_id, r.id, r.visit_id, r.created_at FROM public.rounds AS r
  WHERE r.state = 'AWAITING_PAYMENT' AND r.created_at <= now() - interval '10 minutes'
  ORDER BY r.created_at, r.id LIMIT batch
$$;
CREATE INDEX rounds_awaiting_payment ON public.rounds (created_at)
  WHERE state = 'AWAITING_PAYMENT';
-- Granted before the hand-over, which keeps grants to others (as in 0009_operations.sql).
REVOKE ALL ON FUNCTION ledger_waiting_rounds(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ledger_waiting_rounds(integer) TO qr_ledger;
GRANT CREATE ON SCHEMA public TO qr_directory;
ALTER FUNCTION ledger_waiting_rounds(integer) OWNER TO qr_directory;
REVOKE CREATE ON SCHEMA public FROM qr_directory;

REVOKE ALL ON FUNCTION round_payable(uuid), visit_payable(uuid),
  branches_currency_unsettled_guard(),
  ledger_visit(uuid, uuid, boolean), ledger_try_visit(uuid, uuid),
  ledger_rounds(uuid, uuid, boolean),
  ledger_settle(uuid, uuid, uuid, bigint, boolean, timestamptz, date),
  ledger_reject_round(uuid, uuid, text), ledger_touch_round(uuid, uuid, integer),
  ledger_round_visit(uuid, uuid), ledger_payment_shares(uuid, uuid),
  ledger_outbox(uuid, text, jsonb, text), ledger_point_payment(uuid, uuid),
  ledger_guest(text, boolean), ledger_day_orders(uuid, uuid, date),
  ledger_branch_now(uuid, uuid), ledger_point_label(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ledger_visit(uuid, uuid, boolean), ledger_try_visit(uuid, uuid),
  ledger_rounds(uuid, uuid, boolean),
  ledger_settle(uuid, uuid, uuid, bigint, boolean, timestamptz, date),
  ledger_reject_round(uuid, uuid, text), ledger_touch_round(uuid, uuid, integer),
  ledger_round_visit(uuid, uuid), ledger_payment_shares(uuid, uuid),
  ledger_outbox(uuid, text, jsonb, text), ledger_point_payment(uuid, uuid),
  ledger_guest(text, boolean), ledger_day_orders(uuid, uuid, date),
  ledger_branch_now(uuid, uuid), ledger_point_label(uuid, uuid) TO qr_ledger;

-- ---------------------------------------------------------------------------------------------
-- Feed (feed_change, qr_directory, 0009_operations.sql: kind PAYMENT) and audit
-- (identity.audit_change: entries `ledger.<table>`). The state changes of payments and refunds
-- reach the branch's screens and the trail; what guests start is not audited, as in stage E.

CREATE TRIGGER feed AFTER INSERT OR UPDATE OF state ON ledger.payments
  FOR EACH ROW EXECUTE FUNCTION public.feed_change();
CREATE TRIGGER feed AFTER INSERT OR UPDATE OF state ON ledger.refunds
  FOR EACH ROW EXECUTE FUNCTION public.feed_change();

INSERT INTO identity.audited_tables (table_name, key_columns, audited, unaudited) VALUES
  ('ledger.payments', '{id}',
    '{id,branch_id,visit_id,scope,scope_round_id,prepaid,amount_minor,currency,state,'
    'provider_ref,opened_at,ended_at,captured_at,captured_day,late,after_close,'
    'unallocated_minor,captured_minor,captured_currency,cancel_requested_at,outcome_event_id,'
    'version}',
    '{tenant_id,guest_id,account_id,request_key,fingerprint,order_code,return_code,redirect,'
    'buyer_sealed,buyer_key_version,created_at,business_day,expires_at,claimed_until,'
    'claim_token,attempts,not_before,deferrals,check_requested_at}'),
  ('ledger.refunds', '{id}',
    '{id,branch_id,visit_id,payment_id,source,method,amount_minor,unallocated_minor,currency,'
    'state,reason_code,reason,reference,requested_by,provider_ref,created_at,business_day,'
    'sent_at,completed_at,completed_day,attempt_no,not_before,retry_of,resolved_by,'
    'resolution_reason,version}',
    '{tenant_id,claimed_until,claim_token,attempts,deferrals}'),
  ('ledger.payment_accounts', '{id}',
    '{id,provider,mode,key_version,credential_version,buyer_fields,fingerprint,version,'
    'created_at,disabled_at,credential_purged_at}',
    '{tenant_id,credential,updated_at}');
CREATE TRIGGER audit AFTER UPDATE OF state ON ledger.payments
  FOR EACH ROW EXECUTE FUNCTION identity.audit_change();
CREATE TRIGGER audit AFTER INSERT OR UPDATE OF state ON ledger.refunds
  FOR EACH ROW EXECUTE FUNCTION identity.audit_change();
CREATE TRIGGER audit AFTER INSERT OR UPDATE ON ledger.payment_accounts
  FOR EACH ROW EXECUTE FUNCTION identity.audit_change();

-- ---------------------------------------------------------------------------------------------
-- Hand-over of the tables and the functions so far to qr_ledger (0012 does the same for its
-- own). Grants follow at the end of 0012_payments_api.sql.

DO $$
DECLARE
  object record;
BEGIN
  FOR object IN
    SELECT c.oid::regclass AS name FROM pg_catalog.pg_class AS c
    WHERE c.relnamespace = 'ledger'::regnamespace AND c.relkind IN ('r', 'p')
      AND c.relowner <> 'qr_ledger'::regrole
  LOOP
    EXECUTE format('ALTER TABLE %s OWNER TO qr_ledger', object.name);
  END LOOP;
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
