import { createHash } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { deriveStaffKey, newStaffSalt, writeTenant, type WrittenTenant } from '../../src/index.js';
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
let a: WrittenTenant, boss: StaffUser, bossToken: string;
beforeAll(async () => {
  db = await scratchDatabase();
  await migrateScratch(db);
  owner = await connect(db.owner);
  su = await connect(db.superuser);
  staff = await connect(db.staff);
  mailer = await connect(db.mailer);
  a = await writeTenant(owner, smallTenant('a'));
  boss = await firstOwner(owner, a.tenantId);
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
const email = (label: string) =>
  `${label}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.com`;

const request = (address: string) =>
  staff.query('SELECT identity.request_password_reset($1)', [address]);
const confirm = async (token: string, password: string, client = staff) => {
  const salt = newStaffSalt();
  const key = await deriveStaffKey(password, salt, CHEAP_KDF);
  return (
    await client.query('SELECT identity.confirm_password_reset($1, $2, $3) AS ok', [
      token,
      salt,
      key,
    ])
  ).rows[0].ok as boolean;
};
const challenge = async (token: string) =>
  (await staff.query('SELECT email FROM identity.password_reset_challenge($1)', [token])).rows;

describe('the mail outbox', () => {
  it('is closed to qr_staff, with or without an OWNER session, and only qr_mailer claims it', async () => {
    await inStaff(staff, bossToken, () =>
      staff.query('SELECT * FROM identity.create_invitation($1, $2)', [email('kutu'), 'STAFF']),
    );
    const attempts = [
      'SELECT * FROM identity.mail_outbox',
      "INSERT INTO identity.mail_outbox (kind, recipient, token, reset_id, expires_at) VALUES ('PASSWORD_RESET', 'x@example.com', NULL, gen_random_uuid(), now())",
      'SELECT * FROM identity.claim_mail(10)',
      'SELECT identity.mail_sent(1)',
      'SELECT identity.purge_mail()',
      'SELECT identity.new_token()',
    ];
    for (const sql of attempts) {
      expect(await failure(staff.query(sql))).toEqual({ code: '42501' });
      expect(await inStaff(staff, bossToken, () => failure(staff.query(sql)))).toEqual({
        code: '42501',
      });
    }
    // qr_mailer: the three functions and nothing else, not even the outbox table itself.
    for (const sql of [
      'SELECT * FROM identity.mail_outbox',
      'SELECT * FROM identity.invitations',
      'SELECT * FROM identity.staff_users',
      'SELECT * FROM public.tenants',
      "SELECT * FROM identity.create_invitation('x@example.com', 'OWNER')",
      "SELECT identity.request_password_reset('x@example.com')",
      'SELECT identity.new_token()',
    ])
      expect(await failure(mailer.query(sql))).toMatchObject({ code: '42501' });
    const { rows } = await mailer.query('SELECT * FROM identity.claim_mail(100)');
    expect(rows.length).toBeGreaterThanOrEqual(1);
  });

  it('exposes no function to qr_staff that returns a token or stores a caller-chosen one', async () => {
    const { rows } = await su.query<{ name: string; args: string[]; out: string[] }>(
      `SELECT p.proname AS name,
              coalesce(p.proargnames, '{}') AS args,
              array_remove(array_agg(DISTINCT o.name), NULL) AS out
       FROM pg_proc AS p
       LEFT JOIN LATERAL unnest(coalesce(p.proargnames, '{}'), coalesce(p.proargmodes, '{}'))
         AS o(name, mode) ON o.mode IN ('o', 't', 'b')
       WHERE p.pronamespace = 'identity'::regnamespace
         AND has_function_privilege('qr_staff', p.oid, 'EXECUTE')
       GROUP BY p.oid, p.proname, p.proargnames`,
    );
    for (const fn of rows) expect(fn.out.filter((n) => /token|secret/.test(n))).toEqual([]);
    const byName = Object.fromEntries(rows.map((r) => [r.name, r.args]));
    expect(byName.create_invitation?.slice(0, 2)).toEqual(['invitee', 'invited_role']);
    expect(byName.request_password_reset).toEqual(['email']);
    // The functions that take an invitation or reset token only look up its hash. Session tokens:
    // enter_staff and enter_staff_passive look one up; login_verify stores the API's, but only for
    // the right password.
    const takers = rows
      .filter((r) => r.args.includes('token'))
      .map((r) => r.name)
      .sort();
    expect(takers).toEqual([
      'accept_invitation',
      'confirm_password_reset',
      'enter_staff',
      'enter_staff_passive',
      'invitation_challenge',
      'join_invitation',
      'login_verify',
      'password_reset_challenge',
    ]);
  });

  it('retries a failed delivery after a backoff, erases sent tokens and purges what is useless', async () => {
    const address = (await member(su, a.tenantId, 'STAFF')).email;
    await request(address);
    const claim = () =>
      mailer.query<{ id: string; token: string; attempts: number }>(
        'SELECT id::text AS id, token, attempts FROM identity.claim_mail(10, $1)',
        [address],
      );
    const first = (await claim()).rows;
    expect(first).toEqual([{ id: expect.any(String), token: expect.any(String), attempts: 1 }]);
    // Not sent (the delivery failed): not handed out again until the backoff passed.
    expect((await claim()).rows).toEqual([]);
    await su.query(
      "UPDATE identity.mail_outbox SET next_attempt_at = now() - interval '1 second' WHERE recipient = $1",
      [address],
    );
    const second = (await claim()).rows;
    expect(second).toEqual([{ id: first[0]!.id, token: first[0]!.token, attempts: 2 }]);
    expect(
      (await mailer.query('SELECT identity.mail_sent($1::bigint) AS ok', [first[0]!.id])).rows,
    ).toEqual([{ ok: true }]);
    const row = (
      await su.query('SELECT token, sent_at FROM identity.mail_outbox WHERE id = $1', [
        first[0]!.id,
      ])
    ).rows[0];
    expect(row.token).toBeNull();
    expect(row.sent_at).not.toBeNull();
    // A newer reset revokes the older one; the older's mail is never handed out and purge
    // erases its token.
    await request(address);
    await request(address);
    const due = (await claim()).rows;
    expect(due).toHaveLength(1);
    const left = await su.query(
      'SELECT count(*)::int AS n FROM identity.mail_outbox WHERE recipient = $1 AND token IS NOT NULL',
      [address],
    );
    expect(left.rows[0].n).toBe(2);
    await mailer.query('SELECT identity.purge_mail()');
    const after = await su.query(
      'SELECT count(*)::int AS n FROM identity.mail_outbox WHERE recipient = $1 AND token IS NOT NULL',
      [address],
    );
    expect(after.rows[0].n).toBe(1);
  });
});

describe('password reset', () => {
  it('issues one open token per account, three an hour, and nothing for unknown or disabled addresses', async () => {
    const user = await member(su, a.tenantId, 'STAFF');
    const unknown = email('kimse');
    expect((await request(unknown)).rows).toHaveLength(1);
    expect(await readMail(mailer, unknown)).toBeNull();
    await request(' ' + user.email.toUpperCase() + ' ');
    const first = await readMail(mailer, user.email);
    await request(user.email);
    const second = await readMail(mailer, user.email);
    expect(first).not.toBeNull();
    expect(second).not.toBeNull();
    expect(await challenge(first!)).toEqual([]);
    expect(await challenge(second!)).toEqual([{ email: user.email }]);
    const stored = await su.query(
      'SELECT token_hash FROM identity.password_resets WHERE user_id = $1 ORDER BY created_at',
      [user.id],
    );
    expect(stored.rows[1].token_hash.equals(sha256(second!))).toBe(true);
    await request(user.email);
    expect(await readMail(mailer, user.email)).not.toBeNull();
    await request(user.email);
    expect(await readMail(mailer, user.email)).toBeNull();
    const disabled = await member(su, a.tenantId, 'STAFF');
    await owner.query('SELECT identity.disable_staff_user($1)', [disabled.id]);
    await request(disabled.email);
    expect(await readMail(mailer, disabled.email)).toBeNull();
  });

  it('sets the password once, ends every session, and expires after an hour', async () => {
    const user = await member(su, a.tenantId, 'STAFF');
    const sessions = [await login(staff, user), await login(staff, user)];
    await request(user.email);
    const token = (await readMail(mailer, user.email))!;
    const password = passwordFor('yeni');
    expect(await confirm(token, password)).toBe(true);
    expect(await confirm(token, passwordFor('tekrar'))).toBe(false);
    for (const s of sessions)
      expect(
        await inStaff(
          staff,
          s.token,
          async () => (await staff.query('SELECT * FROM identity.staff_context()')).rows,
        ),
      ).toEqual([]);
    expect((await login(staff, { ...user, password })).userId).toBe(user.id);
    await request(user.email);
    const late = (await readMail(mailer, user.email))!;
    await su.query(
      "UPDATE identity.password_resets SET expires_at = created_at + interval '1 microsecond' WHERE token_hash = $1",
      [sha256(late)],
    );
    expect(await confirm(late, passwordFor('gec'))).toBe(false);
  });

  it('is closed by a password change: an open reset stops working', async () => {
    const user = await member(su, a.tenantId, 'STAFF');
    await request(user.email);
    const token = (await readMail(mailer, user.email))!;
    expect(await challenge(token)).toEqual([{ email: user.email }]);
    const session = await login(staff, user);
    const salt = (
      await su.query('SELECT password_salt FROM identity.staff_users WHERE id = $1', [user.id])
    ).rows[0].password_salt as Buffer;
    const current = await deriveStaffKey(user.password, salt, CHEAP_KDF);
    const newSalt = newStaffSalt();
    const next = await deriveStaffKey(passwordFor('degisti'), newSalt, CHEAP_KDF);
    const changed = await inStaff(staff, session.token, () =>
      staff.query('SELECT identity.change_staff_password($1, $2, $3) AS ok', [
        current,
        newSalt,
        next,
      ]),
    );
    expect(changed.rows).toEqual([{ ok: true }]);
    expect(await challenge(token)).toEqual([]);
    expect(await confirm(token, passwordFor('saldirgan'))).toBe(false);
  });

  it('locks the account before the reset when confirming, as a request does: no deadlock', async () => {
    const user = await member(su, a.tenantId, 'STAFF');
    await request(user.email);
    const token = (await readMail(mailer, user.email))!;
    const holder = await connect(db.superuser);
    const confirming = await connect(db.staff);
    const requesting = await connect(db.staff);
    const probe = await connect(db.superuser);
    try {
      await holder.query('BEGIN');
      await holder.query('SELECT 1 FROM identity.staff_users WHERE id = $1 FOR NO KEY UPDATE', [
        user.id,
      ]);
      const confirmed = confirm(token, passwordFor('sira'), confirming);
      await new Promise((resolve) => setTimeout(resolve, 200));
      // Waiting for the account, the confirmation holds no lock on the reset yet.
      await probe.query('BEGIN');
      expect(
        await failure(
          probe.query(
            'SELECT 1 FROM identity.password_resets WHERE token_hash = $1 FOR UPDATE NOWAIT',
            [sha256(token)],
          ),
        ),
      ).toBeNull();
      await probe.query('ROLLBACK');
      const requested = requesting.query('SELECT identity.request_password_reset($1)', [
        user.email,
      ]);
      await new Promise((resolve) => setTimeout(resolve, 100));
      await holder.query('COMMIT');
      const outcomes = await Promise.allSettled([confirmed, requested]);
      expect(outcomes.map((o) => o.status)).toEqual(['fulfilled', 'fulfilled']);
    } finally {
      await holder.end();
      await confirming.end();
      await requesting.end();
      await probe.end();
    }
  });
});
