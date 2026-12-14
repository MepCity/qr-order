import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { memoryAdminLimiters } from '../../src/admin/admin-limits.js';
import { FeedHub } from '../../src/admin/feed-hub.js';
import { StreamGate } from '../../src/admin/stream-gate.js';
import { loadConfig } from '../../src/config.js';
import {
  PANEL_ORIGIN,
  addMembership,
  adminCall,
  createMember,
  createOwner,
  loginStaff,
} from './admin-support.js';
import { SseReader } from './sse-reader.js';
import { client, fixture, useApi, type Api } from './support.js';

// An open stream must not keep a staff session alive, must end with the session, and many
// streams must not take the staff pool from real requests (docs/kararlar.md 48, 49).

const config = loadConfig({
  ...process.env,
  QR_RATE_LIMIT_FACTOR: '1000',
  QR_PANEL_ORIGIN: PANEL_ORIGIN,
  QR_STAFF_COOKIE_INSECURE: undefined,
  QR_MAIL_MODE: 'log',
});
const limiters = () =>
  memoryAdminLimiters({
    ...config.staff.limits,
    adminPerClient: { capacity: 10_000, perMinute: 10_000 },
    loginPerClient: { capacity: 10_000, perMinute: 10_000 },
    loginPerAccountClient: { capacity: 10_000, perMinute: 10_000 },
    loginPerAccount: { capacity: 10_000, perMinute: 10_000 },
  });

// Fallback poll and re-validation every ~200 ms: plenty of passive reads per second.
const api = useApi({
  config,
  adminLimiters: limiters(),
  feed: { stream: { heartbeatMs: 5_000, fallbackPollMs: 150, revalidateMs: 200 } },
});
// The real 60 s re-validation: only a session notification can end these streams quickly.
const slowCheckApi = useApi({
  config,
  adminLimiters: limiters(),
  feed: { stream: { heartbeatMs: 5_000, fallbackPollMs: 60_000, revalidateMs: 60_000 } },
});
const gate = new StreamGate(3);
const burstApi = useApi({
  config,
  adminLimiters: limiters(),
  feed: {
    hub: { maxPerSession: 50 },
    stream: { heartbeatMs: 5_000, fallbackPollMs: 60_000, revalidateMs: 60_000, gate },
  },
});

const su = new Client({ connectionString: process.env.QR_TEST_SUPERUSER ?? '' });
beforeAll(async () => {
  await su.connect();
});
afterAll(async () => {
  await su.end();
});

const AUTO = { settings: { visit: { mode: 'AUTO' as const, idleMinutes: 60 } } };

async function sessionOf(target: Api, token: string): Promise<string> {
  const r = await adminCall(target, 'GET', 'auth/sessions', { cookie: token });
  const list = r.data as { id: string; current: boolean }[];
  return list.find((s) => s.current)!.id;
}

async function openStream(target: Api, branchId: string, token: string) {
  const stream = new SseReader();
  expect((await stream.connect(target, branchId, token)).status).toBe(200);
  await stream.nextMatching((f) => f.comment === 'connected', 1000);
  return stream;
}

