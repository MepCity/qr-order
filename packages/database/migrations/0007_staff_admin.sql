-- Staff management (docs/kimlik-ve-yonetim.md, step K4): the member list, invitations and
-- password resets. The rules of 0006_identity.sql hold here too: every object lives in schema
-- identity and is handed over to qr_identity at the end of this file, every function pins its
-- search path and names identity objects with their schema, and no public table is read.
--
-- Tokens: the database generates every invitation and reset token (identity.new_token), keeps
-- only its SHA-256 (identity.token_hash) with the invitation or reset, and puts the raw token
-- into identity.mail_outbox, which only the mail role reads (qr_mailer, through claim_mail). No
-- function a qr_staff connection may call takes a token to store or returns one: a stolen staff
-- connection can make the database mail a token to the address it belongs to, never learn it.
-- A token is single use: using it marks its row under a row lock, so of two concurrent uses
-- exactly one succeeds.
--
-- Lock order: the tenant (identity.lock_tenant), then the invitation row, then the account; a
-- reset locks the account row, then its reset rows (request, confirm and a password change
-- alike). disable_staff_user locks the account, then tenants: an accept never waits for an
-- account row lock, so the two cannot wait on each other.

-- ---------------------------------------------------------------------------------------------
-- Tables

-- An invitation to join one tenant with one role, bound to one address and its inviter. Open:
-- neither accepted nor revoked; usable while open, unexpired (72 hours) and while the inviter is
-- still an active OWNER of the tenant (losing that revokes the inviter's open invitations). A new
-- invitation for the same address revokes the open one. A tenant creates at most 50 an hour and
-- has at most 100 pending (invitations_limit).
CREATE TABLE identity.invitations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants (id),
  email text NOT NULL CHECK (
    email = lower(email) AND char_length(email) BETWEEN 3 AND 254 AND email ~ '^[^@\s]+@[^@\s]+$'
  ),
  -- Mirrors STAFF_ROLES in @qr/domain.
  role text NOT NULL CHECK (role IN ('OWNER', 'MANAGER', 'STAFF')),
  invited_by uuid NOT NULL REFERENCES identity.staff_users (id),
  token_hash bytea NOT NULL UNIQUE CHECK (octet_length(token_hash) = 32),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT now() + interval '72 hours',
  accepted_at timestamptz,
  accepted_by uuid REFERENCES identity.staff_users (id),
  revoked_at timestamptz,
  CHECK (expires_at > created_at AND expires_at <= created_at + interval '72 hours'),
  CHECK ((accepted_at IS NULL) = (accepted_by IS NULL)),
  CHECK (accepted_at IS NULL OR revoked_at IS NULL),
  CHECK (accepted_at >= created_at),
  CHECK (revoked_at >= created_at)
);
CREATE UNIQUE INDEX invitations_open ON identity.invitations (tenant_id, email)
  WHERE accepted_at IS NULL AND revoked_at IS NULL;
CREATE INDEX invitations_tenant ON identity.invitations (tenant_id, created_at);

-- A password reset of one account: usable once, for one hour, while it is the account's only open
-- one. A new request revokes the open one; a completed reset revokes it too.
CREATE TABLE identity.password_resets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES identity.staff_users (id),
  token_hash bytea NOT NULL UNIQUE CHECK (octet_length(token_hash) = 32),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT now() + interval '1 hour',
  used_at timestamptz,
  revoked_at timestamptz,
  CHECK (expires_at > created_at AND expires_at <= created_at + interval '1 hour'),
  CHECK (used_at IS NULL OR revoked_at IS NULL),
  CHECK (used_at >= created_at),
  CHECK (revoked_at >= created_at)
);
CREATE UNIQUE INDEX password_resets_open ON identity.password_resets (user_id)
  WHERE used_at IS NULL AND revoked_at IS NULL;
CREATE INDEX password_resets_user ON identity.password_resets (user_id, created_at);

