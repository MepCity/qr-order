import type { IncomingMessage } from 'node:http';
import type { PoolClient } from 'pg';
import { generateStaffToken, isStaffKdf, newStaffSalt, type StaffKdf } from '@qr/database';
import { passwordProblem, permissionsOf, type StaffAction, type StaffRole } from '@qr/domain';
import { ApiError, forbidden, notFound, unauthorized } from '../errors.js';
import type { LogSink } from '../logging.js';
import { parse } from '../requests.js';
import type { AdminLimits } from './admin-limits.js';
import { loginBody, passwordBody, sessionId, tenantBody } from './admin-requests.js';
import type { Derivations } from './derivations.js';
import type { StaffDatabase } from './staff-database.js';

export interface Me {
  readonly user: { readonly id: string; readonly email: string; readonly displayName: string };
  readonly memberships: readonly {
    readonly tenantId: string;
    readonly name: string;
    readonly role: StaffRole;
  }[];
  /** The selected tenant; null until one is chosen when the user belongs to several. */
  readonly tenant: { readonly id: string; readonly name: string } | null;
  readonly role: StaffRole | null;
  readonly permissions: readonly StaffAction[];
}

export interface StaffSession {
  readonly id: string;
  readonly tenantId: string | null;
  readonly createdAt: string;
  readonly lastSeenAt: string;
  readonly expiresAt: string;
  readonly current: boolean;
}

export interface ChallengeRow {
  salt: Buffer;
  kdf_log_n: number;
  kdf_r: number;
  kdf_p: number;
}

interface PasswordChallengeRow extends ChallengeRow {
  next_log_n: number;
  next_r: number;
  next_p: number;
}

const statusOf = (error: unknown) =>
  error instanceof ApiError ? error.status : (error as { code?: unknown }).code;

const kdfOf = (row: ChallengeRow): StaffKdf => ({
  logN: row.kdf_log_n,
  r: row.kdf_r,
  p: row.kdf_p,
});

/** The salt and cost a challenge returned; a cost outside what the API runs is a server fault. */
export function usableKdf(row: ChallengeRow, log: LogSink): StaffKdf {
  const kdf = kdfOf(row);
  if (isStaffKdf(kdf)) return kdf;
  log({ level: 'error', event: 'staff_kdf_unsupported' });
  throw new Error('stored scrypt parameters unsupported');
}

/**
 * Staff authentication. The database holds every verifier, decides every comparison
 * (identity.login_verify, change_staff_password, rehash_staff_password) and sets every cost
 * (identity.kdf_policy): this class only derives keys, bounded by the limits and the derivation
 * queue, and turns results into responses. Every login failure is the same 401 LOGIN_FAILED after
 * the same work: login_challenge answers an unknown or disabled address with a decoy salt and the
 * policy cost, which the caller cannot choose.
 */
export class AdminAuth {
  constructor(
    private readonly db: StaffDatabase,
    private readonly limits: AdminLimits,
    private readonly derivations: Derivations,
    private readonly log: LogSink,
  ) {}

  /**
   * Returns the new session token (for the cookie) and the profile behind it. `client` is the
   * caller's address key (AdminLimits.client).
   */
  async login(
    raw: unknown,
    client: string,
    correlation?: string,
  ): Promise<{ token: string; me: Me }> {
    const { email, password } = parse(loginBody, raw);
    await this.limits.login(email, client);
    const [challenge] = await this.db.anonymous<ChallengeRow>(
      'SELECT * FROM identity.login_challenge($1)',
      [email],
    );
    if (!challenge) throw new Error('login_challenge returned no row');
    const key = await this.derivations.run(
      password,
      challenge.salt,
      usableKdf(challenge, this.log),
    );
    const token = generateStaffToken();
    const [opened] = await this.db.anonymous<{ session_id: string; rehash: boolean }>(
      'SELECT * FROM identity.login_verify($1, $2, $3)',
      [email, key, token],
    );
    if (!opened) throw unauthorized('LOGIN_FAILED');
    if (opened.rehash) await this.rehash(token, password, key, correlation);
    return { token, me: await this.db.withStaff(token, correlation, (db) => profile(db)) };
  }

  /**
   * The account was hashed with an older cost: derive again with a fresh salt and the policy
   * cost. A failure here never fails the login; the next login tries again.
   */
  private async rehash(token: string, password: string, current: Buffer, correlation?: string) {
    try {
      const kdf = await this.db.withStaff(token, correlation, async (db) => {
        const { rows } = await db.query<ChallengeRow>(
          'SELECT next_log_n AS kdf_log_n, next_r AS kdf_r, next_p AS kdf_p, salt ' +
            'FROM identity.staff_password_challenge()',
        );
        const row = rows[0];
        if (!row) throw unauthorized('SESSION_INVALID');
        return usableKdf(row, this.log);
      });
      const salt = newStaffSalt();
      const next = await this.derivations.run(password, salt, kdf);
      await this.db.withStaff(token, correlation, (db) =>
        db.query('SELECT identity.rehash_staff_password($1, $2, $3)', [current, salt, next]),
      );
    } catch (error) {
      this.log({ level: 'error', event: 'staff_rehash_failed', status: statusOf(error) });
    }
  }

  /** The rate-limit key of the caller's address. */
  clientOf(req: IncomingMessage): string {
    return this.limits.client(req);
  }

  /** Ends the session; true if there was a live one. */
  logout(token: string | undefined, correlation?: string): Promise<boolean> {
    return this.db.withStaff(token, correlation, async (db) => {
      const { rows } = await db.query<{ ok: boolean }>('SELECT identity.end_staff_session() AS ok');
      return rows[0]?.ok === true;
    });
  }

