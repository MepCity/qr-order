import { createHash } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  deriveStaffKey,
  generateStaffToken,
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
  smallTenant,
  type StaffUser,
} from './staff-support.js';
import { connect, migrateScratch, scratchDatabase, type Scratch } from './support.js';

let db: Scratch, owner: pg.Client, su: pg.Client, staff: pg.Client, mailer: pg.Client;
let a: WrittenTenant, b: WrittenTenant, boss: StaffUser, bossB: StaffUser;
let bossToken: string;
beforeAll(async () => {
  db = await scratchDatabase();
  await migrateScratch(db);
  owner = await connect(db.owner);
  su = await connect(db.superuser);
  staff = await connect(db.staff);
  mailer = await connect(db.mailer);
  a = await writeTenant(owner, smallTenant('a'));
  b = await writeTenant(owner, smallTenant('b'));
  boss = await firstOwner(owner, a.tenantId);
  bossB = await firstOwner(owner, b.tenantId);
  bossToken = (await login(staff, boss)).token;
});
afterAll(async () => {
  await mailer?.end();
  await staff?.end();
  await su?.end();
  await owner?.end();
  await db?.drop();
});

const sha256 = (value: string) => createHash('sha256').update(value).digest();
const asBoss = <T>(fn: () => Promise<T>) => inStaff(staff, bossToken, fn);
const email = (label: string) =>
  `${label}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.com`;

/** Invites through the staff function and reads the token from the mail, as its holder would. */
async function invite(address: string, role = 'STAFF', token = bossToken) {
  const { rows } = await inStaff(staff, token, () =>
    staff.query<{ id: string }>('SELECT * FROM identity.create_invitation($1, $2)', [
      address,
      role,
    ]),
  );
  const secret = await readMail(mailer, address, 'INVITATION');
  if (!secret) throw new Error('no invitation mail for ' + address);
  return { id: rows[0]!.id, token: secret, row: rows[0]! };
}

async function accept(token: string, password = passwordFor('yeni'), name = 'Yeni') {
  const salt = newStaffSalt();
  const key = await deriveStaffKey(password, salt, CHEAP_KDF);
  return (
    await staff.query('SELECT * FROM identity.accept_invitation($1, $2, $3, $4)', [
      token,
      name,
      salt,
      key,
    ])
  ).rows;
}

const usable = async (token: string) =>
  (await staff.query('SELECT * FROM identity.invitation_challenge($1)', [token])).rows.length === 1;

describe('members', () => {
  it('are listed and changed by an OWNER only, in its own tenant, with versions', async () => {
    const manager = await member(su, a.tenantId, 'MANAGER');
    const clerk = await member(su, a.tenantId, 'STAFF');
    const listed = await asBoss(
      async () => (await staff.query('SELECT * FROM identity.list_members()')).rows,
    );
    expect(listed.map((r) => r.user_id).sort()).toEqual([boss.id, manager.id, clerk.id].sort());
    expect(listed.some((r) => r.user_id === bossB.id)).toBe(false);
    const managerToken = (await login(staff, manager)).token;
    expect(
      await inStaff(staff, managerToken, () =>
        failure(staff.query('SELECT * FROM identity.list_members()')),
      ),
    ).toEqual({ code: '42501' });
    expect(
      await asBoss(
        async () =>
          (
            await staff.query('SELECT identity.set_member_role($1, $2, 1) AS ok', [
              bossB.id,
              'STAFF',
            ])
          ).rows,
      ),
    ).toEqual([{ ok: false }]);
    expect(
      await asBoss(() =>
        failure(staff.query('SELECT identity.set_member_role($1, $2, 7)', [clerk.id, 'MANAGER'])),
      ),
    ).toEqual({ code: '23514', constraint: 'memberships_version' });
    await asBoss(() =>
      staff.query('SELECT identity.set_member_role($1, $2, 1)', [clerk.id, 'MANAGER']),
    );
    const roleOf = async () =>
      (
        await asBoss(() =>
          staff.query('SELECT role, version FROM identity.list_members($1)', [clerk.id]),
        )
      ).rows;
    expect(await roleOf()).toEqual([{ role: 'MANAGER', version: 2 }]);
    // The same role again: true, but no new version and no audit row.
    const trail = async () =>
      (
        await su.query(
          "SELECT count(*)::int AS n FROM identity.audit_log WHERE entity = 'memberships' AND entity_id LIKE '%' || $1",
          [clerk.id],
        )
      ).rows[0].n as number;
    const before = await trail();
    expect(
      await asBoss(
        async () =>
          (
            await staff.query('SELECT identity.set_member_role($1, $2, 2) AS ok', [
              clerk.id,
              'MANAGER',
            ])
          ).rows,
      ),
    ).toEqual([{ ok: true }]);
    expect(await roleOf()).toEqual([{ role: 'MANAGER', version: 2 }]);
    expect(await trail()).toBe(before);
    expect(
      await asBoss(
        async () =>
          (await staff.query('SELECT identity.revoke_member($1, 2) AS ok', [clerk.id])).rows,
      ),
    ).toEqual([{ ok: true }]);
  });
});

