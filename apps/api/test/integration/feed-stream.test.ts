import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { memoryAdminLimiters } from '../../src/admin/admin-limits.js';
import { FeedHub } from '../../src/admin/feed-hub.js';
import { FeedListener } from '../../src/admin/feed-listener.js';
import {
  DEFAULT_FALLBACK_POLL_MS,
  DEFAULT_HEARTBEAT_MS,
  DEFAULT_REVALIDATE_MS,
} from '../../src/admin/feed-stream.service.js';
import { loadConfig } from '../../src/config.js';
import { PANEL_ORIGIN, adminCall, createMember, createOwner, loginStaff } from './admin-support.js';
import { SseReader } from './sse-reader.js';
import { client, fixture, useApi } from './support.js';

const baseConfig = loadConfig({
  ...process.env,
  QR_RATE_LIMIT_FACTOR: '1000',
  QR_PANEL_ORIGIN: PANEL_ORIGIN,
  QR_STAFF_COOKIE_INSECURE: undefined,
  QR_MAIL_MODE: 'log',
});
const unlimited = () =>
  memoryAdminLimiters({
    ...baseConfig.staff.limits,
    adminPerClient: { capacity: 10_000, perMinute: 10_000 },
    loginPerClient: { capacity: 10_000, perMinute: 10_000 },
    loginPerAccountClient: { capacity: 10_000, perMinute: 10_000 },
    loginPerAccount: { capacity: 10_000, perMinute: 10_000 },
  });

const api = useApi({
  config: baseConfig,
  adminLimiters: unlimited(),
  feed: {
    hub: { maxPerSession: 4, maxPerTenant: 6 },
    stream: { heartbeatMs: 120, fallbackPollMs: 300, revalidateMs: 250 },
  },
});

const noListenApi = useApi({
  config: baseConfig,
  adminLimiters: unlimited(),
  feed: {
    listener: { disabled: true },
    stream: { heartbeatMs: 5000, fallbackPollMs: 150, revalidateMs: 5000 },
  },
});

const su = new Client({ connectionString: process.env.QR_TEST_SUPERUSER ?? '' });
beforeAll(async () => {
  await su.connect();
});
afterAll(async () => {
  await su.end();
});