-- The tenant's trail records every invitation, never its token hash.
INSERT INTO identity.audited_tables (table_name, key_columns, audited, unaudited)
VALUES ('identity.invitations', '{id}',
  '{id,email,role,invited_by,created_at,expires_at,accepted_at,accepted_by,revoked_at}',
  '{tenant_id,token_hash}');
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON identity.invitations
  FOR EACH ROW EXECUTE FUNCTION identity.audit_identity();

-- Mail to deliver: the only place a raw token is kept, until the mail role reports it sent (the
-- token is then erased) or the token expires. A mail of a revoked or used invitation or reset is
-- never handed out. qr_staff can neither read nor write this table.
CREATE TABLE identity.mail_outbox (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN ('INVITATION', 'PASSWORD_RESET')),
  recipient text NOT NULL CHECK (
    recipient = lower(recipient) AND char_length(recipient) BETWEEN 3 AND 254
    AND recipient ~ '^[^@\s]+@[^@\s]+$'
  ),
  token text CHECK (token ~ '^[A-Za-z0-9_-]{43}$'),
  invitation_id uuid REFERENCES identity.invitations (id),
  reset_id uuid REFERENCES identity.password_resets (id),
  created_at timestamptz NOT NULL DEFAULT now(),
  -- When the token stops working: the mail is useless afterwards.
  expires_at timestamptz NOT NULL,
  -- Claiming moves this forward (the retry backoff doubles as the claim's lease).
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 8),
  sent_at timestamptz,
  CHECK ((invitation_id IS NULL) <> (reset_id IS NULL)),
  CHECK ((kind = 'INVITATION') = (invitation_id IS NOT NULL)),
  CHECK (sent_at IS NULL OR token IS NULL)
);
CREATE INDEX mail_outbox_due ON identity.mail_outbox (next_attempt_at)
  WHERE sent_at IS NULL AND token IS NOT NULL;

ALTER TABLE identity.mail_outbox ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY identity_only ON identity.mail_outbox TO qr_identity USING (true) WITH CHECK (true);
ALTER TABLE identity.invitations ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY identity_only ON identity.invitations TO qr_identity USING (true) WITH CHECK (true);
ALTER TABLE identity.password_resets ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY identity_only ON identity.password_resets TO qr_identity
  USING (true) WITH CHECK (true);

-- ---------------------------------------------------------------------------------------------
-- Tokens and mail

-- A fresh 256-bit token, base64url without padding (43 characters). gen_random_uuid draws from
-- the server's strong random source (pg_strong_random) without an extension; three of them give
-- 366 random bits, which SHA-256 folds into 256.
CREATE FUNCTION identity.new_token() RETURNS text
LANGUAGE sql VOLATILE PARALLEL SAFE SET search_path = pg_catalog, pg_temp
AS $$
  SELECT rtrim(translate(encode(sha256(convert_to(
    gen_random_uuid()::text || gen_random_uuid()::text || gen_random_uuid()::text, 'UTF8')),
    'base64'), '+/', '-_'), '=')
$$;

