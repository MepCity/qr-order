import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { cp, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  MIGRATIONS_DIR,
  MigrationWindowError,
  closeMigrationWindow,
  createFirstOwner,
  deriveStaffKey,
  generateStaffToken,
  migrate,
  newStaffSalt,
  writeTenant,
  type WrittenTenant,
} from '../../src/index.js';
import {
  CHEAP_KDF,
  failure,
  firstOwner,
  inStaff,
  login,
  member,
  passwordFor,
  readMail,
  select,
  smallTenant,
  type StaffUser,
  verifierOf,
} from './staff-support.js';
import {
  connect,
  migrateScratch,
  holdMigrationWindow,
  scratchDatabase,
  withMigrationWindow,
  type Scratch,
} from './support.js';

let db: Scratch, owner: pg.Client, su: pg.Client, staff: pg.Client;
let a: WrittenTenant, b: WrittenTenant, boss: StaffUser;
beforeAll(async () => {
  db = await scratchDatabase();
  await migrateScratch(db);
  owner = await connect(db.owner);
  su = await connect(db.superuser);
  staff = await connect(db.staff);
  a = await writeTenant(owner, smallTenant('a'));
  b = await writeTenant(owner, smallTenant('b'));
  boss = await firstOwner(owner, a.tenantId);
});
afterAll(async () => {
  await staff?.end();
  await su?.end();
  await owner?.end();
  await db?.drop();
});

const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest();
const challenge = (email: string) =>
  staff.query('SELECT * FROM identity.login_challenge($1)', [email]).then((r) => r.rows[0]);
const context = (token: string) =>
  inStaff(
    staff,
    token,
    async () => (await staff.query('SELECT * FROM identity.staff_context()')).rows,
  );
const events = async (user: string) =>
  (
    await su.query<{ kind: string }>(
      'SELECT kind FROM identity.auth_events WHERE user_id = $1 ORDER BY id',
      [user],
    )
  ).rows.map((r) => r.kind);

describe('login', () => {
  it('answers an unknown and a disabled address like a known one: a stable salt and the policy cost', async () => {
    // The caller chooses nothing: the only signature takes the address.
    const signatures = await su.query(
      `SELECT p.oid::regprocedure::text AS f FROM pg_proc p
       WHERE p.pronamespace = 'identity'::regnamespace AND p.proname = 'login_challenge'`,
    );
    expect(signatures.rows).toEqual([{ f: 'identity.login_challenge(text)' }]);
    const known = await challenge(boss.email);
    const stored = await su.query('SELECT password_salt FROM identity.staff_users WHERE id = $1', [
      boss.id,
    ]);
    expect(known).toEqual({
      salt: stored.rows[0].password_salt,
      kdf_log_n: 10,
      kdf_r: 8,
      kdf_p: 1,
    });
    // Address spelling does not matter, the stored account does.
    expect(await challenge('  ' + boss.email.toUpperCase() + ' ')).toEqual(known);
    const unknown = await challenge('nobody-' + randomUUID() + '@example.com');
    expect(unknown).toEqual({ salt: expect.any(Buffer), kdf_log_n: 10, kdf_r: 8, kdf_p: 1 });
    expect(unknown.salt).toHaveLength(16);
    const again = await challenge('nobody-x@example.com');
    expect(await challenge('nobody-x@example.com')).toEqual(again);
    expect(again.salt.equals(unknown.salt)).toBe(false);
    // A disabled account gets a decoy too, so disabling cannot be probed.
    const gone = await member(su, b.tenantId, 'STAFF');
    const before = await challenge(gone.email);
    await owner.query('SELECT identity.disable_staff_user($1)', [gone.id]);
    const after = await challenge(gone.email);
    expect(after.salt.equals(before.salt)).toBe(false);
    expect(after).toEqual({ salt: expect.any(Buffer), kdf_log_n: 10, kdf_r: 8, kdf_p: 1 });
  });

  it('opens a new session per login, stores only the token hash and selects a single tenant', async () => {
    const first = await login(staff, boss);
    const second = await login(staff, boss);
    expect(first.token).not.toBe(second.token);
    expect(first.sessionId).not.toBe(second.sessionId);
    expect(first.tenantId).toBe(a.tenantId);
    const { rows } = await su.query(
      'SELECT token_hash FROM identity.staff_sessions WHERE id = $1',
      [first.sessionId],
    );
    expect(rows[0].token_hash).toEqual(sha256(first.token));
    // Both stay valid: a login never ends another session.
    expect(await context(first.token)).toHaveLength(1);
    expect(await context(second.token)).toHaveLength(1);
  });

  it('refuses a wrong key, an unknown address and a malformed token alike, recording a keyed address hash', async () => {
    const wrong = await deriveStaffKey('yanlis-parola-1234', newStaffSalt(), CHEAP_KDF);
    const attempt = (email: string, key: Buffer, token = generateStaffToken()) =>
      staff
        .query('SELECT * FROM identity.login_verify($1, $2, $3)', [email, key, token])
        .then((r) => r.rows);
    expect(await attempt(boss.email, wrong)).toEqual([]);
    expect(await attempt('nobody@example.com', wrong)).toEqual([]);
    const right = await deriveStaffKey(
      boss.password,
      (await challenge(boss.email)).salt,
      CHEAP_KDF,
    );
    expect(await attempt(boss.email, right, 'short')).toEqual([]);
    expect(await attempt(boss.email, right)).toHaveLength(1);
    // One event per address and window: the boss's second failure (the malformed token) is
    // counted in the throttle, not written again.
    const failed = await su.query(
      `SELECT user_id, email_hash FROM identity.auth_events WHERE kind = 'LOGIN_FAILED' ORDER BY id DESC LIMIT 2`,
    );
    expect(failed.rows.map((r) => r.user_id)).toEqual([null, boss.id]);
    for (const row of failed.rows) {
      expect(row.email_hash).toHaveLength(32);
      // Keyed: neither the address nor its plain hash is stored.
      expect(row.email_hash.equals(sha256(boss.email))).toBe(false);
      expect(row.email_hash.equals(sha256('nobody@example.com'))).toBe(false);
    }
    const text = JSON.stringify((await su.query('SELECT * FROM identity.auth_events')).rows);
    expect(text).not.toContain(boss.email);
  });
});