  me(token: string | undefined, correlation?: string): Promise<Me> {
    return this.db.withStaff(token, correlation, (db) => profile(db));
  }

  switchTenant(token: string | undefined, raw: unknown, correlation?: string): Promise<Me> {
    const { tenantId } = parse(tenantBody, raw);
    return this.db.withStaff(token, correlation, async (db) => {
      const { rows } = await db.query('SELECT * FROM identity.switch_staff_tenant($1)', [tenantId]);
      // Not a member and no such tenant look the same.
      if (rows.length !== 1) throw notFound('NOT_FOUND');
      return profile(db);
    });
  }

  sessions(token: string | undefined, correlation?: string): Promise<StaffSession[]> {
    return this.db.withStaff(token, correlation, async (db) => {
      const { rows } = await db.query<{
        id: string;
        tenant_id: string | null;
        created_at: Date;
        last_seen_at: Date;
        expires_at: Date;
        current: boolean;
      }>('SELECT * FROM identity.list_staff_sessions()');
      return rows.map((r) => ({
        id: r.id,
        tenantId: r.tenant_id,
        createdAt: r.created_at.toISOString(),
        lastSeenAt: r.last_seen_at.toISOString(),
        expiresAt: r.expires_at.toISOString(),
        current: r.current,
      }));
    });
  }

  /** Ends one of the user's own live sessions (the current one included). */
  revokeSession(token: string | undefined, id: string, correlation?: string): Promise<void> {
    const target = sessionId.safeParse(id);
    if (!target.success) throw notFound('NOT_FOUND');
    return this.db.withStaff(token, correlation, async (db) => {
      const { rows } = await db.query<{ ok: boolean }>(
        'SELECT identity.revoke_staff_session($1) AS ok',
        [target.data],
      );
      if (rows[0]?.ok !== true) throw notFound('NOT_FOUND');
    });
  }

  /** Ends every other session of the user; returns how many were live. */
  revokeOtherSessions(token: string | undefined, correlation?: string): Promise<number> {
    return this.db.withStaff(token, correlation, async (db) => {
      const { rows } = await db.query<{ n: number }>(
        'SELECT identity.revoke_other_staff_sessions() AS n',
      );
      return rows[0]?.n ?? 0;
    });
  }

  /**
   * Checks the policy first (no derivation for a weak password), then derives the current key
   * with the user's stored salt and cost and the new one with a fresh salt and the policy cost. The database compares, stores and ends every other session of the user.
   */
  async changePassword(
    token: string | undefined,
    raw: unknown,
    client: string,
    correlation?: string,
  ) {
    const { currentPassword, newPassword } = parse(passwordBody, raw);
    // Who the user is decides the per-account limit and the policy's e-mail rule; a separate
    // short transaction so no connection is held across the derivations.
    const me = await this.me(token, correlation);
    this.limits.user(me.user.id, client);
    const problem = passwordProblem(newPassword, me.user.email);
    if (problem) throw new ApiError(422, 'WEAK_PASSWORD', { reason: problem });
    const [challenge] = await this.db.withStaff(
      token,
      correlation,
      async (db) =>
        (await db.query<PasswordChallengeRow>('SELECT * FROM identity.staff_password_challenge()'))
          .rows,
    );
    if (!challenge) throw unauthorized('SESSION_INVALID');
    const current = await this.derivations.run(
      currentPassword,
      challenge.salt,
      usableKdf(challenge, this.log),
    );
    const salt = newStaffSalt();
    const next = await this.derivations.run(
      newPassword,
      salt,
      usableKdf(
        {
          salt: challenge.salt,
          kdf_log_n: challenge.next_log_n,
          kdf_r: challenge.next_r,
          kdf_p: challenge.next_p,
        },
        this.log,
      ),
    );
    const changed = await this.db.withStaff(token, correlation, async (db) => {
      const { rows } = await db.query<{ ok: boolean }>(
        'SELECT identity.change_staff_password($1, $2, $3) AS ok',
        [current, salt, next],
      );
      return rows[0]?.ok === true;
    });
    if (!changed) throw forbidden('PASSWORD_INCORRECT');
  }
}

/** GET /v1/admin/auth/me, read in the caller's staff transaction. */
async function profile(db: PoolClient): Promise<Me> {
  const user = (
    await db.query<{
      user_id: string;
      email: string;
      display_name: string;
      tenant_id: string | null;
      role: StaffRole | null;
    }>('SELECT * FROM identity.staff_profile()')
  ).rows[0];
  if (!user) throw unauthorized('SESSION_INVALID');
  // Tenant names through public.tenants, whose staff policy shows the user's member tenants.
  const memberships = (
    await db.query<{ tenant_id: string; name: string; role: StaffRole }>(
      `SELECT m.tenant_id, t.name, m.role
       FROM identity.staff_memberships() AS m JOIN tenants AS t ON t.id = m.tenant_id
       ORDER BY t.name, m.tenant_id`,
    )
  ).rows.map((m) => ({ tenantId: m.tenant_id, name: m.name, role: m.role }));
  const selected = memberships.find((m) => m.tenantId === user.tenant_id);
  return {
    user: { id: user.user_id, email: user.email, displayName: user.display_name },
    memberships,
    tenant: selected ? { id: selected.tenantId, name: selected.name } : null,
    role: user.role,
    permissions: permissionsOf(user.role),
  };
}