-- The mail role (qr_mailer): up to `batch` due mails with their tokens. Claiming counts an
-- attempt and moves the next attempt 2^attempts minutes ahead (at most 64), so a mail whose
-- delivery fails or whose deliverer dies is handed out again later, at most 8 times. Mails of a
-- revoked, used or expired invitation or reset are skipped. `only_recipient` narrows the claim to
-- one address (tests read their own mail without taking anybody else's).
CREATE FUNCTION identity.claim_mail(batch integer, only_recipient text DEFAULT NULL)
RETURNS TABLE (id bigint, kind text, recipient text, token text, attempts integer)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
#variable_conflict use_column
BEGIN
  RETURN QUERY
  WITH due AS (
    SELECT o.id FROM identity.mail_outbox AS o
    LEFT JOIN identity.invitations AS i ON i.id = o.invitation_id
    LEFT JOIN identity.password_resets AS r ON r.id = o.reset_id
    WHERE o.sent_at IS NULL AND o.token IS NOT NULL AND o.next_attempt_at <= now()
      AND o.expires_at > now() AND o.attempts < 8
      AND coalesce(i.accepted_at, i.revoked_at, r.used_at, r.revoked_at) IS NULL
      AND (only_recipient IS NULL OR o.recipient = only_recipient)
    ORDER BY o.id
    LIMIT least(greatest(batch, 1), 100)
    FOR UPDATE OF o SKIP LOCKED
  )
  UPDATE identity.mail_outbox AS o
  SET attempts = o.attempts + 1,
      next_attempt_at = now() + make_interval(mins => least(1 << o.attempts, 64))
  FROM due WHERE o.id = due.id
  RETURNING o.id, o.kind, o.recipient, o.token, o.attempts;
END
$$;

-- Delivered: the token leaves the database for good.
CREATE FUNCTION identity.mail_sent(target bigint) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  UPDATE identity.mail_outbox SET sent_at = now(), token = NULL
  WHERE id = target AND sent_at IS NULL;
  RETURN FOUND;
END
$$;

-- Erases the tokens of mails that can no longer be useful (expired, or their invitation or reset
-- is closed) and deletes rows a day after they were sent or stopped being useful. Returns how many
-- rows were deleted.
CREATE FUNCTION identity.purge_mail() RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  purged integer;
BEGIN
  UPDATE identity.mail_outbox AS o SET token = NULL
  WHERE o.token IS NOT NULL AND (o.expires_at <= now() OR o.attempts >= 8
    OR EXISTS (SELECT 1 FROM identity.invitations AS i WHERE i.id = o.invitation_id
               AND (i.accepted_at IS NOT NULL OR i.revoked_at IS NOT NULL))
    OR EXISTS (SELECT 1 FROM identity.password_resets AS r WHERE r.id = o.reset_id
               AND (r.used_at IS NOT NULL OR r.revoked_at IS NOT NULL)));
  DELETE FROM identity.mail_outbox AS o
  WHERE o.token IS NULL AND coalesce(o.sent_at, o.expires_at) < now() - interval '1 day';
  GET DIAGNOSTICS purged = ROW_COUNT;
  RETURN purged;
END
$$;

-- ---------------------------------------------------------------------------------------------
-- Members (OWNER only: staff.manage)

-- The staff context of an OWNER, or insufficient_privilege.
CREATE FUNCTION identity.staff_manager() RETURNS TABLE (session_id uuid, user_id uuid,
  tenant_id uuid)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  ctx record;
BEGIN
  SELECT * INTO ctx FROM identity.staff_context() AS c;
  IF NOT FOUND OR NOT identity.permits(ctx.role, 'staff.manage') THEN
    RAISE EXCEPTION 'managing staff needs an owner' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN QUERY SELECT ctx.session_id, ctx.user_id, ctx.tenant_id;
END
$$;

-- The active members of the tenant, or one of them. `last_seen_at`: the latest activity of the
-- member's sessions that have this tenant selected, so nothing about other tenants shows.
CREATE FUNCTION identity.list_members(target uuid DEFAULT NULL)
RETURNS TABLE (user_id uuid, email text, display_name text, role text, version integer,
  joined_at timestamptz, disabled boolean, last_seen_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT u.id, u.email, u.display_name, m.role, m.version, m.created_at,
         u.disabled_at IS NOT NULL,
         (SELECT max(s.last_seen_at) FROM identity.staff_sessions AS s
          WHERE s.user_id = u.id AND s.tenant_id = c.tenant_id)
  FROM identity.staff_manager() AS c
  JOIN identity.memberships AS m ON m.tenant_id = c.tenant_id AND m.revoked_at IS NULL
  JOIN identity.staff_users AS u ON u.id = m.user_id
  WHERE target IS NULL OR m.user_id = target
  ORDER BY u.email, u.id
$$;

-- An OWNER who stops being one (demoted, revoked) loses the invitations it issued in that
-- tenant; a disabled account loses all of its own. They can never become usable again. A definer:
-- disable_staff_user runs as qr_platform, which the invitations' policy does not admit.
CREATE FUNCTION identity.owner_left() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF TG_TABLE_NAME = 'memberships' THEN
    UPDATE identity.invitations AS i SET revoked_at = greatest(now(), i.created_at)
    WHERE i.tenant_id = NEW.tenant_id AND i.invited_by = NEW.user_id
      AND i.accepted_at IS NULL AND i.revoked_at IS NULL;
  ELSE
    UPDATE identity.invitations AS i SET revoked_at = greatest(now(), i.created_at)
    WHERE i.invited_by = NEW.id AND i.accepted_at IS NULL AND i.revoked_at IS NULL;
  END IF;
  RETURN NULL;
END
$$;
CREATE TRIGGER owner_left AFTER UPDATE ON identity.memberships
  FOR EACH ROW WHEN (OLD.role = 'OWNER' AND OLD.revoked_at IS NULL
    AND (NEW.role <> 'OWNER' OR NEW.revoked_at IS NOT NULL))
  EXECUTE FUNCTION identity.owner_left();
CREATE TRIGGER owner_left AFTER UPDATE OF disabled_at ON identity.staff_users
  FOR EACH ROW WHEN (OLD.disabled_at IS NULL AND NEW.disabled_at IS NOT NULL)
  EXECUTE FUNCTION identity.owner_left();

-- A new password (changed or reset) closes the account's open resets: a reset mail still in a
-- mailbox no longer works once the password moved on.
CREATE FUNCTION identity.password_moved_on() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  UPDATE identity.password_resets AS r SET revoked_at = greatest(now(), r.created_at)
  WHERE r.user_id = NEW.id AND r.used_at IS NULL AND r.revoked_at IS NULL;
  RETURN NULL;
END
$$;
CREATE TRIGGER password_moved_on AFTER UPDATE OF password_changed_at ON identity.staff_users
  FOR EACH ROW WHEN (NEW.password_changed_at IS DISTINCT FROM OLD.password_changed_at)
  EXECUTE FUNCTION identity.password_moved_on();

-- ---------------------------------------------------------------------------------------------
-- Invitations

-- Whether `invitation` may still be accepted: open, unexpired, its inviter still an active OWNER.
CREATE FUNCTION identity.invitation_usable(invitation identity.invitations) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp
AS $$
  SELECT invitation.accepted_at IS NULL AND invitation.revoked_at IS NULL
     AND invitation.expires_at > now()
     AND EXISTS (
       SELECT 1 FROM identity.memberships AS m
       JOIN identity.staff_users AS u ON u.id = m.user_id AND u.disabled_at IS NULL
       WHERE m.tenant_id = invitation.tenant_id AND m.user_id = invitation.invited_by
         AND m.role = 'OWNER' AND m.revoked_at IS NULL)
$$;

-- Invites `invitee` with `invited_role`: revokes the address's open invitation to the tenant,
-- stores the new token's hash and queues the mail with the token. An address that is already an
-- active member is refused (invitations_member); whether it has an account elsewhere is never
-- told. At most 50 invitations an hour and 100 pending per tenant (invitations_limit).
CREATE FUNCTION identity.create_invitation(invitee text, invited_role text)
RETURNS TABLE (id uuid, email text, role text, invited_by uuid, created_at timestamptz,
  expires_at timestamptz, accepted_at timestamptz, revoked_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
#variable_conflict use_variable
DECLARE
  ctx record;
  address text := lower(btrim(invitee));
  secret text := identity.new_token();
  created identity.invitations%ROWTYPE;
BEGIN
  SELECT * INTO ctx FROM identity.staff_manager() AS c;
  PERFORM identity.lock_tenant(ctx.tenant_id);
  IF EXISTS (
    SELECT 1 FROM identity.memberships AS m JOIN identity.staff_users AS u ON u.id = m.user_id
    WHERE m.tenant_id = ctx.tenant_id AND m.revoked_at IS NULL AND u.email = address
  ) THEN
    RAISE EXCEPTION 'already a member'
      USING ERRCODE = 'unique_violation', CONSTRAINT = 'invitations_member';
  END IF;
  IF (SELECT count(*) FROM identity.invitations AS i
      WHERE i.tenant_id = ctx.tenant_id AND i.created_at > now() - interval '1 hour') >= 50
     OR (SELECT count(*) FROM identity.invitations AS i
         WHERE i.tenant_id = ctx.tenant_id AND i.accepted_at IS NULL AND i.revoked_at IS NULL
           AND i.expires_at > now() AND i.email <> address) >= 100 THEN
    RAISE EXCEPTION 'too many invitations'
      USING ERRCODE = 'program_limit_exceeded', CONSTRAINT = 'invitations_limit';
  END IF;
  UPDATE identity.invitations AS i SET revoked_at = greatest(now(), i.created_at)
  WHERE i.tenant_id = ctx.tenant_id AND i.email = address
    AND i.accepted_at IS NULL AND i.revoked_at IS NULL;
  INSERT INTO identity.invitations AS i (tenant_id, email, role, invited_by, token_hash)
  VALUES (ctx.tenant_id, address, invited_role, ctx.user_id, identity.token_hash(secret))
  RETURNING * INTO created;
  INSERT INTO identity.mail_outbox (kind, recipient, token, invitation_id, expires_at)
  VALUES ('INVITATION', address, secret, created.id, created.expires_at);
  RETURN QUERY SELECT created.id, created.email, created.role, created.invited_by,
    created.created_at, created.expires_at, created.accepted_at, created.revoked_at;
END
$$;

-- The tenant's 200 latest invitations, without tokens.
CREATE FUNCTION identity.list_invitations()
RETURNS TABLE (id uuid, email text, role text, invited_by uuid, created_at timestamptz,
  expires_at timestamptz, accepted_at timestamptz, revoked_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT i.id, i.email, i.role, i.invited_by, i.created_at, i.expires_at, i.accepted_at,
         i.revoked_at
  FROM identity.staff_manager() AS c
  JOIN identity.invitations AS i ON i.tenant_id = c.tenant_id
  ORDER BY i.created_at DESC, i.id
  LIMIT 200
$$;

-- One invitation of the tenant by id, however old, without its token: what an idempotent replay
-- of create_invitation answers with (list_invitations stops at the 200 latest). No row: none such
-- in the tenant.
CREATE FUNCTION identity.get_invitation(target uuid)
RETURNS TABLE (id uuid, email text, role text, invited_by uuid, created_at timestamptz,
  expires_at timestamptz, accepted_at timestamptz, revoked_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT i.id, i.email, i.role, i.invited_by, i.created_at, i.expires_at, i.accepted_at,
         i.revoked_at
  FROM identity.staff_manager() AS c
  JOIN identity.invitations AS i ON i.tenant_id = c.tenant_id
  WHERE i.id = target
$$;

-- Revokes an open invitation of the tenant (expired ones included). False: none such.
CREATE FUNCTION identity.revoke_invitation(target uuid) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  ctx record;
BEGIN
  SELECT * INTO ctx FROM identity.staff_manager() AS c;
  PERFORM identity.lock_tenant(ctx.tenant_id);
  UPDATE identity.invitations AS i SET revoked_at = greatest(now(), i.created_at)
  WHERE i.id = target AND i.tenant_id = ctx.tenant_id
    AND i.accepted_at IS NULL AND i.revoked_at IS NULL;
  RETURN FOUND;
END
$$;

-- What a usable invitation token stands for, and the cost to derive a new account's key with.
-- `new_account` is false when the address has an account: that account accepts while signed in
-- (join_invitation), never with the token alone. A disabled account, like an unusable token,
-- gives no row. Only the holder of the token learns whether the address has an account.
CREATE FUNCTION identity.invitation_challenge(token text)
RETURNS TABLE (email text, tenant_id uuid, role text, expires_at timestamptz,
  new_account boolean, kdf_log_n integer, kdf_r integer, kdf_p integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT i.email, i.tenant_id, i.role, i.expires_at, u.id IS NULL, k.log_n::integer,
         k.r::integer, k.p::integer
  FROM identity.invitations AS i
  CROSS JOIN identity.kdf_policy AS k
  LEFT JOIN identity.staff_users AS u ON u.email = i.email
  WHERE i.token_hash = identity.token_hash(token) AND identity.invitation_usable(i)
    AND (u.id IS NULL OR u.disabled_at IS NULL)
$$;

-- The usable invitation of `token`, locked after the tenant (the order of every membership
-- change), or no row.
CREATE FUNCTION identity.lock_invitation(token text) RETURNS SETOF identity.invitations
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  candidate identity.invitations%ROWTYPE;
BEGIN
  SELECT * INTO candidate FROM identity.invitations AS i
  WHERE i.token_hash = identity.token_hash(token);
  IF NOT FOUND THEN
    RETURN;
  END IF;
  PERFORM identity.lock_tenant(candidate.tenant_id);
  SELECT * INTO candidate FROM identity.invitations AS i WHERE i.id = candidate.id FOR UPDATE;
  IF identity.invitation_usable(candidate) THEN
    RETURN NEXT candidate;
  END IF;
END
$$;

-- Adds the membership and closes the invitation.
CREATE FUNCTION identity.join_tenant(invitation identity.invitations, joined uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM identity.memberships AS m
             WHERE m.tenant_id = invitation.tenant_id AND m.user_id = joined
               AND m.revoked_at IS NULL) THEN
    RAISE EXCEPTION 'already a member'
      USING ERRCODE = 'unique_violation', CONSTRAINT = 'invitations_member';
  END IF;
  INSERT INTO identity.memberships (tenant_id, user_id, role)
  VALUES (invitation.tenant_id, joined, invitation.role);
  UPDATE identity.invitations AS i SET accepted_at = greatest(now(), i.created_at),
    accepted_by = joined
  WHERE i.id = invitation.id;
  INSERT INTO identity.auth_events (kind, user_id, tenant_id)
  VALUES ('INVITATION_ACCEPTED', joined, invitation.tenant_id);
END
$$;

-- Without a session: a new address takes the invitation with a display name and a key derived
-- with `salt` and the policy cost. An address that has an account is refused
-- (invitations_sign_in_required): its owner signs in and calls join_invitation. No row: the
-- token is not usable (any more). Exactly one of two concurrent uses succeeds.
CREATE FUNCTION identity.accept_invitation(token text, display_name text, salt bytea, key bytea)
RETURNS TABLE (user_id uuid, tenant_id uuid, role text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
#variable_conflict use_variable
DECLARE
  invitation identity.invitations%ROWTYPE;
  policy identity.kdf_policy%ROWTYPE;
  joined uuid;
BEGIN
  SELECT * INTO invitation FROM identity.lock_invitation(token);
  IF invitation.id IS NULL THEN
    RETURN;
  END IF;
  IF EXISTS (SELECT 1 FROM identity.staff_users AS u WHERE u.email = invitation.email) THEN
    RAISE EXCEPTION 'the address has an account: sign in to accept'
      USING ERRCODE = 'unique_violation', CONSTRAINT = 'invitations_sign_in_required';
  END IF;
  IF salt IS NULL OR key IS NULL OR display_name IS NULL THEN
    RAISE EXCEPTION 'a new account needs a name and a password'
      USING ERRCODE = 'not_null_violation', CONSTRAINT = 'invitations_password_required';
  END IF;
  SELECT * INTO policy FROM identity.kdf_policy;
  INSERT INTO identity.staff_users
    (email, display_name, password_salt, password_verifier, kdf_log_n, kdf_r, kdf_p)
  VALUES (invitation.email, btrim(display_name), salt, sha256(key), policy.log_n, policy.r,
    policy.p)
  RETURNING id INTO joined;
  INSERT INTO identity.auth_events (kind, user_id, tenant_id)
  VALUES ('USER_CREATED', joined, invitation.tenant_id);
  PERFORM identity.join_tenant(invitation, joined);
  RETURN QUERY SELECT joined, invitation.tenant_id, invitation.role;
END
$$;

-- In a staff session: the signed-in account takes an invitation addressed to it. Any other
-- account, like an unusable token, gets no row (the same answer, so a session learns nothing
-- about invitations to other addresses). The password is never touched.
CREATE FUNCTION identity.join_invitation(token text) RETURNS TABLE (tenant_id uuid, role text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
#variable_conflict use_variable
DECLARE
  ctx record;
  address text;
  invitation identity.invitations%ROWTYPE;
BEGIN
  SELECT * INTO ctx FROM identity.staff_context() AS c;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'joining needs a session' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT u.email INTO address FROM identity.staff_users AS u WHERE u.id = ctx.user_id;
  SELECT * INTO invitation FROM identity.lock_invitation(token);
  IF invitation.id IS NULL OR invitation.email <> address THEN
    RETURN;
  END IF;
  PERFORM identity.join_tenant(invitation, ctx.user_id);
  RETURN QUERY SELECT invitation.tenant_id, invitation.role;
END
$$;

-- ---------------------------------------------------------------------------------------------
-- Password reset (unauthenticated)

-- Step 1: for the active account of `email`, if there is one and it asked for fewer than three
-- in the last hour, a new reset replaces the open one and its token is queued for mail. Returns
-- nothing either way: the caller cannot tell whether the address has an account.
CREATE FUNCTION identity.request_password_reset(email text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  account identity.staff_users%ROWTYPE;
  secret text := identity.new_token();
  created identity.password_resets%ROWTYPE;
BEGIN
  SELECT * INTO account FROM identity.staff_users AS u
  WHERE u.email = lower(btrim(request_password_reset.email)) AND u.disabled_at IS NULL
  FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  IF (SELECT count(*) FROM identity.password_resets AS r
      WHERE r.user_id = account.id AND r.created_at > now() - interval '1 hour') >= 3 THEN
    RETURN;
  END IF;
  UPDATE identity.password_resets AS r SET revoked_at = greatest(now(), r.created_at)
  WHERE r.user_id = account.id AND r.used_at IS NULL AND r.revoked_at IS NULL;
  INSERT INTO identity.password_resets (user_id, token_hash)
  VALUES (account.id, identity.token_hash(secret))
  RETURNING * INTO created;
  INSERT INTO identity.mail_outbox (kind, recipient, token, reset_id, expires_at)
  VALUES ('PASSWORD_RESET', account.email, secret, created.id, created.expires_at);
  INSERT INTO identity.auth_events (kind, user_id) VALUES ('PASSWORD_RESET_REQUESTED', account.id);
END
$$;

-- Whether `reset` may still be used: open, unexpired, its account active.
CREATE FUNCTION identity.reset_usable(reset identity.password_resets) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp
AS $$
  SELECT reset.used_at IS NULL AND reset.revoked_at IS NULL AND reset.expires_at > now()
     AND EXISTS (SELECT 1 FROM identity.staff_users AS u
                 WHERE u.id = reset.user_id AND u.disabled_at IS NULL)
$$;

-- Step 2: the address (for the password policy) and the cost to derive the new key with.
CREATE FUNCTION identity.password_reset_challenge(token text)
RETURNS TABLE (email text, kdf_log_n integer, kdf_r integer, kdf_p integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT u.email, k.log_n::integer, k.r::integer, k.p::integer
  FROM identity.password_resets AS pr
  JOIN identity.staff_users AS u ON u.id = pr.user_id
  CROSS JOIN identity.kdf_policy AS k
  WHERE pr.token_hash = identity.token_hash(token) AND identity.reset_usable(pr)
$$;

-- Step 3: uses the token. Locks the account first, then the reset (the order of a request and a
-- password change), stores the new verifier with the policy cost, ends every session of the
-- account; its other resets close with the password change (password_moved_on). False: the token
-- is not usable (any more).
CREATE FUNCTION identity.confirm_password_reset(token text, salt bytea, key bytea)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  reset identity.password_resets%ROWTYPE;
  policy identity.kdf_policy%ROWTYPE;
BEGIN
  IF identity.token_hash(token) IS NULL OR salt IS NULL OR key IS NULL THEN
    RETURN false;
  END IF;
  SELECT * INTO reset FROM identity.password_resets AS r
  WHERE r.token_hash = identity.token_hash(token);
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  PERFORM 1 FROM identity.staff_users AS u WHERE u.id = reset.user_id FOR NO KEY UPDATE;
  SELECT * INTO reset FROM identity.password_resets AS r WHERE r.id = reset.id FOR UPDATE;
  IF NOT identity.reset_usable(reset) THEN
    RETURN false;
  END IF;
  UPDATE identity.password_resets AS r SET used_at = greatest(now(), r.created_at)
  WHERE r.id = reset.id;
  SELECT * INTO policy FROM identity.kdf_policy;
  UPDATE identity.staff_users
  SET password_salt = salt, password_verifier = sha256(key), kdf_log_n = policy.log_n,
      kdf_r = policy.r, kdf_p = policy.p, password_changed_at = now()
  WHERE id = reset.user_id;
  UPDATE identity.staff_sessions SET revoked_at = now()
  WHERE user_id = reset.user_id AND revoked_at IS NULL;
  INSERT INTO identity.auth_events (kind, user_id) VALUES ('PASSWORD_RESET', reset.user_id);
  RETURN true;
END
$$;

-- ---------------------------------------------------------------------------------------------
-- Hand-over, as at the end of 0006_identity.sql.

DO $$
DECLARE
  object record;
BEGIN
  FOR object IN
    SELECT c.oid::regclass AS name FROM pg_catalog.pg_class AS c
    WHERE c.relnamespace = 'identity'::regnamespace AND c.relkind IN ('r', 'p')
      AND c.relowner <> 'qr_identity'::regrole
  LOOP
    EXECUTE format('ALTER TABLE %s OWNER TO qr_identity', object.name);
  END LOOP;
  FOR object IN
    SELECT p.oid::regprocedure AS name FROM pg_catalog.pg_proc AS p
    WHERE p.pronamespace = 'identity'::regnamespace AND p.proowner <> 'qr_identity'::regrole
  LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO qr_identity', object.name);
  END LOOP;
END
$$;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA identity FROM PUBLIC;
REVOKE ALL ON ALL TABLES IN SCHEMA identity FROM PUBLIC;

-- qr_staff: none of these takes a token to store or returns one.
GRANT EXECUTE ON FUNCTION identity.list_members(uuid), identity.create_invitation(text, text),
  identity.list_invitations(), identity.get_invitation(uuid), identity.revoke_invitation(uuid),
  identity.invitation_challenge(text), identity.accept_invitation(text, text, bytea, bytea),
  identity.join_invitation(text), identity.request_password_reset(text),
  identity.password_reset_challenge(text), identity.confirm_password_reset(text, bytea, bytea)
  TO qr_staff;
-- qr_mailer (provisioning): the outbox through these three, nothing else in the database.
GRANT USAGE ON SCHEMA identity TO qr_mailer;
GRANT EXECUTE ON FUNCTION identity.claim_mail(integer, text), identity.mail_sent(bigint),
  identity.purge_mail() TO qr_mailer;
