import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  adminCall,
  createMember,
  createOwner,
  loginStaff,
  readMail,
  useAdminApi,
} from './admin-support.js';
import { fixture } from './support.js';

const { api, su } = useAdminApi();

/** The token of the mail the database queued for `to`, read through the mail role. */
async function mailTo(to: string, kind?: 'INVITATION' | 'PASSWORD_RESET'): Promise<string> {
  const token = await readMail(to, kind);
  if (token === null) throw new Error('no mail for ' + to);
  return token;
}
const address = (label: string) => `${label}-${randomUUID().slice(0, 8)}@example.com`;
const strong = () => 'yeni-parola-' + randomUUID().slice(0, 12);

async function tenantWithOwner() {
  const { tenant } = await fixture(api);
  const owner = await createOwner(api, tenant);
  const { token } = await loginStaff(api, owner);
  return { tenant, owner, cookie: token };
}

describe('K4 staff management', () => {
  it('is OWNER only: managers and staff get 403 on every route, other tenants 404', async () => {
    const a = await tenantWithOwner();
    const b = await tenantWithOwner();
    const manager = await createMember(su, a.tenant, 'MANAGER');
    const clerk = await createMember(su, a.tenant, 'STAFF');
    const memberB = await createMember(su, b.tenant, 'STAFF');
    const invitationB = (
      await adminCall(api, 'POST', 'invitations', {
        cookie: b.cookie,
        body: { email: address('b'), role: 'STAFF' },
      })
    ).data;
    for (const account of [manager, clerk]) {
      const { token } = await loginStaff(api, account);
      for (const [method, path, body] of [
        ['GET', 'staff', undefined],
        ['GET', `staff/${clerk.id}`, undefined],
        ['PATCH', `staff/${clerk.id}`, { role: 'MANAGER' }],
        ['POST', `staff/${clerk.id}/revoke`, undefined],
        ['GET', 'invitations', undefined],
        ['POST', 'invitations', { email: address('x'), role: 'STAFF' }],
        ['POST', `invitations/${invitationB.id}/revoke`, undefined],
      ] as const) {
        const r = await adminCall(api, method, path, {
          cookie: token,
          body,
          headers: { 'If-Match': '"1"' },
        });
        expect({ method, path, status: r.status, code: r.data?.message }).toEqual({
          method,
          path,
          status: 403,
          code: 'PERMISSION_DENIED',
        });
      }
    }
    const list = await adminCall(api, 'GET', 'staff', { cookie: a.cookie });
    expect(list.status).toBe(200);
    expect(list.data.items.map((m: { userId: string }) => m.userId).sort()).toEqual(
      [a.owner.id, manager.id, clerk.id].sort(),
    );
    expect(list.data.items[0]).toEqual({
      userId: expect.any(String),
      email: expect.any(String),
      displayName: expect.any(String),
      role: expect.any(String),
      state: 'ACTIVE',
      joinedAt: expect.any(String),
      // Everyone listed has logged in above, with tenant A selected.
      lastSeenAt: expect.any(String),
      version: 1,
    });
    // Tenant B's member and invitation do not exist for tenant A's owner.
    for (const [method, path, body] of [
      ['GET', `staff/${memberB.id}`, undefined],
      ['PATCH', `staff/${memberB.id}`, { role: 'MANAGER' }],
      ['POST', `staff/${memberB.id}/revoke`, undefined],
      ['POST', `invitations/${invitationB.id}/revoke`, undefined],
    ] as const) {
      const r = await adminCall(api, method, path, {
        cookie: a.cookie,
        body,
        headers: { 'If-Match': '"1"' },
      });
      expect({ path, status: r.status, code: r.data?.message }).toEqual({
        path,
        status: 404,
        code: 'NOT_FOUND',
      });
    }
    const invitationsA = await adminCall(api, 'GET', 'invitations', { cookie: a.cookie });
    expect(invitationsA.data.items).toEqual([]);
  });

  it('changes roles with If-Match and revokes, never the owner itself', async () => {
    const a = await tenantWithOwner();
    const clerk = await createMember(su, a.tenant, 'STAFF');
    const { token: clerkCookie } = await loginStaff(api, clerk);
    const got = await adminCall(api, 'GET', `staff/${clerk.id}`, { cookie: a.cookie });
    expect([got.status, got.headers.get('etag'), got.data.lastSeenAt]).toEqual([
      200,
      '"1"',
      expect.any(String),
    ]);
    const path = `staff/${clerk.id}`;
    const body = { role: 'MANAGER' };
    expect((await adminCall(api, 'PATCH', path, { cookie: a.cookie, body })).status).toBe(428);
    const stale = await adminCall(api, 'PATCH', path, {
      cookie: a.cookie,
      body,
      headers: { 'If-Match': '"9"' },
    });
    expect([stale.status, stale.data.message]).toEqual([412, 'VERSION_MISMATCH']);
    const bad = await adminCall(api, 'PATCH', path, {
      cookie: a.cookie,
      body: { role: 'ADMIN' },
      headers: { 'If-Match': '"1"' },
    });
    expect(bad.status).toBe(400);
    const changed = await adminCall(api, 'PATCH', path, {
      cookie: a.cookie,
      body,
      headers: { 'If-Match': '"1"' },
    });
    expect([changed.status, changed.headers.get('etag'), changed.data.role]).toEqual([
      200,
      '"2"',
      'MANAGER',
    ]);
    // The member's next request runs with the new role.
    const me = await adminCall(api, 'GET', 'auth/me', { cookie: clerkCookie });
    expect(me.data.role).toBe('MANAGER');
    // The same role again changes nothing: same version, no audit row.
    const same = await adminCall(api, 'PATCH', path, {
      cookie: a.cookie,
      body,
      headers: { 'If-Match': '"2"' },
    });
    expect([same.status, same.headers.get('etag'), same.data.role]).toEqual([
      200,
      '"2"',
      'MANAGER',
    ]);
    const self = await adminCall(api, 'PATCH', `staff/${a.owner.id}`, {
      cookie: a.cookie,
      body: { role: 'STAFF' },
      headers: { 'If-Match': '"1"' },
    });
    expect([self.status, self.data.message]).toEqual([403, 'PERMISSION_DENIED']);
    const revoked = await adminCall(api, 'POST', `staff/${clerk.id}/revoke`, {
      cookie: a.cookie,
      headers: { 'If-Match': '"2"' },
    });
    expect(revoked.status).toBe(204);
    expect((await adminCall(api, 'GET', 'brands', { cookie: clerkCookie })).status).toBe(403);
    const again = await adminCall(api, 'POST', `staff/${clerk.id}/revoke`, {
      cookie: a.cookie,
      headers: { 'If-Match': '"2"' },
    });
    expect(again.status).toBe(404);
    const trail = await su.query(
      "SELECT action, before, after FROM identity.audit_log WHERE tenant_id = $1 AND entity = 'memberships' AND entity_id = $2 ORDER BY id",
      [a.tenant, clerk.id],
    );
    expect(trail.rows.slice(1)).toEqual([
      { action: 'UPDATE', before: { role: 'STAFF' }, after: { role: 'MANAGER' } },
      { action: 'UPDATE', before: { revoked_at: null }, after: { revoked_at: expect.any(String) } },
    ]);
  });

  it('keeps an owner when two owners demote each other at once', async () => {
    const a = await tenantWithOwner();
    const second = await createMember(su, a.tenant, 'OWNER');
    const { token: secondCookie } = await loginStaff(api, second);
    const [one, two] = await Promise.all([
      adminCall(api, 'PATCH', `staff/${second.id}`, {
        cookie: a.cookie,
        body: { role: 'STAFF' },
        headers: { 'If-Match': '"1"' },
      }),
      adminCall(api, 'PATCH', `staff/${a.owner.id}`, {
        cookie: secondCookie,
        body: { role: 'STAFF' },
        headers: { 'If-Match': '"1"' },
      }),
    ]);
    expect([one.status, two.status].sort()).toEqual([200, 403]);
    const owners = await su.query(
      "SELECT count(*)::int AS n FROM identity.memberships WHERE tenant_id = $1 AND role = 'OWNER' AND revoked_at IS NULL",
      [a.tenant],
    );
    expect(owners.rows).toEqual([{ n: 1 }]);
  });
});

