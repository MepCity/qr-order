import type { PoolClient } from 'pg';
import type { StaffRole } from '@qr/domain';
import { notFound } from '../errors.js';
import { parse } from '../requests.js';
import { beginCreate, parseIdempotencyKey } from './idempotency.js';
import { requireMail } from './mailer.js';
import { parseIfMatch } from './preconditions.js';
import type { StaffDatabase } from './staff-database.js';
import { requirePermission } from './staff-errors.js';
import { invitationBody, roleBody } from './staff-requests.js';
import { parseUuid } from './validation.js';

export interface MemberDto {
  readonly userId: string;
  readonly email: string;
  readonly displayName: string;
  readonly role: StaffRole;
  /** DISABLED: the platform disabled the account; only platform tooling changes that. */
  readonly state: 'ACTIVE' | 'DISABLED';
  readonly joinedAt: string;
  /** Latest activity of the member's sessions in this tenant, if any. */
  readonly lastSeenAt: string | null;
  readonly version: number;
}

export type InvitationState = 'PENDING' | 'ACCEPTED' | 'REVOKED' | 'EXPIRED';

export interface InvitationDto {
  readonly id: string;
  readonly email: string;
  readonly role: StaffRole;
  readonly invitedBy: string;
  readonly state: InvitationState;
  readonly createdAt: string;
  readonly expiresAt: string;
  readonly acceptedAt: string | null;
  readonly revokedAt: string | null;
}

interface MemberRow {
  user_id: string;
  email: string;
  display_name: string;
  role: StaffRole;
  version: number;
  joined_at: Date;
  disabled: boolean;
  last_seen_at: Date | null;
}

interface InvitationRow {
  id: string;
  email: string;
  role: StaffRole;
  invited_by: string;
  created_at: Date;
  expires_at: Date;
  accepted_at: Date | null;
  revoked_at: Date | null;
}

const toMember = (r: MemberRow): MemberDto => ({
  userId: r.user_id,
  email: r.email,
  displayName: r.display_name,
  role: r.role,
  state: r.disabled ? 'DISABLED' : 'ACTIVE',
  joinedAt: r.joined_at.toISOString(),
  lastSeenAt: r.last_seen_at?.toISOString() ?? null,
  version: r.version,
});

function stateOf(r: InvitationRow, now: number): InvitationState {
  if (r.accepted_at) return 'ACCEPTED';
  if (r.revoked_at) return 'REVOKED';
  return r.expires_at.getTime() <= now ? 'EXPIRED' : 'PENDING';
}

const toInvitation = (r: InvitationRow, now: number): InvitationDto => ({
  id: r.id,
  email: r.email,
  role: r.role,
  invitedBy: r.invited_by,
  state: stateOf(r, now),
  createdAt: r.created_at.toISOString(),
  expiresAt: r.expires_at.toISOString(),
  acceptedAt: r.accepted_at?.toISOString() ?? null,
  revokedAt: r.revoked_at?.toISOString() ?? null,
});

/**
 * /v1/admin/staff and /v1/admin/invitations: the tenant's members and invitations, OWNER only
 * (staff.manage). Every rule lives in the identity functions (0006/0007), which check the role
 * again; this class parses, calls and shapes. A tenant OWNER cannot disable an account: accounts
 * are platform-wide, so that stays platform tooling (identity.disable_staff_user).
 */
export class StaffService {
  constructor(
    private readonly db: StaffDatabase,
    private readonly mail: 'log' | 'disabled',
  ) {}

  members(token: string | undefined, correlation?: string): Promise<{ items: MemberDto[] }> {
    return this.db.withStaff(token, correlation, async (db, context) => {
      requirePermission(context, 'staff.manage');
      const { rows } = await db.query<MemberRow>('SELECT * FROM identity.list_members()');
      return { items: rows.map(toMember) };
    });
  }

  member(token: string | undefined, rawId: string, correlation?: string): Promise<MemberDto> {
    return this.db.withStaff(token, correlation, async (db, context) => {
      requirePermission(context, 'staff.manage');
      return readMember(db, parseUuid(rawId));
    });
  }

