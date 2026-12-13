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
  mode text NOT NULL DEFAULT 'STAFF' CHECK (mode IN ('AUTO', 'STAFF', 'STAY')),
  -- Mirrors IDLE_MINUTES in @qr/domain.
  idle_minutes integer CHECK (idle_minutes BETWEEN 5 AND 1440),
  opened_at timestamptz NOT NULL DEFAULT now(),
  last_activity_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz,
  PRIMARY KEY (tenant_id, id),
  -- Lets a round prove that it was ordered at its visit's point.
  UNIQUE (tenant_id, id, point_id),
  CHECK ((mode = 'AUTO') = (idle_minutes IS NOT NULL)),
  CHECK (last_activity_at >= opened_at),
  CHECK (closed_at >= last_activity_at),
  FOREIGN KEY (tenant_id, point_id) REFERENCES service_points (tenant_id, id)
);
CREATE UNIQUE INDEX visits_one_open ON visits (tenant_id, point_id) WHERE closed_at IS NULL;
CREATE INDEX visits_point ON visits (tenant_id, point_id, opened_at);
-- The cleanup job scans open AUTO visits of every tenant by age.
CREATE INDEX visits_idle ON visits (last_activity_at) WHERE closed_at IS NULL AND mode = 'AUTO';
ALTER TABLE visits ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON visits USING (tenant_id = current_tenant());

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
CREATE POLICY tenant_scope ON guests USING (tenant_id = current_tenant());

-- A round keeps everything needed to explain it later without the live configuration: where it
-- was ordered (branch, area, point and its label at that time), which menu priced it, the
-- currency, the payment method and the resolved settings actually applied with their version.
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
  -- The branch currency at order time. Mirrors CURRENCIES in @qr/domain.
  currency text NOT NULL CHECK (currency IN ('TRY', 'EUR', 'USD', 'GBP')),
  request_key uuid NOT NULL,
  fingerprint text NOT NULL,
  payment_method text NOT NULL
    CHECK (payment_method IN ('ONLINE', 'PAY_LATER', 'ROOM_CHARGE', 'ON_DELIVERY')),
  settings_version text NOT NULL CHECK (settings_version ~ '^[a-f0-9]{32}$'),
  -- ResolvedSettings (@qr/domain) as applied to this round.
  settings jsonb NOT NULL CHECK (jsonb_typeof(settings) = 'object'),
  state text NOT NULL CHECK (state IN ('AWAITING_PAYMENT', 'AWAITING_ROOM_APPROVAL', 'AWAITING_STAFF')),
  total_minor bigint NOT NULL CHECK (total_minor > 0),
  note text NOT NULL CHECK (char_length(note) <= 300),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, guest_id, request_key),
  FOREIGN KEY (tenant_id, visit_id, guest_id) REFERENCES guests (tenant_id, visit_id, id),
  FOREIGN KEY (tenant_id, visit_id, point_id) REFERENCES visits (tenant_id, id, point_id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES branches (tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id, area_id) REFERENCES areas (tenant_id, branch_id, id),
  FOREIGN KEY (tenant_id, menu_id) REFERENCES menus (tenant_id, id)
);
CREATE INDEX rounds_visit ON rounds (tenant_id, visit_id, created_at);
CREATE INDEX rounds_point ON rounds (tenant_id, point_id, created_at);
CREATE INDEX rounds_branch ON rounds (tenant_id, branch_id, created_at);
CREATE INDEX rounds_menu ON rounds (tenant_id, menu_id);
ALTER TABLE rounds ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON rounds USING (tenant_id = current_tenant());

-- Each line keeps what was sold: the name in the branch default locale, unit price and tax rate.
CREATE TABLE lines (
  tenant_id uuid NOT NULL,
  round_id uuid NOT NULL,
  position integer NOT NULL CHECK (position >= 0),
  product_id text NOT NULL,
  name text NOT NULL CHECK (btrim(name) <> ''),
  unit_minor integer NOT NULL CHECK (unit_minor > 0),
  tax_rate_bp integer NOT NULL CHECK (tax_rate_bp BETWEEN 0 AND 10000),
  quantity integer NOT NULL CHECK (quantity BETWEEN 1 AND 20),
  note text NOT NULL CHECK (char_length(note) <= 300),
  PRIMARY KEY (tenant_id, round_id, position),
  FOREIGN KEY (tenant_id, round_id) REFERENCES rounds (tenant_id, id),
  FOREIGN KEY (tenant_id, product_id) REFERENCES products (tenant_id, id)
);
CREATE INDEX lines_product ON lines (tenant_id, product_id);
ALTER TABLE lines ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON lines USING (tenant_id = current_tenant());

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
  PRIMARY KEY (tenant_id, id),
  -- One event of each type per round, however often the order request is retried.
  UNIQUE (tenant_id, round_id, event_type),
  -- Round events always name their round, and their payload names the same one.
  CHECK (
    event_type NOT LIKE 'ROUND\_%'
    OR (round_id IS NOT NULL AND (payload ->> 'roundId') IS NOT DISTINCT FROM round_id::text)
  ),
  FOREIGN KEY (tenant_id, round_id) REFERENCES rounds (tenant_id, id)
);
CREATE INDEX outbox_pending ON outbox (created_at) WHERE processed_at IS NULL;
ALTER TABLE outbox ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON outbox USING (tenant_id = current_tenant());
