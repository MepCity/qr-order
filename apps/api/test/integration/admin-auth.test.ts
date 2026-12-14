import { createHash, randomUUID } from 'node:crypto';
import { createFirstOwner, deriveStaffKey, newStaffSalt, type StaffKdf } from '@qr/database';
import { STAFF_ACTIONS, permissionsOf } from '@qr/domain';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LOGIN_SLOWDOWN_MAX_MS, memoryAdminLimiters } from '../../src/admin/admin-limits.js';
import { loadConfig } from '../../src/config.js';
import { fixture, useApi, type Api } from './support.js';

/**
 * The lab test suite lowers the database's scrypt policy (provision --test-staff-kdf), so a login
 * costs about a millisecond of scrypt instead of a quarter second. The API takes every cost from
 * the database.
 */
const CHEAP_KDF: StaffKdf = { logN: 10, r: 8, p: 1 };
const PANEL = 'https://panel.example';
const config = loadConfig({
  ...process.env,
  QR_RATE_LIMIT_FACTOR: '1000',
  QR_PANEL_ORIGIN: PANEL,
  QR_STAFF_COOKIE_INSECURE: undefined,
});
const superuserUrl = process.env.QR_TEST_SUPERUSER ?? '';

/** Counts every key derivation the API runs, and keeps what it was asked to derive with. */
const counted = () => {
  const counter = { calls: 0, last: [] as { saltBytes: number; kdf: StaffKdf }[] };
  const derive = async (password: string, salt: Buffer, kdf: StaffKdf) => {
    counter.calls++;
    counter.last.push({ saltBytes: salt.length, kdf });
    return deriveStaffKey(password, salt, kdf);
  };
  return { counter, derive };
};

const main = counted();
// Per-account limits are exercised with tight buckets below; here they would cut the loops short.
const api = useApi({
  config,
  deriveKey: main.derive,
  adminLimiters: memoryAdminLimiters({
    ...config.staff.limits,
    loginPerAccountClient: { capacity: 1000, perMinute: 1000 },
    loginPerAccount: { capacity: 1000, perMinute: 1000 },
  }),
});

interface Account {
  readonly id: string;
  readonly email: string;
  readonly password: string;
}

async function owner(target: Api, tenant: string): Promise<Account> {
  const email = `sahip-${randomUUID().slice(0, 8)}@example.com`;
  const password = 'iyi-bir-parola-' + randomUUID().slice(0, 8);
  const id = await createFirstOwner(target.admin, {
    tenantId: tenant,
    email,
    displayName: 'Sahip',
    password,
  });
  return { id, email, password };
}

const panelHeaders = { Origin: PANEL, 'X-QR-Panel': '1', 'Content-Type': 'application/json' };

/** One admin request; `cookie` is the raw token, sent as the session cookie. */
async function call(
  target: Api,
  method: string,
  path: string,
  options: { cookie?: string; body?: unknown; headers?: Record<string, string> } = {},
) {
  const r = await fetch(target.origin + '/v1/admin/auth/' + path, {
    method,
    headers: {
      ...panelHeaders,
      ...(options.cookie ? { Cookie: '__Host-qr-staff=' + options.cookie } : {}),
      ...options.headers,
    },
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
  });
  const text = await r.text();
  return {
    status: r.status,
    headers: r.headers,
    data: text ? JSON.parse(text) : undefined,
  };
}

const tokenOf = (headers: Headers) => {
  const cookie = headers.get('set-cookie') ?? '';
  return /^__Host-qr-staff=([^;]*)/.exec(cookie)?.[1] ?? '';
};

async function login(target: Api, account: { email: string; password: string }, cookie?: string) {
  const r = await call(target, 'POST', 'login', {
    body: { email: account.email, password: account.password },
    ...(cookie ? { cookie } : {}),
  });
  return { ...r, token: tokenOf(r.headers) };
}