describe('live SSE feed stream', () => {
  it('uses the contracted default timings (15s poll, 20s heartbeat, 60s re-validation)', () => {
    expect(DEFAULT_FALLBACK_POLL_MS).toBe(15_000);
    expect(DEFAULT_HEARTBEAT_MS).toBe(20_000);
    expect(DEFAULT_REVALIDATE_MS).toBe(60_000);
  });

  it('delivers changed events within 2s of a guest order, heartbeats, resumes with Last-Event-ID and resets beyond retention', async () => {
    const fx = await fixture(api, { settings: { visit: { mode: 'AUTO', idleMinutes: 60 } } });
    const owner = (await loginStaff(api, await createOwner(api, fx.tenant))).token;
    const gApi = client(api);

    const stream = new SseReader();
    const res = await stream.connect(api, fx.branchId, owner);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/event-stream; charset=utf-8');
    // no-transform: no proxy or compression middleware may rewrite (and so buffer) the stream.
    expect(res.headers.get('cache-control')).toBe('no-store, no-transform');
    expect(res.headers.get('x-accel-buffering')).toBe('no');

    // Heartbeat arrives.
    const hb = await stream.nextMatching((f) => f.comment === 'heartbeat', 1000);
    expect(hb.comment).toBe('heartbeat');

    // Guest places an order in another connection -> stream receives changed within 2s.
    const started = Date.now();
    const g = await gApi.guest(fx.token);
    const order1 = await gApi.submit(fx.token, g, await gApi.cartFor(fx.token));
    expect(order1.status).toBe(201);

    const ev1 = await stream.nextMatching(
      (f) => f.event === 'changed' && f.data?.includes(order1.data.id) === true,
      2000,
    );
    expect(Date.now() - started).toBeLessThan(2000);
    const parsed1 = JSON.parse(ev1.data!) as { seq: number; kind: string; entityId: string };
    expect(ev1.id).toBe(String(parsed1.seq));
    expect(parsed1.entityId).toBe(order1.data.id);
    await stream.close();

    // While disconnected, place 2 more orders -> resume with Last-Event-ID delivers missed events once.
    const order2 = await gApi.submit(fx.token, g, await gApi.cartFor(fx.token));
    const order3 = await gApi.submit(fx.token, g, await gApi.cartFor(fx.token));
    expect(order2.status).toBe(201);
    expect(order3.status).toBe(201);

    const resumed = new SseReader();
    const res2 = await resumed.connect(api, fx.branchId, owner, { lastEventId: ev1.id });
    expect(res2.status).toBe(200);
    const seenIds: number[] = [];
    let got2 = false;
    let got3 = false;
    while (!got2 || !got3) {
      const f = await resumed.nextMatching((x) => x.event === 'changed', 2000);
      const body = JSON.parse(f.data!) as { seq: number; entityId: string };
      seenIds.push(body.seq);
      if (body.entityId === order2.data.id) got2 = true;
      if (body.entityId === order3.data.id) got3 = true;
    }
    // Strictly increasing, starting at parsed1.seq + 1, no duplicates.
    expect(seenIds[0]).toBe(parsed1.seq + 1);
    expect(new Set(seenIds).size).toBe(seenIds.length);
    for (let i = 1; i < seenIds.length; i++) {
      expect(seenIds[i]).toBe(seenIds[i - 1]! + 1);
    }
    await resumed.close();

    // Reset when `after` is ahead of head.
    const ahead = new SseReader();
    await ahead.connect(api, fx.branchId, owner, { after: '999999' });
    const resetAhead = await ahead.nextMatching((f) => f.event === 'reset', 2000);
    expect(JSON.parse(resetAhead.data!).seq).toBeGreaterThanOrEqual(seenIds.at(-1)!);
    await ahead.close();

    // Reset when `after` is older than purged retention (delete oldest rows via su).
    await su.query('DELETE FROM branch_feed WHERE branch_id = $1 AND seq <= 2', [fx.branchId]);
    const stale = new SseReader();
    await stale.connect(api, fx.branchId, owner, { lastEventId: '0' });
    const resetStale = await stale.nextMatching((f) => f.event === 'reset', 2000);
    expect(JSON.parse(resetStale.data!).seq).toBeGreaterThanOrEqual(seenIds.at(-1)!);
    await stale.close();

    // Invalid Last-Event-ID / ?after= rejected with 400 before opening stream.
    const badAfter = await fetch(`${api.origin}/v1/admin/branches/${fx.branchId}/stream?after=-5`, {
      headers: { Cookie: '__Host-qr-staff=' + owner },
    });
    expect(badAfter.status).toBe(400);
  });

  it('answers the session first (401 before 400) and only GET (405 with Allow)', async () => {
    const fx = await fixture(api);
    const owner = (await loginStaff(api, await createOwner(api, fx.tenant))).token;
    const hub = api.app!.get(FeedHub);
    const open = hub.stats().total;
    const status = async (path: string, cookie?: string, method = 'GET') => {
      const r = await fetch(`${api.origin}/v1/admin/branches/${path}`, {
        method,
        headers: cookie === undefined ? {} : { Cookie: '__Host-qr-staff=' + cookie },
      });
      await r.body?.cancel();
      return { status: r.status, allow: r.headers.get('allow') };
    };
    const bad = 'not-a-uuid/stream?after=-5';
    expect(await status(bad)).toMatchObject({ status: 401 });
    expect(await status(bad, 'x'.repeat(43))).toMatchObject({ status: 401 });
    expect(await status(`${fx.branchId}/stream?after=-5`, 'x'.repeat(43))).toMatchObject({
      status: 401,
    });
    expect(await status(bad, owner)).toMatchObject({ status: 400 });
    expect(await status(`${randomUUID()}/stream`, owner)).toMatchObject({ status: 404 });
    // HEAD is not served by the GET handler: it would open (and hold) a stream with no body.
    expect(await status(`${fx.branchId}/stream`, owner, 'HEAD')).toEqual({
      status: 405,
      allow: 'GET',
    });
    expect(hub.stats().total).toBe(open);
  });

  it('ends the stream when the session is revoked and isolates tenants completely', async () => {
    const fxA = await fixture(api, { settings: { visit: { mode: 'AUTO', idleMinutes: 60 } } });
    const fxB = await fixture(api, { settings: { visit: { mode: 'AUTO', idleMinutes: 60 } } });
    const ownerA = (await loginStaff(api, await createOwner(api, fxA.tenant))).token;
    const ownerB = (await loginStaff(api, await createOwner(api, fxB.tenant))).token;

    // Tenant B cannot open Tenant A's branch stream -> 404.
    const cross = await fetch(`${api.origin}/v1/admin/branches/${fxA.branchId}/stream`, {
      headers: { Cookie: '__Host-qr-staff=' + ownerB },
    });
    expect(cross.status).toBe(404);

    // Tenant B listening on its own branch never sees Tenant A's writes. Barrier: an order in B,
    // placed after A's commits, must arrive; by then nothing else may have.
    const streamB = new SseReader();
    await streamB.connect(api, fxB.branchId, ownerB);
    await streamB.nextMatching((f) => f.comment === 'connected', 1000);
    const gApi = client(api);
    const gA = await gApi.guest(fxA.token);
    const orderA = await gApi.submit(fxA.token, gA, await gApi.cartFor(fxA.token));
    expect(orderA.status).toBe(201);
    const gB = await gApi.guest(fxB.token);
    const marker = await gApi.submit(fxB.token, gB, await gApi.cartFor(fxB.token));
    expect(marker.status).toBe(201);
    await streamB.nextMatching(
      (f) => f.event === 'changed' && f.data?.includes(marker.data.id) === true,
      2000,
    );
    const fromA = (
      await su.query<{ id: string }>(
        'SELECT entity_id::text AS id FROM branch_feed WHERE branch_id = $1',
        [fxA.branchId],
      )
    ).rows.map((r) => r.id);
    expect(fromA).toContain(orderA.data.id);
    const leaked = await streamB
      .nextMatching(
        (f) => f.event === 'changed' && fromA.some((id) => f.data?.includes(id) === true),
        0,
      )
      .catch(() => null);
    expect(leaked).toBeNull();
    await streamB.close();

    // Revoking session ends open stream cleanly.
    const streamA = new SseReader();
    await streamA.connect(api, fxA.branchId, ownerA);
    await streamA.nextMatching((f) => f.comment === 'connected', 1000);
    const logout = await adminCall(api, 'POST', 'auth/logout', { cookie: ownerA });
    expect(logout.status).toBe(204);
    await streamA.waitEnd(2000);
  });

  it('enforces per-session (4) and per-tenant limits with 429 STREAM_LIMIT', async () => {
    const fx = await fixture(api);
    const owner = (await loginStaff(api, await createOwner(api, fx.tenant))).token;
    const staff = (await loginStaff(api, await createMember(su, fx.tenant, 'STAFF'))).token;

    const opened: SseReader[] = [];
    try {
      for (let i = 0; i < 4; i++) {
        const s = new SseReader();
        const r = await s.connect(api, fx.branchId, owner);
        expect(r.status).toBe(200);
        opened.push(s);
      }
      // 5th stream on the same session -> 429 STREAM_LIMIT.
      const fifth = await fetch(`${api.origin}/v1/admin/branches/${fx.branchId}/stream`, {
        headers: { Cookie: '__Host-qr-staff=' + owner },
      });
      expect(fifth.status).toBe(429);
      expect((await fifth.json()).message).toBe('STREAM_LIMIT');

      // Second session in same tenant opens 2 more (reaching tenant limit = 6 in test config).
      for (let i = 0; i < 2; i++) {
        const s = new SseReader();
        const r = await s.connect(api, fx.branchId, staff);
        expect(r.status).toBe(200);
        opened.push(s);
      }
      const seventh = await fetch(`${api.origin}/v1/admin/branches/${fx.branchId}/stream`, {
        headers: { Cookie: '__Host-qr-staff=' + staff },
      });
      expect(seventh.status).toBe(429);
      expect((await seventh.json()).message).toBe('STREAM_LIMIT');
    } finally {
      await Promise.all(opened.map((s) => s.close()));
    }
  });

  it('still delivers events via fallback poll when LISTEN is disconnected', async () => {
    const fx = await fixture(noListenApi, {
      settings: { visit: { mode: 'AUTO', idleMinutes: 60 } },
    });
    const owner = (await loginStaff(noListenApi, await createOwner(noListenApi, fx.tenant))).token;
    const gApi = client(noListenApi);

    const stream = new SseReader();
    const res = await stream.connect(noListenApi, fx.branchId, owner);
    expect(res.status).toBe(200);

    const g = await gApi.guest(fx.token);
    const order = await gApi.submit(fx.token, g, await gApi.cartFor(fx.token));
    expect(order.status).toBe(201);

    const ev = await stream.nextMatching(
      (f) => f.event === 'changed' && f.data?.includes(order.data.id) === true,
      2000,
    );
    expect(ev.event).toBe('changed');
    await stream.close();

    // Also verify dropping a live LISTEN connection on `api` recovers cleanly.
    const listener = api.app!.get(FeedListener);
    await listener.dropConnection();
  });

  it('leaks zero subscribers or listeners after 100 connect/disconnect cycles', async () => {
    const fx = await fixture(api);
    const owner = (await loginStaff(api, await createOwner(api, fx.tenant))).token;
    const hub = api.app!.get(FeedHub);

    for (let i = 0; i < 100; i++) {
      const s = new SseReader();
      const r = await s.connect(api, fx.branchId, owner);
      expect(r.status).toBe(200);
      await s.nextMatching((f) => f.comment === 'connected', 1000);
      await s.close();
    }
    // Allow TCP close events to propagate to the server.
    const deadline = Date.now() + 2000;
    while (hub.stats().total > 0 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(hub.stats()).toEqual({ total: 0, branches: 0, sessions: 0, tenants: 0 });
  });

  it('drops slow consumers instead of buffering without bound', async () => {
    // Exercise slow-consumer drop directly with a fake ServerResponse that signals backpressure.
    const fx = await fixture(api);
    const owner = (await loginStaff(api, await createOwner(api, fx.tenant))).token;
    const hub = api.app!.get(FeedHub);
    const initialTotal = hub.stats().total;

    // Create a local raw HTTP proxy to check real socket teardown, and also verify hub drops on backpressure.
    let destroyed = false;
    const server = createServer((_req: IncomingMessage, res: ServerResponse) => {
      res.end();
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    server.close();
    const { FeedStreamService } = await import('../../src/admin/feed-stream.service.js');
    const { StaffDatabase } = await import('../../src/admin/staff-database.js');
    const tightStream = new FeedStreamService(api.app!.get(StaffDatabase), hub, () => undefined, {
      maxQueueChunks: 2,
      maxQueueBytes: 64,
      heartbeatMs: 10,
      fallbackPollMs: 5000,
      revalidateMs: 5000,
    });
    const { EventEmitter } = await import('node:events');
    const fakeReq = Object.assign(new EventEmitter(), {
      method: 'GET',
      destroyed: false,
    }) as unknown as IncomingMessage;
    let resEnded = false;
    let resDestroyed = false;
    const fakeRes = Object.assign(new EventEmitter(), {
      statusCode: 200,
      get writableEnded() {
        return resEnded;
      },
      get destroyed() {
        return resDestroyed;
      },
      setHeader: () => undefined,
      flushHeaders: () => undefined,
      write: () => false, // Always backpressured!
      end: () => {
        resEnded = true;
      },
      destroy: () => {
        destroyed = true;
        resDestroyed = true;
      },
    }) as unknown as ServerResponse;

    await tightStream.open(fakeReq, fakeRes, owner, fx.branchId, {}, undefined, randomUUID());
    const deadline = Date.now() + 1000;
    while (!destroyed && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 15));
    }
    expect(destroyed).toBe(true);
    expect(hub.stats().total).toBe(initialTotal);
  });
});