describe('verifier', () => {
  it('is in no function result: no output column, composite or table type carries it', async () => {
    // Every function any login role may call, with its result columns and types.
    const { rows } = await su.query<{ name: string; result: string; columns: string[] | null }>(
      `SELECT p.oid::regprocedure::text AS name, pg_get_function_result(p.oid) AS result,
              (SELECT array_agg(n) FROM unnest(p.proargnames, p.proargmodes) AS a(n, m)
               WHERE m IN ('o', 't', 'b')) AS columns
       FROM pg_proc AS p JOIN pg_namespace AS ns ON ns.oid = p.pronamespace
       WHERE ns.nspname IN ('public', 'identity')
         AND (has_function_privilege('qr_staff', p.oid, 'EXECUTE')
           OR has_function_privilege('qr_runtime', p.oid, 'EXECUTE')
           OR has_function_privilege('qr_worker', p.oid, 'EXECUTE')
           OR has_function_privilege('qr_mailer', p.oid, 'EXECUTE')
           OR has_function_privilege('qr_owner', p.oid, 'EXECUTE'))`,
    );
    expect(rows.length).toBeGreaterThan(20);
    for (const { name, result, columns } of rows) {
      expect({ name, result }).not.toEqual({
        name,
        result: expect.stringMatching(/staff_users|password_verifier|SETOF record/),
      });
      for (const column of columns ?? [])
        expect({ name, column }).not.toEqual({
          name,
          column: expect.stringMatching(/key|verifier|password/),
        });
    }
    // And no function at all returns a identity.staff_users row.
    const typed = await su.query(
      `SELECT p.oid::regprocedure::text AS name FROM pg_proc AS p
       WHERE p.prorettype = 'identity.staff_users'::regtype
          OR 'identity.staff_users'::regtype = ANY (p.proallargtypes)`,
    );
    expect(typed.rows).toEqual([]);
  });

  it('is unreadable for every login role, and no staff function result contains its bytes', async () => {
    // With the migration window closed: inside it qr_owner may act as qr_identity.
    const close = await holdMigrationWindow(false);
    try {
      await unreadable();
    } finally {
      await close();
    }
    async function unreadable() {
      for (const url of [db.staff, db.runtime, db.owner, db.mailer]) {
        const client = await connect(url);
        try {
          for (const table of [
            'identity.staff_users',
            'identity.staff_sessions',
            'identity.memberships',
            'identity.identity_keys',
            'identity.auth_events',
            'identity.login_throttle',
            'identity.kdf_policy',
            'identity.invitations',
            'identity.password_resets',
            'identity.mail_outbox',
          ])
            expect({
              url: new URL(url).username,
              table,
              error: await failure(client.query(`SELECT * FROM ${table}`)),
            }).toEqual({
              url: new URL(url).username,
              table,
              error: { code: '42501' },
            });
          expect(
            await failure(client.query('SELECT password_verifier FROM identity.staff_users')),
          ).toEqual({
            code: '42501',
          });
        } finally {
          await client.end();
        }
      }
    }
    const session = await login(staff, boss);
    const { rows } = await su.query(
      'SELECT password_verifier, password_salt FROM identity.staff_users WHERE id = $1',
      [boss.id],
    );
    const key = (rows[0].password_verifier as Buffer).toString('hex');
    // The verifier is SHA-256 of the derived key: the key itself (what login_verify takes) is
    // not stored, so a copy of the table logs nobody in.
    const derived = await deriveStaffKey(boss.password, rows[0].password_salt, CHEAP_KDF);
    expect(verifierOf(derived).toString('hex')).toBe(key);
    const all = JSON.stringify(
      (await su.query('SELECT * FROM identity.staff_users')).rows,
      (_, v: unknown) =>
        v && typeof v === 'object' && (v as { type?: string }).type === 'Buffer'
          ? Buffer.from((v as { data: number[] }).data).toString('hex')
          : v,
    );
    expect(all).not.toContain(derived.toString('hex'));
    const outputs = await inStaff(staff, session.token, async () => {
      const results = [];
      for (const call of [
        'SELECT * FROM identity.enter_staff($1, NULL)',
        'SELECT * FROM identity.staff_context()',
        'SELECT * FROM identity.staff_profile()',
        'SELECT * FROM identity.staff_memberships()',
        'SELECT * FROM identity.list_staff_sessions()',
        'SELECT * FROM identity.staff_password_challenge()',
      ])
        results.push((await staff.query(call, call.includes('$1') ? [session.token] : [])).rows);
      return results;
    });
    const dump = JSON.stringify(outputs, (_, v: unknown) =>
      v && typeof v === 'object' && (v as { type?: string }).type === 'Buffer'
        ? Buffer.from((v as { data: number[] }).data).toString('hex')
        : v,
    );
    expect(dump).not.toContain(key);
    expect(dump).toContain(boss.email);
  });
});