  /** Changes a member's role; If-Match names the membership version. */
  setRole(
    token: string | undefined,
    rawId: string,
    ifMatch: string | undefined,
    raw: unknown,
    correlation?: string,
  ): Promise<MemberDto> {
    return this.db.withStaff(token, correlation, async (db, context) => {
      requirePermission(context, 'staff.manage');
      const id = parseUuid(rawId);
      const version = parseIfMatch(ifMatch);
      const { role } = parse(roleBody, raw);
      const { rows } = await db.query<{ ok: boolean }>(
        'SELECT identity.set_member_role($1, $2, $3) AS ok',
        [id, role, version],
      );
      if (rows[0]?.ok !== true) throw notFound('NOT_FOUND');
      return readMember(db, id);
    });
  }

  /** Ends a member's membership for good (a later invitation makes a new one). */
  revoke(
    token: string | undefined,
    rawId: string,
    ifMatch: string | undefined,
    correlation?: string,
  ): Promise<void> {
    return this.db.withStaff(token, correlation, async (db, context) => {
      requirePermission(context, 'staff.manage');
      const id = parseUuid(rawId);
      const version = parseIfMatch(ifMatch);
      const { rows } = await db.query<{ ok: boolean }>(
        'SELECT identity.revoke_member($1, $2) AS ok',
        [id, version],
      );
      if (rows[0]?.ok !== true) throw notFound('NOT_FOUND');
    });
  }

  invitations(
    token: string | undefined,
    correlation?: string,
  ): Promise<{ items: InvitationDto[] }> {
    return this.db.withStaff(token, correlation, async (db, context) => {
      requirePermission(context, 'staff.manage');
      const { rows } = await db.query<InvitationRow>('SELECT * FROM identity.list_invitations()');
      const now = Date.now();
      return { items: rows.map((r) => toInvitation(r, now)) };
    });
  }

  /**
   * Creates the invitation. The database generates its token and queues the mail; neither this
   * process nor the response ever sees the token.
   */
  invite(token: string | undefined, raw: unknown, rawKey?: string, correlation?: string) {
    return this.db.withStaff(token, correlation, async (db, context) => {
      requirePermission(context, 'staff.manage');
      const tenantId = context.tenantId;
      if (tenantId === null) throw notFound('NOT_FOUND');
      const { email, role } = parse(invitationBody, raw);
      const key = parseIdempotencyKey(rawKey);
      const request = await beginCreate(db, tenantId, 'invitations', key, {
        params: {},
        body: { email, role },
      });
      if (request.replay !== undefined) {
        // By id, not through list_invitations: that one stops at the 200 latest.
        const { rows } = await db.query<InvitationRow>(
          'SELECT * FROM identity.get_invitation($1)',
          [request.replay],
        );
        const replayed = rows[0];
        if (!replayed) throw notFound('NOT_FOUND');
        return toInvitation(replayed, Date.now());
      }
      requireMail(this.mail);
      const { rows } = await db.query<InvitationRow>(
        'SELECT * FROM identity.create_invitation($1, $2)',
        [email, role],
      );
      const invitation = rows[0];
      if (!invitation) throw new Error('create_invitation returned no row');
      await request.record(invitation.id);
      return toInvitation(invitation, Date.now());
    });
  }

  revokeInvitation(token: string | undefined, rawId: string, correlation?: string) {
    return this.db.withStaff(token, correlation, async (db, context) => {
      requirePermission(context, 'staff.manage');
      const { rows } = await db.query<{ ok: boolean }>(
        'SELECT identity.revoke_invitation($1) AS ok',
        [parseUuid(rawId)],
      );
      if (rows[0]?.ok !== true) throw notFound('NOT_FOUND');
    });
  }
}

async function readMember(db: PoolClient, userId: string): Promise<MemberDto> {
  const { rows } = await db.query<MemberRow>('SELECT * FROM identity.list_members($1)', [userId]);
  const row = rows[0];
  if (!row) throw notFound('NOT_FOUND');
  return toMember(row);
}