let su: Client;
beforeAll(async () => {
  su = new Client({ connectionString: superuserUrl });
  await su.connect();
});
afterAll(async () => {
  await su?.end();
});

/** A further account with a membership, written by the superuser (invitations arrive in K4). */
async function member(tenant: string, role: string): Promise<Account> {
  const email = `uye-${randomUUID().slice(0, 8)}@example.com`;
  const password = 'uye-parolasi-' + randomUUID().slice(0, 8);
  const salt = newStaffSalt();
  const key = await deriveStaffKey(password, salt, CHEAP_KDF);
  const verifier = createHash('sha256').update(key).digest();
  const { rows } = await su.query<{ id: string }>(
    `INSERT INTO identity.staff_users
       (email, display_name, password_salt, password_verifier, kdf_log_n, kdf_r, kdf_p)
     VALUES ($1, 'Uye', $2, $3, $4, $5, $6) RETURNING id`,
    [email, salt, verifier, CHEAP_KDF.logN, CHEAP_KDF.r, CHEAP_KDF.p],
  );
  const account = { id: rows[0]!.id, email, password };
  await addMembership(tenant, account, role);
  return account;
}

/** A second membership for `account`: invitations arrive in K4, until then the superuser. */
async function addMembership(tenant: string, account: Account, role: string) {
  await su.query(
    'INSERT INTO identity.memberships (tenant_id, user_id, role) VALUES ($1, $2, $3)',
    [tenant, account.id, role],
  );
}