describe('K4 invitations', () => {
  it('mail a single-use token that no response, log or table carries, and make an account', async () => {
    const a = await tenantWithOwner();
    const email = address('davetli');
    const created = await adminCall(api, 'POST', 'invitations', {
      cookie: a.cookie,
      body: { email: '  ' + email.toUpperCase(), role: 'MANAGER' },
    });
    expect(created.status).toBe(201);
    expect(created.data).toEqual({
      id: expect.any(String),
      email,
      role: 'MANAGER',
      invitedBy: a.owner.id,
      state: 'PENDING',
      createdAt: expect.any(String),
      expiresAt: expect.any(String),
      acceptedAt: null,
      revokedAt: null,
    });
    const hours = (Date.parse(created.data.expiresAt) - Date.parse(created.data.createdAt)) / 36e5;
    expect(hours).toBe(72);
    const token = await mailTo(email, 'INVITATION');
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(created.text).not.toContain(token);
    const auth = 'auth/invitations/';
    // Only what accepting needs; inspecting twice changes nothing (no accept on page load).
    for (let i = 0; i < 2; i++) {
      const inspect = await adminCall(api, 'POST', auth + 'inspect', { body: { token } });
      expect(inspect.data).toEqual({
        role: 'MANAGER',
        expiresAt: created.data.expiresAt,
        signInRequired: false,
      });
    }
    // A new account needs both a password and a name (the schema says which is missing).
    const noPassword = await adminCall(api, 'POST', auth + 'accept', { body: { token } });
    expect([noPassword.status, noPassword.data.message]).toEqual([400, 'INVALID_REQUEST']);
    const weak = await adminCall(api, 'POST', auth + 'accept', {
      body: { token, password: email, displayName: 'Davetli' },
    });
    expect([weak.status, weak.data.message]).toEqual([422, 'WEAK_PASSWORD']);
    const password = strong();
    const body = { token, password, displayName: '  Davetli Kişi ' };
    const accepted = await adminCall(api, 'POST', auth + 'accept', { body });
    expect([accepted.status, accepted.data]).toEqual([
      200,
      { tenantId: a.tenant, role: 'MANAGER' },
    ]);
    // Replay, and the same token for inspection, are the same 404 as an unknown token.
    for (const [path, payload] of [
      ['accept', body],
      ['inspect', { token }],
      ['inspect', { token: 'A'.repeat(43) }],
    ] as const) {
      const r = await adminCall(api, 'POST', auth + path, { body: payload });
      expect([path, r.status, r.data.message]).toEqual([path, 404, 'TOKEN_INVALID']);
    }
    const login = await loginStaff(api, { email, password });
    expect(login.status).toBe(200);
    expect(login.data).toMatchObject({
      user: { email, displayName: 'Davetli Kişi' },
      role: 'MANAGER',
    });
    const listed = await adminCall(api, 'GET', 'invitations', { cookie: a.cookie });
    expect(listed.data.items).toEqual([
      expect.objectContaining({ id: created.data.id, state: 'ACCEPTED' }),
    ]);
    expect(listed.text).not.toContain(token);
    const rows = JSON.stringify(
      (
        await su.query(
          "SELECT * FROM identity.audit_log WHERE tenant_id = $1 AND entity = 'invitations'",
          [a.tenant],
        )
      ).rows,
    );
    expect(rows).toContain(created.data.id);
    expect(rows).not.toContain(token);
    const events = JSON.stringify(
      (await su.query('SELECT * FROM identity.auth_events WHERE tenant_id = $1', [a.tenant])).rows,
    );
    expect(events).toContain('INVITATION_ACCEPTED');
    expect(events).not.toContain(token);
    expect(JSON.stringify(api.logs)).not.toContain(token);
  });

  it('let an existing account join only while signed in, without touching its password', async () => {
    const a = await tenantWithOwner();
    const b = await tenantWithOwner();
    const person = await createMember(su, b.tenant, 'STAFF');
    await adminCall(api, 'POST', 'invitations', {
      cookie: a.cookie,
      body: { email: person.email, role: 'STAFF' },
    });
    const token = await mailTo(person.email, 'INVITATION');
    const inspect = await adminCall(api, 'POST', 'auth/invitations/inspect', { body: { token } });
    expect(inspect.data).toEqual({
      role: 'STAFF',
      expiresAt: expect.any(String),
      signInRequired: true,
    });
    // The token alone does nothing to an existing account.
    const anonymous = await adminCall(api, 'POST', 'auth/invitations/accept', {
      body: { token, password: strong(), displayName: 'X' },
    });
    expect([anonymous.status, anonymous.data.message]).toEqual([409, 'SIGN_IN_REQUIRED']);
    const noSession = await adminCall(api, 'POST', 'invitations/join', { body: { token } });
    expect([noSession.status, noSession.data.message]).toEqual([401, 'SESSION_REQUIRED']);
    // Another account's session: the same answer as an unknown token.
    const other = await adminCall(api, 'POST', 'invitations/join', {
      cookie: b.cookie,
      body: { token },
    });
    expect([other.status, other.data.message]).toEqual([404, 'TOKEN_INVALID']);
    const { token: personCookie } = await loginStaff(api, person);
    const joined = await adminCall(api, 'POST', 'invitations/join', {
      cookie: personCookie,
      body: { token },
    });
    expect([joined.status, joined.data]).toEqual([200, { tenantId: a.tenant, role: 'STAFF' }]);
    const again = await adminCall(api, 'POST', 'invitations/join', {
      cookie: personCookie,
      body: { token },
    });
    expect([again.status, again.data.message]).toEqual([404, 'TOKEN_INVALID']);
    const login = await loginStaff(api, person);
    expect(login.status).toBe(200);
    expect(
      (login.data as { memberships: { tenantId: string }[] }).memberships
        .map((m) => m.tenantId)
        .sort(),
    ).toEqual([a.tenant, b.tenant].sort());
    // Inviting an active member is refused; the open invitation of an address is replaced.
    const member = await adminCall(api, 'POST', 'invitations', {
      cookie: a.cookie,
      body: { email: person.email, role: 'MANAGER' },
    });
    expect([member.status, member.data.message]).toEqual([409, 'ALREADY_MEMBER']);
    const email = address('iki');
    const first = await adminCall(api, 'POST', 'invitations', {
      cookie: a.cookie,
      body: { email, role: 'STAFF' },
    });
    const firstToken = await mailTo(email, 'INVITATION');
    await adminCall(api, 'POST', 'invitations', {
      cookie: a.cookie,
      body: { email, role: 'STAFF' },
    });
    const replaced = await adminCall(api, 'POST', 'auth/invitations/inspect', {
      body: { token: firstToken },
    });
    expect(replaced.status).toBe(404);
    const revoke = await adminCall(api, 'POST', `invitations/${first.data.id}/revoke`, {
      cookie: a.cookie,
    });
    expect(revoke.status).toBe(404);
    const secondToken = await mailTo(email, 'INVITATION');
    const open = (await adminCall(api, 'GET', 'invitations', { cookie: a.cookie })).data.items.find(
      (i: { email: string; state: string }) => i.email === email && i.state === 'PENDING',
    );
    expect(
      (await adminCall(api, 'POST', `invitations/${open.id}/revoke`, { cookie: a.cookie })).status,
    ).toBe(204);
    const dead = await adminCall(api, 'POST', 'auth/invitations/accept', {
      body: { token: secondToken, password: strong(), displayName: 'Iki' },
    });
    expect(dead.status).toBe(404);
  });

  it('accepts one of two concurrent acceptances', async () => {
    const a = await tenantWithOwner();
    const email = address('yaris');
    await adminCall(api, 'POST', 'invitations', {
      cookie: a.cookie,
      body: { email, role: 'STAFF' },
    });
    const token = await mailTo(email, 'INVITATION');
    const body = { token, password: strong(), displayName: 'Yaris' };
    const results = await Promise.all(
      [1, 2, 3].map(() => adminCall(api, 'POST', 'auth/invitations/accept', { body })),
    );
    expect(results.map((r) => r.status).sort()).toEqual([200, 404, 404]);
    const { rows } = await su.query(
      `SELECT count(*)::int AS n FROM identity.memberships m
       JOIN identity.staff_users u ON u.id = m.user_id WHERE u.email = $1`,
      [email],
    );
    expect(rows).toEqual([{ n: 1 }]);
  });

  it('refuses the unauthenticated steps without the panel origin and header', async () => {
    for (const path of [
      'auth/invitations/inspect',
      'auth/invitations/accept',
      'auth/password-reset/request',
      'auth/password-reset/confirm',
    ]) {
      for (const headers of [{ 'X-QR-Panel': '' }, { Origin: 'https://evil.example' }]) {
        const r = await adminCall(api, 'POST', path, { body: {}, headers });
        expect([path, r.status, r.data.message]).toEqual([path, 403, 'ORIGIN_REFUSED']);
      }
    }
  });
});