describe('a live stream and its staff session', () => {
  it('never records the session as seen, however many reads it makes', async () => {
    const fx = await fixture(api, AUTO);
    const owner = (await loginStaff(api, await createOwner(api, fx.tenant))).token;
    const session = await sessionOf(api, owner);
    // Ten minutes unseen: any staff request would record it as seen now.
    await su.query(
      `UPDATE identity.staff_sessions SET created_at = created_at - interval '10 minutes',
         last_seen_at = last_seen_at - interval '10 minutes' WHERE id = $1`,
      [session],
    );
    const seen = async () =>
      (
        await su.query<{ at: Date }>(
          'SELECT last_seen_at AS at FROM identity.staff_sessions WHERE id = $1',
          [session],
        )
      ).rows[0]!.at.getTime();
    const before = await seen();
    const stream = await openStream(api, fx.branchId, owner);
    const g = client(api);
    const guest = await g.guest(fx.token);
    for (let i = 0; i < 3; i++) {
      const order = await g.submit(fx.token, guest, await g.cartFor(fx.token));
      await stream.nextMatching((f) => f.data?.includes(order.data.id) === true, 2000);
    }
    // ~1 s of fallback polls and re-validations on top of the three woken reads.
    await new Promise((resolve) => setTimeout(resolve, 1000));
    expect(await seen()).toBe(before);
    await stream.close();
    // A real request still keeps it alive.
    expect((await adminCall(api, 'GET', 'auth/me', { cookie: owner })).status).toBe(200);
    expect(await seen()).toBeGreaterThan(before);
  });

  it('ends at the next check once the session has been idle for 12 hours', async () => {
    const fx = await fixture(api);
    const owner = (await loginStaff(api, await createOwner(api, fx.tenant))).token;
    const session = await sessionOf(api, owner);
    const stream = await openStream(api, fx.branchId, owner);
    await su.query(
      `UPDATE identity.staff_sessions
          SET created_at = least(created_at, now() - interval '13 hours'),
              last_seen_at = now() - interval '12 hours 1 second'
        WHERE id = $1`,
      [session],
    );
    // No notification for this: the periodic check (200 ms here, 60 s by default) ends it.
    await stream.waitEnd(2000);
  });

  it('ends at once on logout, revocation, password change, tenant switch, membership loss or user disable', async () => {
    const fx = await fixture(slowCheckApi, AUTO);
    const other = await fixture(slowCheckApi, AUTO);
    const ownerAccount = await createOwner(slowCheckApi, fx.tenant);
    const owner = (await loginStaff(slowCheckApi, ownerAccount)).token;
    const manager = await createMember(su, fx.tenant, 'MANAGER');
    await addMembership(su, other.tenant, manager.id, 'MANAGER');
    // Two memberships: a session starts without a tenant and chooses one.
    const login = async (account = manager) => {
      const token = (await loginStaff(slowCheckApi, account)).token;
      if (account === manager) {
        const chosen = await adminCall(slowCheckApi, 'POST', 'auth/tenant', {
          cookie: token,
          body: { tenantId: fx.tenant },
        });
        expect(chosen.status).toBe(200);
      }
      return token;
    };
    const ends = async (token: string, act: () => Promise<{ status: number }>, ok: number) => {
      const stream = await openStream(slowCheckApi, fx.branchId, token);
      const started = Date.now();
      expect((await act()).status).toBe(ok);
      await stream.waitEnd(1500);
      return Date.now() - started;
    };
    const call = (method: string, path: string, cookie: string, body?: unknown) =>
      adminCall(slowCheckApi, method, path, {
        cookie,
        ...(body === undefined ? {} : { body }),
      });

    const logout = await login();
    await ends(logout, () => call('POST', 'auth/logout', logout), 204);

    const [keep, revoked] = [await login(), await login()];
    const revokedId = await sessionOf(slowCheckApi, revoked);
    await ends(revoked, () => call('DELETE', `auth/sessions/${revokedId}`, keep), 204);

    const ownerOther = await login(ownerAccount);
    await ends(
      ownerOther,
      () =>
        call('POST', 'auth/password', owner, {
          currentPassword: ownerAccount.password,
          newPassword: ownerAccount.password + '-new',
        }),
      204,
    );

    const switching = await login();
    await ends(
      switching,
      () => call('POST', 'auth/tenant', switching, { tenantId: other.tenant }),
      200,
    );

    // The owner revokes the manager's membership: the manager's streams end (204 with If-Match).
    const losing = await login();
    const member = await call('GET', `staff/${manager.id}`, owner);
    await ends(
      losing,
      () =>
        adminCall(slowCheckApi, 'POST', `staff/${manager.id}/revoke`, {
          cookie: owner,
          headers: { 'If-Match': member.headers.get('etag') ?? '' },
        }),
      204,
    );

    // Platform tooling disables a user (identity.disable_staff_user): their sessions end.
    const disabled = await createMember(su, fx.tenant, 'STAFF');
    const token = await login(disabled);
    await ends(
      token,
      async () => {
        await slowCheckApi.admin.query('SELECT identity.disable_staff_user($1)', [disabled.id]);
        return { status: 0 };
      },
      0,
    );
    expect(slowCheckApi.app!.get(FeedHub).stats().total).toBe(0);
  });
});

describe('many live streams', () => {
  it('share a bounded read gate, all reach the head, and leave the pool to staff requests', async () => {
    const fx = await fixture(burstApi, AUTO);
    const owner = (await loginStaff(burstApi, await createOwner(burstApi, fx.tenant))).token;
    const streams = await Promise.all(
      Array.from({ length: 50 }, () => openStream(burstApi, fx.branchId, owner)),
    );
    // The 51st in the tenant (cap 50 per tenant per process) is refused.
    const extra = await new SseReader().connect(burstApi, fx.branchId, owner);
    expect(extra.status).toBe(429);
    const g = client(burstApi);
    const guest = await g.guest(fx.token);
    const peakBefore = gate.stats().runs;
    // A burst: 10 orders as fast as they go, with a staff request in the middle of it.
    const orders = [];
    let staffMs = 0;
    for (let i = 0; i < 10; i++) {
      orders.push(await g.submit(fx.token, guest, await g.cartFor(fx.token)));
      if (i === 5) {
        const started = Date.now();
        expect((await adminCall(burstApi, 'GET', 'auth/me', { cookie: owner })).status).toBe(200);
        staffMs = Date.now() - started;
      }
    }
    const head = (
      await su.query<{ seq: string }>(
        'SELECT max(seq)::text AS seq FROM branch_feed WHERE branch_id = $1',
        [fx.branchId],
      )
    ).rows[0]!.seq;
    await Promise.all(streams.map((s) => s.nextMatching((f) => f.id === head, 5000)));
    const stats = gate.stats();
    expect(stats.peak).toBeLessThanOrEqual(3);
    // Coalesced: far fewer reads than 50 streams × (notifications of 10 orders).
    expect(stats.runs - peakBefore).toBeLessThan(50 * 10);
    expect(staffMs).toBeLessThan(1000);
    await Promise.all(streams.map((s) => s.close()));
  });
});