describe('login', () => {
  it('opens a session: profile, permissions and a __Host- cookie with every flag', async () => {
    const { tenant } = await fixture(api);
    const boss = await owner(api, tenant);
    const r = await login(api, boss);
    expect(r.status).toBe(200);
    expect(r.headers.get('cache-control')).toBe('no-store');
    const cookie = r.headers.get('set-cookie') ?? '';
    expect(cookie).toMatch(/^__Host-qr-staff=[A-Za-z0-9_-]{43}; /);
    expect(cookie.split('; ').slice(1).sort()).toEqual(
      ['HttpOnly', 'Max-Age=2592000', 'Path=/', 'SameSite=Lax', 'Secure'].sort(),
    );
    expect(r.data).toEqual({
      user: { id: boss.id, email: boss.email, displayName: 'Sahip' },
      memberships: [{ tenantId: tenant, name: 'Test', role: 'OWNER' }],
      tenant: { id: tenant, name: 'Test' },
      role: 'OWNER',
      permissions: [...STAFF_ACTIONS],
    });
    // The token is only in the cookie.
    expect(JSON.stringify(r.data)).not.toContain(r.token);
    const me = await call(api, 'GET', 'me', { cookie: r.token });
    expect(me).toMatchObject({ status: 200, data: r.data });
  });

  it('always issues a new token, never the one the browser sent (no session fixation)', async () => {
    const { tenant } = await fixture(api);
    const boss = await owner(api, tenant);
    const planted = 'A'.repeat(43);
    const first = await login(api, boss, planted);
    const second = await login(api, boss, first.token);
    expect(new Set([planted, first.token, second.token]).size).toBe(3);
    expect((await call(api, 'GET', 'me', { cookie: planted })).status).toBe(401);
    // Both real sessions live on: a login ends no other session.
    expect((await call(api, 'GET', 'me', { cookie: first.token })).status).toBe(200);
    expect((await call(api, 'GET', 'me', { cookie: second.token })).status).toBe(200);
  });

  it('fails the same way for an unknown address, a wrong password and a disabled user', async () => {
    const { tenant } = await fixture(api);
    const boss = await owner(api, tenant);
    const other = await member(tenant, 'STAFF');
    await su.query('UPDATE identity.staff_users SET disabled_at = now() WHERE id = $1', [other.id]);
    const attempts = [
      { email: 'nobody-' + randomUUID() + '@example.com', password: boss.password },
      { email: boss.email, password: boss.password + 'x' },
      { email: boss.email.toUpperCase(), password: 'yanlis-parola-12345' },
      other,
    ];
    for (const attempt of attempts) {
      const before = main.counter.calls;
      const r = await login(api, attempt);
      expect({ status: r.status, body: r.data, cookie: r.headers.get('set-cookie') }).toEqual({
        status: 401,
        body: { statusCode: 401, message: 'LOGIN_FAILED' },
        cookie: null,
      });
      // Every failure did exactly the work of a success: one derivation.
      expect(main.counter.calls - before).toBe(1);
    }
  });

  it('does the same work for an unknown address as for a known one: same salt size, same cost, same answer', async () => {
    const { tenant } = await fixture(api);
    const boss = await owner(api, tenant);
    const policy = (
      await su.query(
        'SELECT kdf_log_n AS "logN", kdf_r AS r, kdf_p AS p FROM identity.kdf_policy()',
      )
    ).rows[0];
    const attempt = async (email: string) => {
      main.counter.last.length = 0;
      const r = await login(api, { email, password: 'yanlis-parola-12345' });
      return {
        status: r.status,
        body: r.data,
        headers: [...r.headers.keys()].filter((k) => !['date', 'x-request-id'].includes(k)),
        derivations: [...main.counter.last],
      };
    };
    const known = await attempt(boss.email);
    expect(known).toEqual({
      status: 401,
      body: { statusCode: 401, message: 'LOGIN_FAILED' },
      headers: expect.any(Array),
      derivations: [{ saltBytes: 16, kdf: policy }],
    });
    for (const email of [`yok-${randomUUID()}@example.com`, 'YOK-' + randomUUID() + '@EXAMPLE.COM'])
      expect(await attempt(email)).toEqual(known);
    // The decoy salt of an address is stable, so asking twice cannot tell either.
    const salt = (email: string) =>
      su
        .query('SELECT salt FROM identity.login_challenge($1)', [email])
        .then((r) => (r.rows[0].salt as Buffer).toString('hex'));
    const ghost = `yok-${randomUUID()}@example.com`;
    expect(await salt(ghost)).toBe(await salt(ghost.toUpperCase()));
  });

  it('refuses malformed bodies before any derivation, in the guest API error format', async () => {
    const before = main.counter.calls;
    for (const body of [
      {},
      { email: 'a@example.com' },
      { email: 'a@example.com', password: 'x'.repeat(257) },
      { email: 'a@example.com', password: 'p', extra: 1 },
      { email: 5, password: 'p' },
    ]) {
      const r = await call(api, 'POST', 'login', { body });
      expect(r).toMatchObject({
        status: 400,
        data: { statusCode: 400, message: 'INVALID_REQUEST' },
      });
    }
    expect(main.counter.calls).toBe(before);
  });
});

describe('request forgery', () => {
  it('refuses a state change without the panel origin and header, before the body is read', async () => {
    const before = main.counter.calls;
    const body = { email: 'a@example.com', password: 'yanlis-parola-12345' };
    for (const headers of [
      { Origin: '', 'X-QR-Panel': '' },
      { Origin: 'https://evil.example' },
      { 'X-QR-Panel': '' },
      { Origin: PANEL.replace('https', 'http') },
    ]) {
      const r = await call(api, 'POST', 'login', { body, headers });
      expect(r).toMatchObject({
        status: 403,
        data: { statusCode: 403, message: 'ORIGIN_REFUSED' },
      });
    }
    expect(main.counter.calls).toBe(before);
    // Logout and session changes too.
    for (const [method, path] of [
      ['POST', 'logout'],
      ['POST', 'tenant'],
      ['DELETE', 'sessions'],
      ['POST', 'password'],
    ] as const)
      expect((await call(api, method, path, { headers: { 'X-QR-Panel': '' } })).status).toBe(403);
  });

  it('answers no preflight and sends no CORS header', async () => {
    const r = await fetch(api.origin + '/v1/admin/auth/login', {
      method: 'OPTIONS',
      headers: { Origin: PANEL, 'Access-Control-Request-Method': 'POST' },
    });
    expect(r.status).toBe(404);
    expect([...r.headers.keys()].filter((k) => k.startsWith('access-control'))).toEqual([]);
    const me = await call(api, 'GET', 'me');
    expect([...me.headers.keys()].filter((k) => k.startsWith('access-control'))).toEqual([]);
  });
});