describe('sessions', () => {
  const age = (id: string, column: 'created_at' | 'last_seen_at', interval: string) =>
    su.query(
      column === 'created_at'
        ? `UPDATE identity.staff_sessions SET created_at = created_at - $2::interval WHERE id = $1`
        : `UPDATE identity.staff_sessions SET created_at = least(created_at, last_seen_at - $2::interval),
             last_seen_at = last_seen_at - $2::interval WHERE id = $1`,
      [id, interval],
    );

  it('end after 12 idle hours or 30 days, when revoked, and when their user is disabled', async () => {
    const idle = await login(staff, boss);
    await age(idle.sessionId, 'last_seen_at', '12 hours 1 second');
    expect(await context(idle.token)).toEqual([]);
    const old = await login(staff, boss);
    await age(old.sessionId, 'created_at', '30 days 1 second');
    expect(await context(old.token)).toEqual([]);
    const busy = await login(staff, boss);
    await age(busy.sessionId, 'last_seen_at', '11 hours');
    expect(await context(busy.token)).toHaveLength(1);
    const revoked = await login(staff, boss);
    await su.query('UPDATE identity.staff_sessions SET revoked_at = now() WHERE id = $1', [
      revoked.sessionId,
    ]);
    expect(await context(revoked.token)).toEqual([]);

    const worker = await member(su, a.tenantId, 'STAFF');
    const live = await login(staff, worker);
    expect(await context(live.token)).toHaveLength(1);
    expect(
      await owner.query('SELECT identity.disable_staff_user($1) AS ok', [worker.id]),
    ).toMatchObject({
      rows: [{ ok: true }],
    });
    expect(await context(live.token)).toEqual([]);
    const ended = await su.query('SELECT revoked_at FROM identity.staff_sessions WHERE id = $1', [
      live.sessionId,
    ]);
    expect(ended.rows[0].revoked_at).toBeInstanceOf(Date);
    expect(await events(worker.id)).toEqual(['LOGIN_OK', 'USER_DISABLED']);
    // A disabled user cannot log in again either.
    await expect(login(staff, worker)).rejects.toThrow(/login failed/);
  });

  it('record when they were last seen at most every five minutes', async () => {
    const s = await login(staff, boss);
    const seen = async () =>
      (
        await su.query('SELECT last_seen_at FROM identity.staff_sessions WHERE id = $1', [
          s.sessionId,
        ])
      ).rows[0].last_seen_at as Date;
    await su.query(
      `UPDATE identity.staff_sessions SET created_at = created_at - interval '4 minutes',
         last_seen_at = last_seen_at - interval '4 minutes' WHERE id = $1`,
      [s.sessionId],
    );
    const before = await seen();
    await context(s.token);
    expect(await seen()).toEqual(before);
    await su.query(
      `UPDATE identity.staff_sessions SET created_at = created_at - interval '2 minutes',
         last_seen_at = last_seen_at - interval '2 minutes' WHERE id = $1`,
      [s.sessionId],
    );
    await context(s.token);
    expect((await seen()).getTime()).toBeGreaterThan(before.getTime());
  });

  it('are checked by enter_staff_passive like enter_staff, without being kept alive or acted with', async () => {
    const s = await login(staff, boss);
    // Six minutes unseen: enter_staff would record the session as seen now.
    await su.query(
      `UPDATE identity.staff_sessions SET created_at = created_at - interval '6 minutes',
         last_seen_at = last_seen_at - interval '6 minutes' WHERE id = $1`,
      [s.sessionId],
    );
    const seen = async () =>
      (
        await su.query('SELECT last_seen_at FROM identity.staff_sessions WHERE id = $1', [
          s.sessionId,
        ])
      ).rows[0].last_seen_at as Date;
    const before = await seen();
    const passive = async <T>(token: string, fn: () => Promise<T>) => {
      await staff.query('BEGIN');
      try {
        const entered = await staff.query('SELECT * FROM identity.enter_staff_passive($1, $2)', [
          token,
          'stream-1',
        ]);
        return { entered: entered.rows, result: await fn() };
      } finally {
        await staff.query('ROLLBACK');
      }
    };
    for (let i = 0; i < 5; i++) {
      const { entered, result } = await passive(s.token, async () => ({
        context: (await staff.query('SELECT * FROM identity.staff_context()')).rows,
        tenant: (await staff.query('SELECT current_tenant() AS t')).rows[0].t as string,
        allows: (await staff.query("SELECT identity.staff_allows('staff.manage') AS ok")).rows[0]
          .ok as boolean,
        correlation: (await staff.query("SELECT current_setting('qr.correlation') AS c")).rows[0]
          .c as string,
      }));
      // The same context enter_staff makes: row security and permissions work as usual.
      expect(entered).toEqual([
        { session_id: s.sessionId, user_id: boss.id, tenant_id: a.tenantId, role: 'OWNER' },
      ]);
      expect(result).toEqual({
        context: entered,
        tenant: a.tenantId,
        allows: true,
        correlation: 'stream-1',
      });
    }
    expect(await seen()).toEqual(before);
    // Read-only: nothing can be changed with it, its own session included.
    for (const call of [
      'SELECT identity.end_staff_session()',
      `SELECT identity.revoke_other_staff_sessions()`,
      `SELECT * FROM identity.switch_staff_tenant('${a.tenantId}')`,
    ])
      expect({ call, failure: await failure(passive(s.token, () => staff.query(call))) }).toEqual({
        call,
        failure: { code: '25006' },
      });
    expect(await context(s.token)).toHaveLength(1);
    expect((await seen()).getTime()).toBeGreaterThan(before.getTime());
    // An ended session gets no context from it either, and is not revived by it.
    await su.query(
      `UPDATE identity.staff_sessions SET created_at = least(created_at, now() - interval '13 hours'),
         last_seen_at = now() - interval '12 hours 1 second' WHERE id = $1`,
      [s.sessionId],
    );
    expect((await passive(s.token, () => Promise.resolve(null))).entered).toEqual([]);
    expect(await context(s.token)).toEqual([]);
    expect((await passive('x'.repeat(43), () => Promise.resolve(null))).entered).toEqual([]);
    // qr_staff may call it; nobody else may call the shared helper behind both.
    const rights = await su.query(
      `SELECT has_function_privilege('qr_staff', 'identity.enter_staff_passive(text, text)',
                'EXECUTE') AS passive,
              has_function_privilege('qr_staff', 'identity.open_staff_context(text, text)',
                'EXECUTE') AS helper`,
    );
    expect(rights.rows).toEqual([{ passive: true, helper: false }]);
  });

  it('announce on qr_staff_session, at commit, whose streams to check: ids only', async () => {
    const listener = await connect(db.superuser);
    const heard: string[] = [];
    listener.on('notification', (msg) => {
      if (msg.channel === 'qr_staff_session' && msg.payload) heard.push(msg.payload);
    });
    await listener.query('LISTEN qr_staff_session');
    const expectHeard = async (wanted: string[]) => {
      const deadline = Date.now() + 2000;
      while (wanted.some((w) => !heard.includes(w)) && Date.now() < deadline)
        await new Promise((resolve) => setTimeout(resolve, 20));
      expect(heard).toEqual(expect.arrayContaining(wanted));
      heard.length = 0;
    };
    try {
      const worker = await member(su, a.tenantId, 'MANAGER');
      await member(su, b.tenantId, 'STAFF', worker);
      const [one, two, three] = [
        await login(staff, worker),
        await login(staff, worker),
        await login(staff, worker),
      ];
      heard.length = 0;
      // Being seen is no change: nothing is announced.
      await context(one.token);
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(heard).toEqual([]);
      // Tenant switch, revocation of one, of the others, logout.
      await select(staff, one.token, b.tenantId);
      await expectHeard(['session:' + one.sessionId]);
      await inStaff(staff, one.token, () =>
        staff.query('SELECT identity.revoke_staff_session($1)', [two.sessionId]),
      );
      await expectHeard(['session:' + two.sessionId]);
      await inStaff(staff, one.token, () =>
        staff.query('SELECT identity.revoke_other_staff_sessions()'),
      );
      await expectHeard(['session:' + three.sessionId]);
      await inStaff(staff, one.token, () => staff.query('SELECT identity.end_staff_session()'));
      await expectHeard(['session:' + one.sessionId]);
      // A rolled-back change announces nothing.
      const four = await login(staff, worker);
      await staff.query('BEGIN');
      await staff.query('SELECT * FROM identity.enter_staff($1, NULL)', [four.token]);
      await staff.query('SELECT identity.end_staff_session()');
      await staff.query('ROLLBACK');
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(heard).toEqual([]);
      // Membership revoked or its role changed by an owner: the user's streams.
      const owning = await login(staff, boss);
      await inStaff(staff, owning.token, () =>
        staff.query("SELECT identity.set_member_role($1, 'STAFF')", [worker.id]),
      );
      await expectHeard(['user:' + worker.id]);
      await inStaff(staff, owning.token, () =>
        staff.query('SELECT identity.revoke_member($1)', [worker.id]),
      );
      await expectHeard(['user:' + worker.id]);
      // A disabled user's sessions end, each announced.
      await owner.query('SELECT identity.disable_staff_user($1)', [worker.id]);
      await expectHeard(['session:' + four.sessionId]);
    } finally {
      await listener.end();
    }
  });

  it('carry no context into another transaction, even when set for the whole connection', async () => {
    const s = await login(staff, boss);
    await staff.query('BEGIN');
    await staff.query('SELECT * FROM identity.enter_staff($1, NULL)', [s.token]);
    const value = (await staff.query("SELECT current_setting('qr.staff') AS v")).rows[0]
      .v as string;
    await staff.query('COMMIT');
    expect(value.startsWith(s.token + '/')).toBe(true);
    // The exact value, set for the session instead of the transaction, is stale next time.
    await staff.query("SELECT set_config('qr.staff', $1, false)", [value]);
    expect((await staff.query('SELECT * FROM identity.staff_context()')).rows).toEqual([]);
    expect((await staff.query('SELECT current_tenant() AS t')).rows).toEqual([{ t: null }]);
    await staff.query("SELECT set_config('qr.staff', '', false)");
  });

  it('can be listed, ended one by one, all others at once, and by logging out', async () => {
    const worker = await member(su, a.tenantId, 'MANAGER');
    const [one, two, three] = [
      await login(staff, worker),
      await login(staff, worker),
      await login(staff, worker),
    ];
    const listed = await inStaff(
      staff,
      one.token,
      async () =>
        (await staff.query('SELECT id, current, tenant_id FROM identity.list_staff_sessions()'))
          .rows,
    );
    expect(listed.map((r) => r.id).sort()).toEqual(
      [one, two, three].map((s) => s.sessionId).sort(),
    );
    expect(listed.filter((r) => r.current).map((r) => r.id)).toEqual([one.sessionId]);
    // Another user's session id is not one's own to end.
    const foreign = await login(staff, boss);
    expect(
      await inStaff(
        staff,
        one.token,
        async () =>
          (await staff.query('SELECT identity.revoke_staff_session($1) AS ok', [foreign.sessionId]))
            .rows[0].ok,
      ),
    ).toBe(false);
    expect(await context(foreign.token)).toHaveLength(1);
    expect(
      await inStaff(
        staff,
        one.token,
        async () =>
          (await staff.query('SELECT identity.revoke_staff_session($1) AS ok', [two.sessionId]))
            .rows[0].ok,
      ),
    ).toBe(true);
    expect(await context(two.token)).toEqual([]);
    const four = await login(staff, worker);
    expect(
      await inStaff(
        staff,
        one.token,
        async () =>
          (await staff.query('SELECT identity.revoke_other_staff_sessions() AS n')).rows[0].n,
      ),
    ).toBe(2);
    expect(await context(three.token)).toEqual([]);
    expect(await context(four.token)).toEqual([]);
    expect(await context(one.token)).toHaveLength(1);
    expect(
      await inStaff(
        staff,
        one.token,
        async () => (await staff.query('SELECT identity.end_staff_session() AS ok')).rows[0].ok,
      ),
    ).toBe(true);
    expect(await context(one.token)).toEqual([]);
    expect(await events(worker.id)).toEqual([
      'LOGIN_OK',
      'LOGIN_OK',
      'LOGIN_OK',
      'SESSION_REVOKED',
      'LOGIN_OK',
      'SESSIONS_REVOKED',
      'LOGOUT',
    ]);
  });

  it('switch tenant only into an active membership; the tenant follows the session', async () => {
    const both = await member(su, a.tenantId, 'STAFF');
    await member(su, b.tenantId, 'MANAGER', both);
    const s = await login(staff, both);
    // Two identity.memberships: the panel asks which one.
    expect(s.tenantId).toBeNull();
    expect(await context(s.token)).toEqual([
      { session_id: s.sessionId, user_id: both.id, tenant_id: null, role: null },
    ]);
    const switched = await inStaff(
      staff,
      s.token,
      async () =>
        (await staff.query('SELECT * FROM identity.switch_staff_tenant($1)', [b.tenantId])).rows,
    );
    expect(switched).toEqual([{ tenant_id: b.tenantId, role: 'MANAGER' }]);
    expect((await context(s.token))[0]).toMatchObject({ tenant_id: b.tenantId, role: 'MANAGER' });
    const stranger = await writeTenant(owner, smallTenant('c'));
    expect(
      await inStaff(
        staff,
        s.token,
        async () =>
          (await staff.query('SELECT * FROM identity.switch_staff_tenant($1)', [stranger.tenantId]))
            .rows,
      ),
    ).toEqual([]);
    expect((await context(s.token))[0]).toMatchObject({ tenant_id: b.tenantId });
    // A membership revoked meanwhile leaves the session without a tenant.
    await su.query(
      'UPDATE identity.memberships SET revoked_at = now() WHERE tenant_id = $1 AND user_id = $2',
      [b.tenantId, both.id],
    );
    expect((await context(s.token))[0]).toMatchObject({ tenant_id: null, role: null });
    await select(staff, s.token, a.tenantId);
    expect((await context(s.token))[0]).toMatchObject({ tenant_id: a.tenantId, role: 'STAFF' });
  });
});