describe('invitations', () => {
  it('never take or return a token; the mail role alone reads it, and the database keeps its hash', async () => {
    const address = email('davet');
    const first = await invite(address.toUpperCase());
    expect(Object.keys(first.row).sort()).toEqual([
      'accepted_at',
      'created_at',
      'email',
      'expires_at',
      'id',
      'invited_by',
      'revoked_at',
      'role',
    ]);
    const second = await invite(address, 'MANAGER');
    const { rows } = await su.query(
      'SELECT id, token_hash, revoked_at FROM identity.invitations WHERE email = $1 ORDER BY created_at',
      [address],
    );
    expect(rows.map((r) => [r.id, r.revoked_at !== null])).toEqual([
      [first.id, true],
      [second.id, false],
    ]);
    expect(rows[1].token_hash.equals(sha256(second.token))).toBe(true);
    // Delivered: the outbox keeps no token.
    const outbox = JSON.stringify(
      (await su.query('SELECT * FROM identity.mail_outbox WHERE recipient = $1', [address])).rows,
    );
    expect(outbox).not.toContain(second.token);
    // A caller-chosen token has no way in: the old signature is gone.
    expect(
      await asBoss(() =>
        failure(
          staff.query('SELECT * FROM identity.create_invitation($1, $2, $3)', [
            email('x'),
            'OWNER',
            generateStaffToken(),
          ]),
        ),
      ),
    ).toEqual({ code: '42883' });
    // The trail and the list never carry the token or its hash.
    for (const dump of [
      JSON.stringify(
        (await su.query("SELECT * FROM identity.audit_log WHERE entity = 'invitations'")).rows,
      ),
      JSON.stringify(
        await asBoss(
          async () => (await staff.query('SELECT * FROM identity.list_invitations()')).rows,
        ),
      ),
    ]) {
      expect(dump).toContain(second.id);
      expect(dump).not.toContain(second.token);
      expect(dump).not.toContain('token_hash');
      expect(dump).not.toContain(sha256(second.token).toString('hex'));
    }
    expect(await usable(first.token)).toBe(false);
    expect(
      await asBoss(() =>
        failure(
          staff.query('SELECT * FROM identity.create_invitation($1, $2)', [boss.email, 'STAFF']),
        ),
      ),
    ).toEqual({ code: '23505', constraint: 'invitations_member' });
  });

  it('make a new account without a session; an existing account joins only while signed in', async () => {
    const address = email('yeni');
    const { token } = await invite(address, 'MANAGER');
    expect(
      (await staff.query('SELECT * FROM identity.invitation_challenge($1)', [token])).rows,
    ).toEqual([expect.objectContaining({ email: address, role: 'MANAGER', new_account: true })]);
    expect(
      await failure(
        staff.query('SELECT * FROM identity.accept_invitation($1, NULL, NULL, NULL)', [token]),
      ),
    ).toEqual({ code: '23502', constraint: 'invitations_password_required' });
    const password = passwordFor('yeni');
    expect(await accept(token, password)).toEqual([
      { user_id: expect.any(String), tenant_id: a.tenantId, role: 'MANAGER' },
    ]);
    expect(await accept(token, password)).toEqual([]);
    const created = (
      await su.query('SELECT id FROM identity.staff_users WHERE email = $1', [address])
    ).rows[0];
    const account = { id: created.id as string, email: address, password };
    const verifier = async () =>
      (
        await su.query('SELECT password_verifier FROM identity.staff_users WHERE id = $1', [
          account.id,
        ])
      ).rows[0].password_verifier as Buffer;
    const before = await verifier();

    // Invited to tenant B: the token alone is refused, another account's session gets nothing,
    // no session is refused, and the account's own session joins.
    const bToken = (await login(staff, bossB)).token;
    const toB = await invite(address, 'STAFF', bToken);
    expect(
      (await staff.query('SELECT new_account FROM identity.invitation_challenge($1)', [toB.token]))
        .rows,
    ).toEqual([{ new_account: false }]);
    expect(
      await failure(
        staff.query('SELECT * FROM identity.accept_invitation($1, $2, $3, $4)', [
          toB.token,
          'X',
          newStaffSalt(),
          Buffer.alloc(32),
        ]),
      ),
    ).toEqual({ code: '23505', constraint: 'invitations_sign_in_required' });
    expect(
      await failure(staff.query('SELECT * FROM identity.join_invitation($1)', [toB.token])),
    ).toEqual({ code: '42501' });
    expect(
      await asBoss(
        async () =>
          (await staff.query('SELECT * FROM identity.join_invitation($1)', [toB.token])).rows,
      ),
    ).toEqual([]);
    const own = (await login(staff, account)).token;
    expect(
      await inStaff(
        staff,
        own,
        async () =>
          (await staff.query('SELECT * FROM identity.join_invitation($1)', [toB.token])).rows,
      ),
    ).toEqual([{ tenant_id: b.tenantId, role: 'STAFF' }]);
    expect((await verifier()).equals(before)).toBe(true);
    expect(
      (
        await su.query(
          "SELECT kind, tenant_id FROM identity.auth_events WHERE user_id = $1 AND kind IN ('USER_CREATED', 'INVITATION_ACCEPTED') ORDER BY id",
          [account.id],
        )
      ).rows,
    ).toEqual([
      { kind: 'USER_CREATED', tenant_id: a.tenantId },
      { kind: 'INVITATION_ACCEPTED', tenant_id: a.tenantId },
      { kind: 'INVITATION_ACCEPTED', tenant_id: b.tenantId },
    ]);
  });

  it('are unusable once expired or revoked, and die with their inviter’s ownership or account', async () => {
    const expired = await invite(email('eski'));
    await su.query(
      "UPDATE identity.invitations SET expires_at = created_at + interval '1 microsecond' WHERE id = $1",
      [expired.id],
    );
    expect(await usable(expired.token)).toBe(false);
    expect(await accept(expired.token)).toEqual([]);

    const revoked = await invite(email('geri'));
    const revoke = async (id: string, token = bossToken) =>
      (
        await inStaff(staff, token, () =>
          staff.query('SELECT identity.revoke_invitation($1) AS ok', [id]),
        )
      ).rows;
    expect(await revoke(revoked.id)).toEqual([{ ok: true }]);
    expect(await revoke(revoked.id)).toEqual([{ ok: false }]);
    expect(await accept(revoked.token)).toEqual([]);
    const other = await invite(email('baska'));
    expect(await revoke(other.id, (await login(staff, bossB)).token)).toEqual([{ ok: false }]);

    // Demotion and revocation of the inviter revoke its open invitations for good: promoting it
    // back does not revive them.
    for (const leave of ['demote', 'revoke'] as const) {
      const deputy = await member(su, a.tenantId, 'OWNER');
      const deputyToken = (await login(staff, deputy)).token;
      const byDeputy = await invite(email('vekil'), 'OWNER', deputyToken);
      expect(await usable(byDeputy.token)).toBe(true);
      await asBoss(() =>
        leave === 'demote'
          ? staff.query('SELECT identity.set_member_role($1, $2)', [deputy.id, 'STAFF'])
          : staff.query('SELECT identity.revoke_member($1)', [deputy.id]),
      );
      const state = await su.query('SELECT revoked_at FROM identity.invitations WHERE id = $1', [
        byDeputy.id,
      ]);
      expect(state.rows[0].revoked_at).not.toBeNull();
      if (leave === 'demote')
        await asBoss(() =>
          staff.query('SELECT identity.set_member_role($1, $2)', [deputy.id, 'OWNER']),
        );
      expect(await usable(byDeputy.token)).toBe(false);
      expect(await accept(byDeputy.token)).toEqual([]);
    }
    // A disabled inviter: the same.
    const deputy = await member(su, a.tenantId, 'OWNER');
    const byDisabled = await invite(email('kapali'), 'STAFF', (await login(staff, deputy)).token);
    await owner.query('SELECT identity.disable_staff_user($1)', [deputy.id]);
    expect(
      (await su.query('SELECT revoked_at FROM identity.invitations WHERE id = $1', [byDisabled.id]))
        .rows[0].revoked_at,
    ).not.toBeNull();

    const outcast = await member(su, b.tenantId, 'STAFF');
    const toOutcast = await invite(outcast.email);
    await owner.query('SELECT identity.disable_staff_user($1)', [outcast.id]);
    expect(await usable(toOutcast.token)).toBe(false);
    for (const token of ['', 'short', generateStaffToken()]) {
      expect(await usable(token)).toBe(false);
      expect(await accept(token)).toEqual([]);
    }
  });

  it('are bounded per tenant: 50 an hour and 100 pending (invitations_limit)', async () => {
    const c = await writeTenant(owner, smallTenant('c'));
    const bossC = await firstOwner(owner, c.tenantId);
    const cToken = (await login(staff, bossC)).token;
    const create = (address: string) =>
      inStaff(staff, cToken, () =>
        failure(
          staff.query('SELECT * FROM identity.create_invitation($1, $2)', [address, 'STAFF']),
        ),
      );
    const seed = (count: number, hoursAgo: number) =>
      su.query(
        `INSERT INTO identity.invitations (tenant_id, email, role, invited_by, token_hash,
           created_at, expires_at)
         SELECT $1, 'seed-' || $3::int || '-' || n || '@example.com', 'STAFF', $2,
           sha256(convert_to(gen_random_uuid()::text, 'UTF8')),
           now() - make_interval(hours => $3::int), now() + interval '1 hour'
         FROM generate_series(1, $4::int) AS n`,
        [c.tenantId, bossC.id, hoursAgo, count],
      );
    await seed(49, 0);
    expect(await create(email('limit'))).toBeNull();
    expect(await create(email('limit'))).toEqual({
      code: '54000',
      constraint: 'invitations_limit',
    });
    // An hour later the rate allows more, until 100 are pending.
    await su.query(
      `UPDATE identity.invitations
       SET created_at = created_at - interval '2 hours',
           expires_at = least(expires_at, created_at + interval '70 hours')
       WHERE tenant_id = $1`,
      [c.tenantId],
    );
    await seed(50, 3);
    expect(await create(email('limit'))).toEqual({
      code: '54000',
      constraint: 'invitations_limit',
    });
    // Revoking one makes room.
    const { rows } = await su.query(
      'SELECT id FROM identity.invitations WHERE tenant_id = $1 AND revoked_at IS NULL LIMIT 1',
      [c.tenantId],
    );
    await inStaff(staff, cToken, () =>
      staff.query('SELECT identity.revoke_invitation($1)', [rows[0].id]),
    );
    expect(await create(email('limit'))).toBeNull();
  });

  it('are read one by id, however old, by an OWNER of their own tenant only (get_invitation)', async () => {
    const d = await writeTenant(owner, smallTenant('d'));
    const bossD = await firstOwner(owner, d.tenantId);
    const dToken = (await login(staff, bossD)).token;
    const earliest = await invite(email('ilk'), 'MANAGER', dToken);
    // 200 later ones, seeded as the superuser (create_invitation allows 50 an hour): the earliest
    // falls out of list_invitations, which shows the 200 latest.
    await su.query(
      `INSERT INTO identity.invitations (tenant_id, email, role, invited_by, token_hash,
         created_at, expires_at, revoked_at)
       SELECT $1, 'later-' || n || '@example.com', 'STAFF', $2,
         sha256(convert_to(gen_random_uuid()::text, 'UTF8')),
         now() + make_interval(secs => n), now() + make_interval(secs => n) + interval '1 hour',
         now() + make_interval(secs => n)
       FROM generate_series(1, 200) AS n`,
      [d.tenantId, bossD.id],
    );
    const inD = <T>(fn: () => Promise<T>) => inStaff(staff, dToken, fn);
    const listed = await inD(
      async () => (await staff.query('SELECT id FROM identity.list_invitations()')).rows,
    );
    expect(listed).toHaveLength(200);
    expect(listed.some((r) => r.id === earliest.id)).toBe(false);
    const read = await inD(
      async () =>
        (await staff.query('SELECT * FROM identity.get_invitation($1)', [earliest.id])).rows,
    );
    expect(read).toEqual([earliest.row]);
    expect(Object.keys(read[0]).sort()).toEqual(Object.keys(earliest.row).sort());
    // Another tenant's OWNER sees no row; a MANAGER of the tenant is refused; nobody gets a token.
    expect(
      await asBoss(
        async () =>
          (await staff.query('SELECT * FROM identity.get_invitation($1)', [earliest.id])).rows,
      ),
    ).toEqual([]);
    const manager = await member(su, d.tenantId, 'MANAGER');
    expect(
      await inStaff(staff, (await login(staff, manager)).token, () =>
        failure(staff.query('SELECT * FROM identity.get_invitation($1)', [earliest.id])),
      ),
    ).toEqual({ code: '42501' });
    expect(
      await failure(staff.query('SELECT * FROM identity.get_invitation($1)', [earliest.id])),
    ).toEqual({ code: '42501' });
    expect(JSON.stringify(read)).not.toContain(earliest.token);
  });

  it('are accepted exactly once by two concurrent callers', async () => {
    const address = email('yaris');
    const { token } = await invite(address);
    const salt = newStaffSalt();
    const key = await deriveStaffKey(passwordFor('yaris'), salt, CHEAP_KDF);
    const one = await connect(db.staff);
    const two = await connect(db.staff);
    try {
      await one.query('BEGIN');
      await two.query('BEGIN');
      const sql = 'SELECT * FROM identity.accept_invitation($1, $2, $3, $4)';
      const first = await one.query(sql, [token, 'Bir', salt, key]);
      const second = two.query(sql, [token, 'Iki', salt, key]);
      await new Promise((resolve) => setTimeout(resolve, 200));
      await one.query('COMMIT');
      const late = await second;
      await two.query('COMMIT');
      expect([first.rows.length, late.rows.length]).toEqual([1, 0]);
    } finally {
      await one.end();
      await two.end();
    }
  });

  it('lose to a concurrent demotion of the inviter: the accept waits, then finds it revoked', async () => {
    const deputy = await member(su, a.tenantId, 'OWNER');
    const { token } = await invite(email('yarisan'), 'OWNER', (await login(staff, deputy)).token);
    const salt = newStaffSalt();
    const key = await deriveStaffKey(passwordFor('yarisan'), salt, CHEAP_KDF);
    const demoter = await connect(db.staff);
    const accepter = await connect(db.staff);
    try {
      await demoter.query('BEGIN');
      await demoter.query('SELECT * FROM identity.enter_staff($1, NULL)', [bossToken]);
      await demoter.query('SELECT identity.set_member_role($1, $2)', [deputy.id, 'STAFF']);
      const accepting = accepter.query('SELECT * FROM identity.accept_invitation($1, $2, $3, $4)', [
        token,
        'Yaris',
        salt,
        key,
      ]);
      await new Promise((resolve) => setTimeout(resolve, 200));
      await demoter.query('COMMIT');
      expect((await accepting).rows).toEqual([]);
    } finally {
      await demoter.end();
      await accepter.end();
    }
  });
});