describe('sessions', () => {
  it('requires a cookie, and refuses a malformed, unknown or logged-out one', async () => {
    expect((await call(api, 'GET', 'me')).data).toEqual({
      statusCode: 401,
      message: 'SESSION_REQUIRED',
    });
    for (const cookie of ['short', 'A'.repeat(43), 'A'.repeat(42) + '=']) {
      expect((await call(api, 'GET', 'me', { cookie })).data).toEqual({
        statusCode: 401,
        message: 'SESSION_INVALID',
      });
    }
    const { tenant } = await fixture(api);
    const s = await login(api, await owner(api, tenant));
    const out = await call(api, 'POST', 'logout', { cookie: s.token });
    expect(out.status).toBe(204);
    expect(out.headers.get('set-cookie')).toMatch(/^__Host-qr-staff=; Path=\/; Max-Age=0; /);
    expect((await call(api, 'GET', 'me', { cookie: s.token })).status).toBe(401);
    // Logging out twice is harmless.
    expect((await call(api, 'POST', 'logout', { cookie: s.token })).status).toBe(204);
  });

  it('are listed, ended one by one and all at once, by their owner only', async () => {
    const { tenant } = await fixture(api);
    const boss = await owner(api, tenant);
    const [a, b, c] = [await login(api, boss), await login(api, boss), await login(api, boss)];
    const listed = await call(api, 'GET', 'sessions', { cookie: a.token });
    expect(listed.status).toBe(200);
    expect(listed.data).toHaveLength(3);
    const current = listed.data.filter((s: { current: boolean }) => s.current);
    expect(current).toEqual([
      expect.objectContaining({ tenantId: tenant, expiresAt: expect.any(String) }),
    ]);
    const idOf = async (token: string) =>
      (await call(api, 'GET', 'sessions', { cookie: token })).data.find(
        (s: { current: boolean }) => s.current,
      ).id as string;
    const bId = await idOf(b.token);
    // Someone else's session id is not found, not ended.
    const stranger = await login(api, await owner(api, (await fixture(api)).tenant));
    expect((await call(api, 'DELETE', 'sessions/' + bId, { cookie: stranger.token })).status).toBe(
      404,
    );
    expect((await call(api, 'DELETE', 'sessions/not-a-uuid', { cookie: a.token })).status).toBe(
      404,
    );
    expect((await call(api, 'DELETE', 'sessions/' + bId, { cookie: a.token })).status).toBe(204);
    expect((await call(api, 'GET', 'me', { cookie: b.token })).status).toBe(401);
    const all = await call(api, 'DELETE', 'sessions', { cookie: a.token });
    expect(all).toMatchObject({ status: 200, data: { revoked: 1 } });
    expect((await call(api, 'GET', 'me', { cookie: c.token })).status).toBe(401);
    expect((await call(api, 'GET', 'me', { cookie: a.token })).status).toBe(200);
  });

  it('switch tenant only into a membership, and the profile follows', async () => {
    const first = await fixture(api);
    const second = await fixture(api);
    const stranger = await fixture(api);
    const boss = await owner(api, first.tenant);
    await addMembership(second.tenant, boss, 'STAFF');
    const s = await login(api, boss);
    expect(s.data).toMatchObject({ tenant: null, role: null, permissions: [] });
    expect(s.data.memberships).toHaveLength(2);
    const switched = await call(api, 'POST', 'tenant', {
      cookie: s.token,
      body: { tenantId: second.tenant },
    });
    expect(switched).toMatchObject({
      status: 200,
      data: { tenant: { id: second.tenant }, role: 'STAFF', permissions: permissionsOf('STAFF') },
    });
    for (const tenantId of [stranger.tenant, randomUUID()])
      expect(
        await call(api, 'POST', 'tenant', { cookie: s.token, body: { tenantId } }),
      ).toMatchObject({ status: 404, data: { statusCode: 404, message: 'NOT_FOUND' } });
    expect(
      (await call(api, 'POST', 'tenant', { cookie: s.token, body: { tenantId: 'x' } })).status,
    ).toBe(400);
    expect((await call(api, 'GET', 'me', { cookie: s.token })).data.role).toBe('STAFF');
  });
});