describe('password change', () => {
  it('needs the current key, stores the new one and ends every other session', async () => {
    const user = await member(su, b.tenantId, 'STAFF');
    const [here, elsewhere] = [await login(staff, user), await login(staff, user)];
    const change = (current: Buffer, next: Buffer, salt: Buffer) =>
      inStaff(
        staff,
        here.token,
        async () =>
          (
            await staff.query('SELECT identity.change_staff_password($1, $2, $3) AS ok', [
              current,
              salt,
              next,
            ])
          ).rows[0].ok,
      );
    const stored = await inStaff(
      staff,
      here.token,
      async () => (await staff.query('SELECT * FROM identity.staff_password_challenge()')).rows[0],
    );
    const current = await deriveStaffKey(user.password, stored.salt, CHEAP_KDF);
    const fresh = passwordFor('yeni');
    const salt = newStaffSalt();
    const next = await deriveStaffKey(fresh, salt, CHEAP_KDF);
    expect(await change(next, next, salt)).toBe(false);
    expect(await context(elsewhere.token)).toHaveLength(1);
    expect(await change(current, next, salt)).toBe(true);
    expect(await context(elsewhere.token)).toEqual([]);
    expect(await context(here.token)).toHaveLength(1);
    await expect(login(staff, user)).rejects.toThrow(/login failed/);
    expect((await login(staff, { ...user, password: fresh })).userId).toBe(user.id);
    expect(await events(user.id)).toEqual([
      'LOGIN_OK',
      'LOGIN_OK',
      'PASSWORD_CHANGE_FAILED',
      'PASSWORD_CHANGED',
      'LOGIN_FAILED',
      'LOGIN_OK',
    ]);
  });
});