describe('K4 password reset', () => {
  it('answers every address alike and mails only an existing active account', async () => {
    const a = await tenantWithOwner();
    const known = await createMember(su, a.tenant, 'STAFF');
    const unknown = address('kimse');
    const ask = (email: string) =>
      adminCall(api, 'POST', 'auth/password-reset/request', { body: { email } });
    const r1 = await ask(known.email);
    const r2 = await ask(unknown);
    const shape = (r: Awaited<ReturnType<typeof ask>>) => ({
      status: r.status,
      text: r.text,
      headers: [...r.headers.keys()].filter((k) => !['date', 'x-request-id'].includes(k)).sort(),
    });
    expect(shape(r1)).toEqual(shape(r2));
    expect(r1.status).toBe(202);
    expect(await readMail(known.email, 'PASSWORD_RESET')).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(await readMail(unknown)).toBeNull();
    const bad = await ask('not-an-address');
    expect(bad.status).toBe(400);
  });

  it('sets the password once and ends every session', async () => {
    const a = await tenantWithOwner();
    const person = await createMember(su, a.tenant, 'STAFF');
    const sessions = [await loginStaff(api, person), await loginStaff(api, person)];
    await adminCall(api, 'POST', 'auth/password-reset/request', { body: { email: person.email } });
    const token = await mailTo(person.email, 'PASSWORD_RESET');
    const path = 'auth/password-reset/confirm';
    const weak = await adminCall(api, 'POST', path, { body: { token, newPassword: 'kisa' } });
    expect([weak.status, weak.data.message]).toEqual([422, 'WEAK_PASSWORD']);
    const password = strong();
    const done = await adminCall(api, 'POST', path, { body: { token, newPassword: password } });
    expect(done.status).toBe(204);
    const replay = await adminCall(api, 'POST', path, { body: { token, newPassword: strong() } });
    expect([replay.status, replay.data.message]).toEqual([404, 'TOKEN_INVALID']);
    for (const s of sessions) {
      const me = await adminCall(api, 'GET', 'auth/me', { cookie: s.token });
      expect([me.status, me.data.message]).toEqual([401, 'SESSION_INVALID']);
    }
    expect((await loginStaff(api, person)).status).toBe(401);
    expect((await loginStaff(api, { email: person.email, password })).status).toBe(200);
    expect(JSON.stringify(api.logs)).not.toContain(token);
    const events = await su.query(
      "SELECT kind FROM identity.auth_events WHERE user_id = $1 AND kind LIKE 'PASSWORD_RESET%' ORDER BY id",
      [person.id],
    );
    expect(events.rows).toEqual([{ kind: 'PASSWORD_RESET_REQUESTED' }, { kind: 'PASSWORD_RESET' }]);
  });

  it('stops working once the password is changed another way', async () => {
    const a = await tenantWithOwner();
    const person = await createMember(su, a.tenant, 'STAFF');
    await adminCall(api, 'POST', 'auth/password-reset/request', { body: { email: person.email } });
    const token = await mailTo(person.email, 'PASSWORD_RESET');
    const { token: cookie } = await loginStaff(api, person);
    const changed = await adminCall(api, 'POST', 'auth/password', {
      cookie,
      body: { currentPassword: person.password, newPassword: strong() },
    });
    expect(changed.status).toBe(204);
    const late = await adminCall(api, 'POST', 'auth/password-reset/confirm', {
      body: { token, newPassword: strong() },
    });
    expect([late.status, late.data.message]).toEqual([404, 'TOKEN_INVALID']);
  });
});