describe('password change', () => {
  it('checks the policy before any derivation, then the current password, then ends other sessions', async () => {
    const { tenant } = await fixture(api);
    const boss = await owner(api, tenant);
    const [here, there] = [await login(api, boss), await login(api, boss)];
    const change = (currentPassword: string, newPassword: string) =>
      call(api, 'POST', 'password', { cookie: here.token, body: { currentPassword, newPassword } });
    const before = main.counter.calls;
    expect(await change(boss.password, 'kisa')).toMatchObject({
      status: 422,
      data: { statusCode: 422, message: 'WEAK_PASSWORD', details: { reason: 'TOO_SHORT' } },
    });
    expect((await change(boss.password, '123456789012')).data.details).toEqual({
      reason: 'TOO_COMMON',
    });
    expect(
      (await change(boss.password, 'xx' + boss.email.split('@')[0] + 'xx')).data.details,
    ).toEqual({
      reason: 'CONTAINS_EMAIL',
    });
    expect(main.counter.calls).toBe(before);
    const fresh = 'tamamen-yeni-parola-' + randomUUID().slice(0, 6);
    expect(await change('yanlis-parola-12345', fresh)).toMatchObject({
      status: 403,
      data: { statusCode: 403, message: 'PASSWORD_INCORRECT' },
    });
    expect((await call(api, 'GET', 'me', { cookie: there.token })).status).toBe(200);
    expect((await change(boss.password, fresh)).status).toBe(204);
    expect((await call(api, 'GET', 'me', { cookie: there.token })).status).toBe(401);
    expect((await call(api, 'GET', 'me', { cookie: here.token })).status).toBe(200);
    expect((await login(api, boss)).status).toBe(401);
    expect((await login(api, { ...boss, password: fresh })).status).toBe(200);
    // Stored with the policy cost and a fresh salt.
    const { rows } = await su.query(
      'SELECT kdf_log_n, password_salt FROM identity.staff_users WHERE id = $1',
      [boss.id],
    );
    expect(rows[0].kdf_log_n).toBe(CHEAP_KDF.logN);
    expect(rows[0].password_salt).toHaveLength(16);
  });
});

describe('logs', () => {
  it('never carry a token, a password or an e-mail address', async () => {
    const { tenant } = await fixture(api);
    const boss = await owner(api, tenant);
    const s = await login(api, boss);
    await login(api, { ...boss, password: 'yanlis-parola-12345' });
    await call(api, 'GET', 'me', { cookie: s.token });
    await call(api, 'GET', 'sessions', { cookie: s.token });
    await call(api, 'POST', 'logout', { cookie: s.token });
    await call(api, 'GET', 'me', { cookie: s.token });
    const text = JSON.stringify(api.logs);
    expect(
      api.logs.filter((e) => String(e.route).startsWith('/v1/admin/')).length,
    ).toBeGreaterThanOrEqual(6);
    for (const secret of [s.token, boss.password, boss.email, boss.email.split('@')[0]!])
      expect(text).not.toContain(secret);
  });
});