describe('owner tooling', () => {
  it('refuses an address that already has an account, leaving its password as it was (D7)', async () => {
    const d = await writeTenant(owner, smallTenant('second-home'));
    const before = await su.query(
      'SELECT password_salt, password_verifier FROM identity.staff_users WHERE id = $1',
      [boss.id],
    );
    for (const email of [boss.email, '  ' + boss.email.toUpperCase()])
      expect(
        await failure(
          createFirstOwner(owner, {
            tenantId: d.tenantId,
            email,
            displayName: 'Başka',
            password: passwordFor('ele-gecirme'),
          }),
        ),
      ).toEqual({ code: '23505', constraint: 'staff_users_email_exists' });
    const after = await su.query(
      'SELECT password_salt, password_verifier FROM identity.staff_users WHERE id = $1',
      [boss.id],
    );
    expect(after.rows).toEqual(before.rows);
    // Nothing was created in the other tenant, which may still get a (different) first owner.
    expect(
      (
        await su.query('SELECT count(*)::int AS n FROM identity.memberships WHERE tenant_id = $1', [
          d.tenantId,
        ])
      ).rows,
    ).toEqual([{ n: 0 }]);
    expect((await login(staff, boss)).userId).toBe(boss.id);
  });

  it('creates the first owner of a tenant once, and only as qr_owner', async () => {
    const c = await writeTenant(owner, smallTenant('first'));
    const created = await firstOwner(owner, c.tenantId);
    expect((await login(staff, created)).tenantId).toBe(c.tenantId);
    expect(await failure(firstOwner(owner, c.tenantId))).toEqual({
      code: '23505',
      constraint: 'memberships_first_owner',
    });
    const args = [c.tenantId, 'x@example.com', 'X', Buffer.alloc(16), Buffer.alloc(32)];
    for (const url of [db.staff, db.runtime]) {
      const client = await connect(url);
      try {
        expect(
          await failure(
            client.query('SELECT identity.create_first_owner($1, $2, $3, $4, $5)', args),
          ),
        ).toEqual({ code: '42501' });
        expect(
          await failure(client.query('SELECT identity.disable_staff_user($1)', [created.id])),
        ).toEqual({
          code: '42501',
        });
      } finally {
        await client.end();
      }
    }
  });
});

