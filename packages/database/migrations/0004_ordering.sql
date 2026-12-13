-- Visits, guest sessions, order rounds, their lines and the outbox.
--
-- Quantity, note length and positive prices mirror ORDER_LIMITS and MIN_UNIT_PRICE_MINOR in
-- @qr/domain; the database is the last line of defence.

CREATE TABLE visits (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  point_id uuid NOT NULL,
  opened_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz CHECK (closed_at >= opened_at),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, point_id) REFERENCES service_points (tenant_id, id)
);
CREATE UNIQUE INDEX visits_one_open ON visits (tenant_id, point_id) WHERE closed_at IS NULL;
CREATE INDEX visits_point ON visits (tenant_id, point_id, opened_at);
ALTER TABLE visits ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON visits USING (tenant_id = current_tenant());

CREATE TABLE guests (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  visit_id uuid NOT NULL,
  -- SHA-256 (hex) of the bearer token handed to the guest.
  token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[a-f0-9]{64}$'),
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, visit_id, id),
  FOREIGN KEY (tenant_id, visit_id) REFERENCES visits (tenant_id, id)
);
ALTER TABLE guests ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON guests USING (tenant_id = current_tenant());

CREATE TABLE rounds (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  visit_id uuid NOT NULL,
  guest_id uuid NOT NULL,
  -- The menu whose prices the round was charged at.
  menu_id uuid NOT NULL,
  request_key uuid NOT NULL,
  fingerprint text NOT NULL,
  -- Resolved settings, settings version and chosen payment method at order time.
  policy jsonb NOT NULL CHECK (jsonb_typeof(policy) = 'object'),
  state text NOT NULL CHECK (state IN ('AWAITING_PAYMENT', 'AWAITING_ROOM_APPROVAL', 'AWAITING_STAFF')),
  total_minor bigint NOT NULL CHECK (total_minor > 0),
  note text NOT NULL CHECK (char_length(note) <= 300),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, guest_id, request_key),
  FOREIGN KEY (tenant_id, visit_id, guest_id) REFERENCES guests (tenant_id, visit_id, id),
  FOREIGN KEY (tenant_id, menu_id) REFERENCES menus (tenant_id, id)
);
CREATE INDEX rounds_visit ON rounds (tenant_id, visit_id, created_at);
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
  FOREIGN KEY (tenant_id, round_id) REFERENCES rounds (tenant_id, id)
);
CREATE INDEX outbox_pending ON outbox (created_at) WHERE processed_at IS NULL;
ALTER TABLE outbox ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON outbox USING (tenant_id = current_tenant());