describe('throttling', () => {
  // Small buckets of its own, so the limits are reached in a few requests; client addresses come
  // from a proxy that proves itself, so one test can play several clients.
  const secret = 'q'.repeat(40);
  const tight = counted();
  const slept: number[] = [];
  const limited = useApi({
    config: { ...config, proxy: { secret, addresses: [] } },
    deriveKey: tight.derive,
    adminLimiters: memoryAdminLimiters({
      ...config.staff.limits,
      loginPerClient: { capacity: 6, perMinute: 1 },
      loginPerAccountClient: { capacity: 2, perMinute: 1 },
      loginPerAccount: { capacity: 3, perMinute: 1 },
    }),
    adminSleep: (ms) => {
      slept.push(ms);
      return Promise.resolve();
    },
  });
  const from = (address: string) => ({
    'x-qr-proxy-secret': secret,
    'x-qr-client-address': address,
  });
  const attempt = (email: string, address: string, password = 'yanlis-parola-12345') =>
    call(limited, 'POST', 'login', { body: { email, password }, headers: from(address) });

  it('stops one client guessing at an account, before deriving, and per address after that', async () => {
    const email = 'hedef-' + randomUUID() + '@example.com';
    expect((await attempt(email, '198.51.100.1')).status).toBe(401);
    expect((await attempt(email.toUpperCase(), '198.51.100.1')).status).toBe(401);
    const before = tight.counter.calls;
    const refused = await attempt(' ' + email + ' ', '198.51.100.1');
    expect(refused).toMatchObject({
      status: 429,
      data: { statusCode: 429, message: 'RATE_LIMITED' },
    });
    expect(Number(refused.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(tight.counter.calls).toBe(before);
    // Other accounts still work from this address, until the address budget (6) is spent.
    expect((await attempt('baska-1@example.com', '198.51.100.1')).status).toBe(401);
    expect((await attempt('baska-2@example.com', '198.51.100.1')).status).toBe(401);
    expect((await attempt('baska-3@example.com', '198.51.100.1')).status).toBe(401);
    const spent = tight.counter.calls;
    expect((await attempt('baska-4@example.com', '198.51.100.1')).status).toBe(429);
    expect(tight.counter.calls).toBe(spent);
  });

  it('never locks the owner out: a flood from other addresses only slows their login (O3)', async () => {
    const { tenant } = await fixture(limited);
    const victim = await owner(limited, tenant);
    // Attackers on four addresses spend every account-wide token and their own budgets.
    for (const address of ['203.0.113.1', '203.0.113.2', '203.0.113.3', '203.0.113.4'])
      for (let i = 0; i < 3; i++) await attempt(victim.email, address);
    expect((await attempt(victim.email, '203.0.113.1')).status).toBe(429);
    slept.length = 0;
    // The victim, from their own address, still gets in, after a bounded wait.
    const r = await attempt(victim.email, '192.0.2.7', victim.password);
    expect(r.status).toBe(200);
    expect(slept).toHaveLength(1);
    expect(slept[0]).toBeGreaterThan(0);
    expect(slept[0]).toBeLessThanOrEqual(LOGIN_SLOWDOWN_MAX_MS);
  });
});

describe('the cost policy', () => {
  it('is what a new account gets, read from the database', async () => {
    const { tenant } = await fixture(api);
    const id = await createFirstOwner(api.admin, {
      tenantId: tenant,
      email: `uretim-${randomUUID().slice(0, 8)}@example.com`,
      displayName: 'Uretim',
      password: 'uretim-parolasi-' + randomUUID().slice(0, 6),
    });
    const { rows } = await su.query(
      `SELECT u.kdf_log_n = k.kdf_log_n AND u.kdf_r = k.kdf_r AND u.kdf_p = k.kdf_p AS same
       FROM identity.staff_users u, identity.kdf_policy() k WHERE u.id = $1`,
      [id],
    );
    expect(rows).toEqual([{ same: true }]);
    expect(newStaffSalt()).toHaveLength(16);
  });
});