describe('append-only trails', () => {
  it('refuse changes to identity.auth_events and identity.audit_log from every role, the superuser included', async () => {
    await login(staff, boss);
    for (const table of ['identity.auth_events', 'identity.audit_log']) {
      expect((await su.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n).toBeGreaterThan(
        0,
      );
      for (const sql of [
        `UPDATE ${table} SET occurred_at = now()`,
        `DELETE FROM ${table}`,
        `TRUNCATE ${table}`,
      ]) {
        // The superuser bypasses grants and policies, not the append_only triggers.
        expect({ table, sql, error: await failure(su.query(sql)) }).toEqual({
          table,
          sql,
          error: { code: '42501' },
        });
        for (const url of [db.owner, db.staff, db.runtime]) {
          const client = await connect(url);
          try {
            expect({ table, sql, error: await failure(client.query(sql)) }).toEqual({
              table,
              sql,
              error: { code: '42501' },
            });
          } finally {
            await client.end();
          }
        }
      }
    }
  });
});

describe('roles', () => {
  /** Every object of schema identity, as the catalogue lists it. */
  const identityObjects = async () => ({
    functions: (
      await su.query<{ name: string; def: string }>(
        `SELECT p.oid::regprocedure::text AS name, pg_get_functiondef(p.oid) AS def
         FROM pg_proc p WHERE p.pronamespace = 'identity'::regnamespace ORDER BY 1`,
      )
    ).rows,
    tables: (
      await su.query<{ name: string }>(
        `SELECT c.oid::regclass::text AS name FROM pg_class c
         WHERE c.relnamespace = 'identity'::regnamespace AND c.relkind = 'r' ORDER BY 1`,
      )
    ).rows.map((r) => r.name),
    triggers: (
      await su.query<{ name: string; table: string }>(
        `SELECT t.tgname AS name, t.tgrelid::regclass::text AS table FROM pg_trigger t
         JOIN pg_class c ON c.oid = t.tgrelid
         WHERE c.relnamespace = 'identity'::regnamespace AND NOT t.tgisinternal ORDER BY 2, 1`,
      )
    ).rows,
  });

  /** `sql` run by qr_owner in a transaction that is always rolled back: its SQLSTATE, or null. */
  const asOwner = async (sql: string) => {
    await owner.query('BEGIN');
    try {
      return (await failure(owner.query(sql)))?.code ?? null;
    } finally {
      await owner.query('ROLLBACK');
    }
  };

  it('leave qr_owner nothing to change in schema identity once the window is closed (Q2)', async () => {
    // Holding the window lock without opening it: no other test file has a window open now.
    await withMigrationWindow(async () => {
      const { rows } = await su.query(
        `SELECT r.role, pg_has_role('qr_owner', r.role, 'MEMBER') AS member
         FROM unnest(ARRAY['qr_directory', 'qr_identity', 'qr_staff', 'qr_runtime', 'qr_worker',
           'qr_mailer'])
           AS r(role) ORDER BY 1`,
      );
      expect(rows.every((r) => r.member === false)).toBe(true);
      const { functions, tables, triggers } = await identityObjects();
      expect(functions.length).toBeGreaterThan(40);
      // 10 of 0006; invitations, password_resets and mail_outbox of 0007.
      expect(tables.length).toBe(13);
      const refused: Record<string, string | null> = {};
      for (const { name, def } of functions) {
        // The exact definition, replaced as is: still the owner's privilege alone.
        refused['replace ' + name] = await asOwner(def);
        refused['drop ' + name] = await asOwner(`DROP FUNCTION ${name}`);
        refused['alter ' + name] = await asOwner(`ALTER FUNCTION ${name} SET search_path = public`);
      }
      for (const table of tables) {
        refused['drop ' + table] = await asOwner(`DROP TABLE ${table}`);
        refused['read ' + table] = await asOwner(`SELECT * FROM ${table}`);
        refused['truncate ' + table] = await asOwner(`TRUNCATE ${table}`);
        refused['rls ' + table] = await asOwner(`ALTER TABLE ${table} DISABLE ROW LEVEL SECURITY`);
        refused['policy ' + table] = await asOwner(
          `CREATE POLICY open ON ${table} TO qr_owner USING (true)`,
        );
      }
      for (const { name, table } of triggers)
        refused[`disable ${name} on ${table}`] = await asOwner(
          `ALTER TABLE ${table} DISABLE TRIGGER ${name}`,
        );
      for (const role of ['qr_identity', 'qr_directory', 'qr_platform'])
        refused['set role ' + role] = await asOwner(`SET ROLE ${role}`);
      refused['create table'] = await asOwner('CREATE TABLE identity.planted (id int)');
      refused['create function'] = await asOwner(
        'CREATE FUNCTION identity.planted() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$',
      );
      refused['drop schema'] = await asOwner('DROP SCHEMA identity CASCADE');
      refused['rename schema'] = await asOwner('ALTER SCHEMA identity RENAME TO planted');
      expect(Object.entries(refused).filter(([, code]) => code !== '42501')).toEqual([]);
      expect(triggers.length).toBeGreaterThanOrEqual(8);
    }, false);
  });

  it('keep every identity object owned by qr_identity, with a pinned search path and qualified names', async () => {
    const strays = await su.query(
      `SELECT format('%s %s', kind, name) AS o FROM (
         SELECT 'relation' AS kind, c.oid::regclass::text AS name, c.relowner AS owner
         FROM pg_class c WHERE c.relnamespace = 'identity'::regnamespace
         UNION ALL SELECT 'function', p.oid::regprocedure::text, p.proowner
         FROM pg_proc p WHERE p.pronamespace = 'identity'::regnamespace
         UNION ALL SELECT 'schema', n.nspname, n.nspowner FROM pg_namespace n
         WHERE n.nspname = 'identity'
       ) AS x WHERE x.owner <> 'qr_identity'::regrole`,
    );
    expect(strays.rows).toEqual([]);
    const { rows } = await su.query<{ name: string; config: string[] | null; src: string }>(
      `SELECT p.oid::regprocedure::text AS name, p.proconfig AS config, p.prosrc AS src
       FROM pg_proc p WHERE p.pronamespace = 'identity'::regnamespace`,
    );
    for (const { name, config, src } of rows) {
      expect({ name, config }).toEqual({ name, config: ['search_path=pg_catalog, pg_temp'] });
      // Nothing of schema public, where qr_owner may create and replace objects.
      expect({ name, public: /\bpublic\./.test(src) }).toEqual({ name, public: false });
    }
    // Every trigger on an identity table runs an identity function.
    const foreign = await su.query(
      `SELECT t.tgname, t.tgrelid::regclass::text FROM pg_trigger t
       JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_proc p ON p.oid = t.tgfoid
       WHERE c.relnamespace = 'identity'::regnamespace AND NOT t.tgisinternal
         AND p.pronamespace <> 'identity'::regnamespace`,
    );
    expect(foreign.rows).toEqual([]);
    // Only qr_identity may create in the schema; qr_staff, qr_owner and qr_platform may only use
    // it (with the window closed: inside it qr_owner holds qr_identity's rights).
    const close = await holdMigrationWindow(false);
    const usage = await su
      .query(
        `SELECT r AS role, has_schema_privilege(r, 'identity', 'USAGE') AS usage,
              has_schema_privilege(r, 'identity', 'CREATE') AS create
       FROM unnest(ARRAY['qr_mailer', 'qr_owner', 'qr_platform', 'qr_runtime', 'qr_staff',
         'qr_worker']) AS r
       ORDER BY 1`,
      )
      .finally(close);
    expect(usage.rows).toEqual([
      { role: 'qr_mailer', usage: true, create: false },
      { role: 'qr_owner', usage: true, create: false },
      { role: 'qr_platform', usage: true, create: false },
      { role: 'qr_runtime', usage: false, create: false },
      { role: 'qr_staff', usage: true, create: false },
      { role: 'qr_worker', usage: false, create: false },
    ]);
  });

  it('keep the audit trigger of every audited table, whatever qr_owner does outside the window', async () => {
    await withMigrationWindow(async () => {
      const audited = (
        await su.query<{ table_name: string }>(
          "SELECT table_name FROM identity.audited_tables WHERE table_name NOT LIKE '%.%'",
        )
      ).rows.map((r) => r.table_name);
      // 15 of stage D, 10 operations tables (0009_operations.sql).
      expect(audited).toHaveLength(25);
      const refused: Record<string, string | null> = {};
      for (const table of audited) {
        refused['disable ' + table] = await asOwner(`ALTER TABLE ${table} DISABLE TRIGGER audit`);
        refused['disable all ' + table] = await asOwner(`ALTER TABLE ${table} DISABLE TRIGGER ALL`);
        refused['replica ' + table] = await asOwner(
          `ALTER TABLE ${table} ENABLE REPLICA TRIGGER audit`,
        );
        refused['drop ' + table] = await asOwner(`DROP TRIGGER audit ON ${table}`);
        refused['rename ' + table] = await asOwner(`ALTER TRIGGER audit ON ${table} RENAME TO x`);
        refused['swap ' + table] = await asOwner(
          `CREATE OR REPLACE TRIGGER audit AFTER INSERT ON ${table}
           FOR EACH ROW EXECUTE FUNCTION touch_updated_at()`,
        );
        refused['rename table ' + table] = await asOwner(
          `ALTER TABLE ${table} RENAME TO x_${table}`,
        );
      }
      refused['replace audit_change'] = await asOwner(
        `CREATE OR REPLACE FUNCTION identity.audit_change() RETURNS trigger LANGUAGE plpgsql
         AS $$ BEGIN RETURN NULL; END $$`,
      );
      expect(Object.entries(refused).filter(([, code]) => code !== '42501')).toEqual([]);
      // Unrelated DDL of qr_owner still works.
      expect(await asOwner('CREATE TABLE scratch_note (id int)')).toBeNull();
      expect(await asOwner('ALTER TABLE brands DISABLE TRIGGER touch')).toBeNull();
    }, false);
  });

  it('give qr_runtime and qr_worker nothing from a staff context, a live one included', async () => {
    const s = await login(staff, boss);
    const marker =
      "(pg_backend_pid()::text || '.' || (extract(epoch FROM transaction_timestamp()) * 1000000)::bigint::text)";
    const set = `SELECT set_config('qr.staff', $1 || '/' || ${marker} || '/' || $2, true)`;
    const runtime = await connect(db.runtime);
    try {
      await runtime.query('BEGIN');
      await runtime.query(set, [s.token, a.tenantId]);
      // current_tenant() ignores qr.staff for every session but qr_staff.
      expect((await runtime.query('SELECT current_tenant() AS t')).rows).toEqual([{ t: null }]);
      expect((await runtime.query('SELECT count(*)::int AS n FROM brands')).rows).toEqual([
        { n: 0 },
      ]);
      await runtime.query('ROLLBACK');
      for (const call of [
        'SELECT * FROM identity.enter_staff($1, NULL)',
        'SELECT * FROM identity.staff_context()',
      ])
        expect(await failure(runtime.query(call, call.includes('$1') ? [s.token] : []))).toEqual({
          code: '42501',
        });
    } finally {
      await runtime.end();
    }
    // qr_worker: the superuser takes its role (the session user stays the superuser's, which is
    // just as foreign to qr_staff).
    await su.query('BEGIN');
    try {
      await su.query('SET LOCAL ROLE qr_worker');
      await su.query(set, [s.token, a.tenantId]);
      expect((await su.query('SELECT current_tenant() AS t')).rows).toEqual([{ t: null }]);
      expect(await failure(su.query('SELECT * FROM identity.staff_context()'))).toEqual({
        code: '42501',
      });
    } finally {
      await su.query('ROLLBACK');
    }
  });

  it('keeps tokens and keys out of the server log with every statement logged (D3)', async () => {
    // The lab names its container; the log is the container's standard error.
    const container = process.env.QR_TEST_POSTGRES_CONTAINER ?? '';
    expect(container).toMatch(/^[0-9a-f]{12,64}$/);
    const since = new Date(Date.now() - 1000).toISOString();
    const settings = {
      log_statement: 'all',
      log_min_duration_statement: '0',
      log_min_error_statement: 'error',
      log_parameter_max_length: '-1',
      log_parameter_max_length_on_error: '-1',
    };
    for (const [name, value] of Object.entries(settings))
      await su.query(`ALTER DATABASE ${db.name} SET ${name} = '${value}'`);
    const label = 'd3-' + randomUUID();
    const canary = 'canary-' + randomUUID();
    const fresh = await connect(db.staff);
    const runtime = await connect(db.runtime);
    let token = '';
    let key: Buffer = Buffer.alloc(0);
    const invitee = `davetli-${randomUUID().slice(0, 8)}@example.com`;
    const mail = await connect(db.mailer);
    let invitation = '';
    let reset = '';
    let joinKey: Buffer = Buffer.alloc(0);
    let resetKey: Buffer = Buffer.alloc(0);
    try {
      // Both login steps and a staff transaction, each statement marked so it can be found.
      const c = (
        await fresh.query(`/* ${label} */ SELECT * FROM identity.login_challenge($1)`, [boss.email])
      ).rows[0];
      key = await deriveStaffKey(boss.password, c.salt, CHEAP_KDF);
      token = generateStaffToken();
      const opened = await fresh.query(
        `/* ${label} */ SELECT * FROM identity.login_verify($1, $2, $3)`,
        [boss.email, key, token],
      );
      expect(opened.rows).toHaveLength(1);
      await fresh.query('BEGIN');
      await fresh.query(`/* ${label} */ SELECT * FROM identity.enter_staff($1, NULL)`, [token]);
      // K4: an invitation and a password reset, every step with its token as a parameter. The
      // database makes the tokens; the mail role reads them (with its statements logged too).
      await fresh.query(`/* ${label} */ SELECT * FROM identity.create_invitation($1, $2)`, [
        invitee,
        'STAFF',
      ]);
      await fresh.query('COMMIT');
      invitation = (await readMail(mail, invitee, 'INVITATION')) ?? '';
      expect(invitation).toMatch(/^[A-Za-z0-9_-]{43}$/);
      await fresh.query(`/* ${label} */ SELECT * FROM identity.invitation_challenge($1)`, [
        invitation,
      ]);
      const joinSalt = newStaffSalt();
      joinKey = await deriveStaffKey('davetli-parola-1', joinSalt, CHEAP_KDF);
      expect(
        (
          await fresh.query(
            `/* ${label} */ SELECT * FROM identity.accept_invitation($1, $2, $3, $4)`,
            [invitation, 'Davetli', joinSalt, joinKey],
          )
        ).rows,
      ).toHaveLength(1);
      await fresh.query(`/* ${label} */ SELECT identity.request_password_reset($1)`, [invitee]);
      reset = (await readMail(mail, invitee, 'PASSWORD_RESET')) ?? '';
      expect(reset).toMatch(/^[A-Za-z0-9_-]{43}$/);
      await fresh.query(`/* ${label} */ SELECT * FROM identity.password_reset_challenge($1)`, [
        reset,
      ]);
      const resetSalt = newStaffSalt();
      resetKey = await deriveStaffKey('davetli-parola-2', resetSalt, CHEAP_KDF);
      expect(
        (
          await fresh.query(
            `/* ${label} */ SELECT identity.confirm_password_reset($1, $2, $3) AS ok`,
            [reset, resetSalt, resetKey],
          )
        ).rows,
      ).toEqual([{ ok: true }]);
      // A failing statement with the token as a parameter: the on-error setting applies.
      expect(
        await failure(
          fresh.query(`/* ${label} */ SELECT identity.enter_staff($1, $2::uuid::text)`, [
            token,
            'not-a-uuid',
          ]),
        ),
      ).toEqual({ code: '22P02' });
      // Control: another role's parameters do reach the log, on success and on error.
      await runtime.query('SELECT $1::text AS c', [canary]);
      expect(await failure(runtime.query('SELECT $1::uuid', [canary + '-error']))).toEqual({
        code: '22P02',
      });
    } finally {
      await fresh.end();
      await runtime.end();
      await mail.end();
      for (const name of Object.keys(settings))
        await su.query(`ALTER DATABASE ${db.name} RESET ${name}`);
    }
    let log = '';
    for (let i = 0; i < 50 && !(log.includes(canary + '-error') && log.includes(label)); i++) {
      const out = spawnSync('docker', ['logs', '--since', since, container], {
        encoding: 'utf8',
        maxBuffer: 256 * 1024 * 1024,
      });
      log = out.stdout + out.stderr;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    // Statement logging was on for qr_staff: its statements are there, their parameters are not.
    expect(log).toContain(`/* ${label} */ SELECT * FROM identity.login_verify`);
    expect(log).toContain(`/* ${label} */ SELECT identity.enter_staff($1, $2::uuid::text)`);
    expect(log).toContain(canary);
    expect(log).toContain(canary + '-error');
    expect(log).not.toContain(token);
    expect(log).not.toContain(key.toString('hex'));
    expect(log).not.toContain(boss.email);
    expect(log).toContain(`/* ${label} */ SELECT * FROM identity.accept_invitation`);
    expect(log).toContain(`/* ${label} */ SELECT identity.confirm_password_reset`);
    for (const secret of [invitation, reset, invitee])
      expect({ secret, logged: log.includes(secret) }).toEqual({ secret, logged: false });
    expect(log).not.toContain(joinKey.toString('hex'));
    expect(log).not.toContain(resetKey.toString('hex'));
  });

  it('never logs the parameters of qr_staff statements, whatever the database says', async () => {
    await su.query(`ALTER DATABASE ${db.name} SET log_parameter_max_length = -1`);
    await su.query(`ALTER DATABASE ${db.name} SET log_parameter_max_length_on_error = -1`);
    const fresh = await connect(db.staff);
    const runtime = await connect(db.runtime);
    try {
      const settings =
        "SELECT current_setting('log_parameter_max_length') AS ok, current_setting('log_parameter_max_length_on_error') AS err";
      expect((await fresh.query(settings)).rows).toEqual([{ ok: '0', err: '0' }]);
      const mail = await connect(db.mailer);
      try {
        expect((await mail.query(settings)).rows).toEqual([{ ok: '0', err: '0' }]);
      } finally {
        await mail.end();
      }
      // The database setting itself is in force for other roles.
      expect((await runtime.query(settings)).rows).toEqual([{ ok: '-1', err: '-1' }]);
      expect(await failure(fresh.query('SET log_parameter_max_length = -1'))).toEqual({
        code: '42501',
      });
    } finally {
      await fresh.end();
      await runtime.end();
    }
  });
});

describe('throttle', () => {
  it('slows guessing at one address from any connection without locking it, and bounds the trail', async () => {
    const victim = await member(su, b.tenantId, 'STAFF');
    const wrong = await deriveStaffKey('yanlis-parola-1234', newStaffSalt(), CHEAP_KDF);
    const verify = (key: Buffer) =>
      staff
        .query('SELECT * FROM identity.login_verify($1, $2, $3)', [
          victim.email,
          key,
          generateStaffToken(),
        ])
        .then((r) => r.rows);
    for (let i = 0; i < 25; i++) expect(await verify(wrong)).toEqual([]);
    const throttle = await su.query(
      'SELECT failures FROM identity.login_throttle WHERE email_hash = identity.digest($1, $2)',
      ['email', victim.email],
    );
    // From 20 failures on, one attempt per 3 seconds is compared: the rest fail unread.
    expect(throttle.rows).toEqual([{ failures: 20 }]);
    // Two events for 25 failures: the first, and reaching the throttle.
    const recorded = await su.query(
      `SELECT kind FROM identity.auth_events WHERE email_hash = identity.digest('email', $1) ORDER BY id`,
      [victim.email],
    );
    expect(recorded.rows.map((r) => r.kind)).toEqual(['LOGIN_FAILED', 'LOGIN_THROTTLED']);
    // The right password is refused too while throttled (no comparison at all)…
    const right = await deriveStaffKey(
      victim.password,
      (await challenge(victim.email)).salt,
      CHEAP_KDF,
    );
    expect(await verify(right)).toEqual([]);
    // …and accepted once the pause has passed: the account is slowed, never locked.
    await su.query(
      `UPDATE identity.login_throttle SET last_failure_at = now() - interval '4 seconds'
       WHERE email_hash = identity.digest('email', $1)`,
      [victim.email],
    );
    expect(await verify(right)).toHaveLength(1);
    expect(
      (
        await su.query(
          "SELECT count(*)::int AS n FROM identity.login_throttle WHERE email_hash = identity.digest('email', $1)",
          [victim.email],
        )
      ).rows,
    ).toEqual([{ n: 0 }]);
  });
});

describe('cost policy', () => {
  it('reports an account hashed with another cost for rehashing, which needs the password', async () => {
    const user = await member(su, b.tenantId, 'MANAGER');
    await su.query('UPDATE identity.kdf_policy SET log_n = 11');
    try {
      // Decoys follow the policy at once; the account keeps its own cost until rehashed.
      expect(await challenge('nobody-cost@example.com')).toMatchObject({ kdf_log_n: 11 });
      const old = await challenge(user.email);
      expect(old).toMatchObject({ kdf_log_n: 10 });
      const key = await deriveStaffKey(user.password, old.salt, CHEAP_KDF);
      const token = generateStaffToken();
      const opened = await staff.query('SELECT * FROM identity.login_verify($1, $2, $3)', [
        user.email,
        key,
        token,
      ]);
      expect(opened.rows).toEqual([expect.objectContaining({ rehash: true })]);
      const policy = { logN: 11, r: 8, p: 1 };
      const salt = newStaffSalt();
      const next = await deriveStaffKey(user.password, salt, policy);
      const rehash = (current: Buffer) =>
        inStaff(
          staff,
          token,
          async () =>
            (
              await staff.query('SELECT identity.rehash_staff_password($1, $2, $3) AS ok', [
                current,
                salt,
                next,
              ])
            ).rows[0].ok,
        );
      expect(await rehash(next)).toBe(false);
      expect(await rehash(key)).toBe(true);
      const now = await challenge(user.email);
      expect(now).toMatchObject({ kdf_log_n: 11 });
      expect(now.salt.equals(salt)).toBe(true);
      const again = await staff.query('SELECT * FROM identity.login_verify($1, $2, $3)', [
        user.email,
        await deriveStaffKey(user.password, now.salt, policy),
        generateStaffToken(),
      ]);
      expect(again.rows).toEqual([expect.objectContaining({ rehash: false })]);
      expect(await events(user.id)).toEqual(['LOGIN_OK', 'PASSWORD_REHASHED', 'LOGIN_OK']);
    } finally {
      await su.query('UPDATE identity.kdf_policy SET log_n = 10');
    }
  });
});

describe('migration window', () => {
  it('lets a later migration change identity objects in a reopened window, and only there (D4)', async () => {
    const later = await scratchDatabase();
    const dir = await mkdtemp(join(tmpdir(), 'qr-d4-'));
    const closeHere = async () => {
      const client = await connect(later.superuser);
      try {
        await closeMigrationWindow(client);
      } finally {
        await client.end();
      }
    };
    try {
      await cp(MIGRATIONS_DIR, dir, { recursive: true });
      await withMigrationWindow(() => migrate({ connectionString: later.owner, directory: dir }));
      // A follow-up release: replaces an identity function, adds one and hands it over.
      await writeFile(
        join(dir, '0099_identity_followup.sql'),
        `COMMENT ON TABLE identity.staff_users IS 'follow-up';
CREATE OR REPLACE FUNCTION identity.session_live(created_at timestamptz,
  last_seen_at timestamptz, revoked_at timestamptz) RETURNS boolean
LANGUAGE sql STABLE PARALLEL SAFE SET search_path = pg_catalog, pg_temp
AS $$
  SELECT revoked_at IS NULL
     AND last_seen_at > now() - interval '12 hours'
     AND created_at > now() - interval '30 days'
$$;
CREATE FUNCTION identity.followup() RETURNS integer
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp AS $$ SELECT 1 $$;
ALTER FUNCTION identity.followup() OWNER TO qr_identity;
REVOKE ALL ON FUNCTION identity.followup() FROM PUBLIC;
`,
      );
      // Closed window: the operator has not reopened it, so the release fails and changes nothing.
      await withMigrationWindow(async () => {
        await expect(migrate({ connectionString: later.owner, directory: dir })).rejects.toThrow(
          /0099_identity_followup\.sql failed: must be owner/,
        );
      }, false);
      // Reopened by the operator (provision --open-migration-window), applied, closed again.
      await withMigrationWindow(async () => {
        expect(await migrate({ connectionString: later.owner, directory: dir })).toMatchObject({
          applied: ['0099_identity_followup.sql'],
        });
        await closeHere();
      });
      const check = await connect(later.superuser);
      try {
        expect(
          (
            await check.query(
              `SELECT pg_get_userbyid(p.proowner) AS owner FROM pg_proc p
               WHERE p.oid = 'identity.followup()'::regprocedure`,
            )
          ).rows,
        ).toEqual([{ owner: 'qr_identity' }]);
      } finally {
        await check.end();
      }
      // A release that leaves an object with qr_owner cannot close the window quietly.
      await writeFile(join(dir, '0100_stray.sql'), 'CREATE TABLE identity.stray (id integer);\n');
      await withMigrationWindow(async () => {
        await migrate({ connectionString: later.owner, directory: dir });
        const error = await closeHere().then(
          () => null,
          (e: unknown) => e,
        );
        expect(error).toBeInstanceOf(MigrationWindowError);
        expect((error as MigrationWindowError).strays).toContain('relation identity.stray');
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
      await later.drop();
    }
  });
});

describe('tokens', () => {
  it('only a raw token opens a context: never its stored hash in any spelling', async () => {
    const s = await login(staff, boss);
    const hash = sha256(s.token);
    for (const forged of [
      hash.toString('hex'),
      hash.toString('base64url'),
      hash.toString('base64'),
      s.sessionId,
    ])
      expect(
        await inStaff(
          staff,
          forged,
          async () => (await staff.query('SELECT * FROM identity.staff_context()')).rows,
        ),
      ).toEqual([]);
  });
});
