import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { RATE_LIMIT_DEFAULTS } from '../../src/config.js';
import { memoryLimiters } from '../../src/rate-limit/rate-limits.js';
import { adminCall, createOwner, loginStaff, useAdminApi } from './admin-support.js';
import { ageVisit, client, finishWork, fixture, owned, setSettings, useApi } from './support.js';

const { api } = useAdminApi();
const gApi = client(api);

const callsLimitedApi = useApi({
  limiters: memoryLimiters({
    ...RATE_LIMIT_DEFAULTS,
    sessionPerClient: { capacity: 100, perMinute: 100 },
    sessionPerPoint: { capacity: 100, perMinute: 100 },
    guestPerClient: { capacity: 100, perMinute: 100 },
    callsPerClient: { capacity: 2, perMinute: 2 },
  }),
});

describe('guest operations: rounds status, ETag/304, withdraw and calls', () => {
  it('shows slowest-ticket status progression, round number, ETag/304 and withdraw rules', async () => {
    const fx = await fixture(api, {
      products: [
        { id: 'iced-latte', price: 18000, station: 'BAR' },
        { id: 'toast', price: 24000, station: 'KITCHEN' },
      ],
      settings: { visit: { mode: 'AUTO', idleMinutes: 60 }, ordering: { staffApproval: true } },
    });
    const owner = (await loginStaff(api, await createOwner(api, fx.tenant))).token;

    // Create a second station (Bar) and route BAR there so a 2-item order produces 2 tickets.
    const bar = await adminCall(api, 'POST', `branches/${fx.branchId}/stations`, {
      cookie: owner,
      body: { name: 'Bar' },
    });
    expect(bar.status).toBe(201);
    const barId = bar.data.id as string;
    await adminCall(api, 'PUT', `branches/${fx.branchId}/station-routes`, {
      cookie: owner,
      body: { routingKey: 'BAR', stationId: barId },
    });

    const g1 = await gApi.guest(fx.token);
    const g2 = await gApi.guest(fx.token);
    const baseCart = await gApi.cartFor(fx.token, 'PAY_LATER', 'iced-latte');

    // Round 1: two items across BAR and KITCHEN -> starts PENDING (staffApproval: true).
    const r1 = await gApi.submit(fx.token, g1, {
      ...baseCart,
      items: [
        { productId: 'iced-latte', expectedUnitMinor: 18000, quantity: 1 },
        { productId: 'toast', expectedUnitMinor: 24000, quantity: 1 },
      ],
    });
    expect(r1.status).toBe(201);

    // Round 2: guest withdraws while AWAITING_STAFF -> WITHDRAWN.
    const r2 = await gApi.submit(fx.token, g1, baseCart);
    expect(r2.status).toBe(201);
    const withdrawn = await gApi.request(fx.token, `rounds/${r2.data.id}/withdraw`, 'POST', g1);
    expect(withdrawn.status).toBe(200);
    expect(withdrawn.data).toMatchObject({
      id: r2.data.id,
      state: 'WITHDRAWN',
      status: 'WITHDRAWN',
    });

    // Another guest session cannot withdraw r1 -> 404.
    const otherWithdraw = await gApi.request(fx.token, `rounds/${r1.data.id}/withdraw`, 'POST', g2);
    expect(otherWithdraw.status).toBe(404);

    // GET /rounds returns status, number and ETag; unchanged poll returns 304 without body.
    const list1 = await fetch(`${api.origin}/v1/q/${fx.token}/rounds`, {
      headers: { Authorization: 'Bearer ' + g1 },
    });
    expect(list1.status).toBe(200);
    const etag1 = list1.headers.get('etag');
    expect(etag1).toMatch(/^"[a-f0-9]{32}"$/);
    const body1 = (await list1.json()) as {
      rounds: { id: string; number: number; status: string; state: string }[];
    };
    expect(body1.rounds.map((r) => ({ id: r.id, status: r.status }))).toEqual([
      { id: r1.data.id, status: 'PENDING' },
      { id: r2.data.id, status: 'WITHDRAWN' },
    ]);
    expect(body1.rounds[0]?.number).toBe(1);
    expect(body1.rounds[1]?.number).toBe(2);

    const notMod = await fetch(`${api.origin}/v1/q/${fx.token}/rounds`, {
      headers: { Authorization: 'Bearer ' + g1, 'If-None-Match': etag1! },
    });
    expect(notMod.status).toBe(304);
    expect(notMod.headers.get('etag')).toBe(etag1);
    expect(await notMod.text()).toBe('');

    // Staff accepts r1 -> status becomes RECEIVED, ETag changes, and guest can no longer withdraw (409).
    await adminCall(api, 'POST', `rounds/${r1.data.id}/accept`, {
      cookie: owner,
      headers: { 'If-Match': '"1"' },
    });
    const withdrawAccepted = await gApi.request(
      fx.token,
      `rounds/${r1.data.id}/withdraw`,
      'POST',
      g1,
    );
    expect(withdrawAccepted.status).toBe(409);
    expect(withdrawAccepted.data.message).toBe('INVALID_TRANSITION');

    const getStatus = async () => {
      const r = await fetch(`${api.origin}/v1/q/${fx.token}/rounds`, {
        headers: { Authorization: 'Bearer ' + g1, 'If-None-Match': etag1! },
      });
      expect(r.status).toBe(200);
      expect(r.headers.get('etag')).not.toBe(etag1);
      const data = (await r.json()) as { rounds: { id: string; status: string }[] };
      return data.rounds.find((x) => x.id === r1.data.id)?.status;
    };
    expect(await getStatus()).toBe('RECEIVED');

    // Two tickets: advance BAR all the way to READY while KITCHEN stays NEW -> slowest ticket keeps status RECEIVED!
    const board = await adminCall(api, 'GET', `branches/${fx.branchId}/board`, { cookie: owner });
    const tickets = board.data.tickets.filter((t: { roundId: string }) => t.roundId === r1.data.id);
    expect(tickets).toHaveLength(2);
    const [tA, tB] = tickets as [{ id: string }, { id: string }];

    await adminCall(api, 'POST', `tickets/${tA.id}/advance`, {
      cookie: owner,
      headers: { 'If-Match': '"1"' },
    });
    await adminCall(api, 'POST', `tickets/${tA.id}/advance`, {
      cookie: owner,
      headers: { 'If-Match': '"2"' },
    });
    expect(await getStatus()).toBe('RECEIVED');

    // Advance tB to IN_PROGRESS -> slowest is now IN_PROGRESS -> PREPARING.
    await adminCall(api, 'POST', `tickets/${tB.id}/advance`, {
      cookie: owner,
      headers: { 'If-Match': '"1"' },
    });
    expect(await getStatus()).toBe('PREPARING');

    // Advance tB to READY -> both READY -> READY.
    await adminCall(api, 'POST', `tickets/${tB.id}/advance`, {
      cookie: owner,
      headers: { 'If-Match': '"2"' },
    });
    expect(await getStatus()).toBe('READY');

    // Serve both -> SERVED.
    await adminCall(api, 'POST', `tickets/${tA.id}/advance`, {
      cookie: owner,
      headers: { 'If-Match': '"3"' },
    });
    expect(await getStatus()).toBe('READY');
    await adminCall(api, 'POST', `tickets/${tB.id}/advance`, {
      cookie: owner,
      headers: { 'If-Match': '"3"' },
    });
    expect(await getStatus()).toBe('SERVED');
  });

  it('handles guest calls (dedupe per kind, withdraw, cross-visit 404, 10/10m bound) and TABLE_BUSY', async () => {
    const fx = await fixture(api, {
      morePoints: ['masa-2'],
      // Calls are off unless service.callWaiter is on (CALLS_DISABLED is tested below).
      settings: {
        visit: { mode: 'AUTO', idleMinutes: 10 },
        ordering: { staffApproval: true },
        service: { callWaiter: true },
      },
    });
    const owner = (await loginStaff(api, await createOwner(api, fx.tenant))).token;
    const g1 = await gApi.guest(fx.token);
    const gOther = await gApi.guest(fx.tokens['masa-2']!);

    // Open WAITER call -> 200; pressing again returns the same open call with 200.
    const c1 = await gApi.request(fx.token, 'calls', 'POST', g1, { kind: 'WAITER' });
    expect(c1.status).toBe(200);
    expect(c1.data).toMatchObject({ kind: 'WAITER', state: 'OPEN' });

    const c1Dup = await gApi.request(fx.token, 'calls', 'POST', g1, { kind: 'WAITER' });
    expect(c1Dup.status).toBe(200);
    expect(c1Dup.data.id).toBe(c1.data.id);

    // BILL is a separate kind -> creates a second call.
    const cBill = await gApi.request(fx.token, 'calls', 'POST', g1, { kind: 'BILL' });
    expect(cBill.status).toBe(200);
    expect(cBill.data.id).not.toBe(c1.data.id);

    // The guest reads its visit's calls with its rounds; the ETag follows them. Another table's
    // guest sees none of them.
    const listed = await gApi.request(fx.token, 'rounds', 'GET', g1);
    expect(listed.status).toBe(200);
    expect(listed.data.calls).toEqual([
      {
        id: c1.data.id,
        version: c1.data.version,
        kind: 'WAITER',
        state: 'OPEN',
        createdAt: c1.data.createdAt,
        acknowledgedAt: null,
      },
      {
        id: cBill.data.id,
        version: cBill.data.version,
        kind: 'BILL',
        state: 'OPEN',
        createdAt: cBill.data.createdAt,
        acknowledgedAt: null,
      },
    ]);
    const listedTag = listed.headers.get('etag');
    const unchanged = await fetch(`${api.origin}/v1/q/${fx.token}/rounds`, {
      headers: { Authorization: 'Bearer ' + g1, 'If-None-Match': listedTag ?? '' },
    });
    expect(unchanged.status).toBe(304);
    expect(unchanged.headers.get('etag')).toBe(listedTag);
    const otherTable = await gApi.request(fx.tokens['masa-2']!, 'rounds', 'GET', gOther);
    expect(otherTable.status).toBe(200);
    expect(otherTable.data.calls).toEqual([]);

    // Another visit's guest cannot withdraw c1 -> 404.
    const crossWithdraw = await gApi.request(
      fx.tokens['masa-2']!,
      `calls/${c1.data.id}`,
      'DELETE',
      gOther,
    );
    expect(crossWithdraw.status).toBe(404);

    // Withdraw OPEN call -> 200 WITHDRAWN.
    const w1 = await gApi.request(fx.token, `calls/${c1.data.id}`, 'DELETE', g1);
    expect(w1.status).toBe(200);
    expect(w1.data.state).toBe('WITHDRAWN');

    // Acknowledged call cannot be withdrawn by guest -> 409 INVALID_TRANSITION.
    await adminCall(api, 'POST', `calls/${cBill.data.id}/acknowledge`, {
      cookie: owner,
      headers: { 'If-Match': '"1"' },
    });
    const wAck = await gApi.request(fx.token, `calls/${cBill.data.id}`, 'DELETE', g1);
    expect(wAck.status).toBe(409);
    expect(wAck.data.message).toBe('INVALID_TRANSITION');
    // The guest sees it acknowledged (the withdrawn WAITER call is gone) under a new ETag.
    const seen = await gApi.request(fx.token, 'rounds', 'GET', g1, undefined, undefined, {
      'If-None-Match': listedTag ?? '',
    });
    expect(seen.status).toBe(200);
    expect(seen.headers.get('etag')).not.toBe(listedTag);
    expect(seen.data.calls).toMatchObject([{ id: cBill.data.id, state: 'ACKNOWLEDGED' }]);
    expect(seen.data.calls[0].acknowledgedAt).not.toBeNull();
    expect(seen.data.calls[0]).not.toHaveProperty('acknowledgedBy');

    // Per-visit 10 calls in 10 minutes bound (`service_calls_rate` -> 429 RATE_LIMITED + Retry-After).
    // Already created 2 calls (c1, cBill); create + withdraw 8 more to hit 10, then 11th fails.
    for (let i = 0; i < 8; i++) {
      const c = await gApi.request(fx.token, 'calls', 'POST', g1, { kind: 'WAITER' });
      expect(c.status).toBe(200);
      const w = await gApi.request(fx.token, `calls/${c.data.id}`, 'DELETE', g1);
      expect(w.status).toBe(200);
    }
    const eleventh = await gApi.request(fx.token, 'calls', 'POST', g1, { kind: 'WAITER' });
    expect(eleventh.status).toBe(429);
    expect(eleventh.data.message).toBe('RATE_LIMITED');
    expect(Number(eleventh.headers.get('retry-after'))).toBeGreaterThanOrEqual(1);

    // TABLE_BUSY: place a waiting round, age visit past idleMinutes -> new guest session gets 409 TABLE_BUSY.
    await setSettings(
      api,
      { tenantId: fx.tenant, level: 'POINT', scopeId: fx.pointId },
      {
        visit: { mode: 'AUTO', idleMinutes: 10 },
        ordering: { staffApproval: true },
        service: { callWaiter: true },
      },
    );
    const pending = await gApi.submit(fx.token, g1, await gApi.cartFor(fx.token));
    expect(pending.status).toBe(201);
    await ageVisit(api, fx.tenant, fx.pointId, 15);
    const busy = await gApi.request(fx.token, 'sessions', 'POST');
    expect(busy.status).toBe(409);
    expect(busy.data.message).toBe('TABLE_BUSY');

    // Unknown call id -> 404; invalid kind -> 400.
    const g2 = await gApi.guest(fx.tokens['masa-2']!);
    expect(
      (await gApi.request(fx.tokens['masa-2']!, `calls/${randomUUID()}`, 'DELETE', g2)).status,
    ).toBe(404);
    expect(
      (await gApi.request(fx.tokens['masa-2']!, 'calls', 'POST', g2, { kind: 'INVALID' })).status,
    ).toBe(400);
  });

  it('refuses calls with CALLS_DISABLED unless service.callWaiter is on, and still lets them be withdrawn', async () => {
    const fx = await fixture(api, {
      settings: { visit: { mode: 'AUTO', idleMinutes: 60 }, service: { callWaiter: true } },
    });
    const g = await gApi.guest(fx.token);
    const open = await gApi.request(fx.token, 'calls', 'POST', g, { kind: 'BILL' });
    expect(open.status).toBe(200);
    // The menu says what the button may do.
    const menu = await fetch(`${api.origin}/v1/q/${fx.token}/menu`);
    expect(((await menu.json()) as { settings: unknown }).settings).toMatchObject({
      service: { callWaiter: true },
    });
    await setSettings(
      api,
      { tenantId: fx.tenant, level: 'POINT', scopeId: fx.pointId },
      { service: { callWaiter: false } },
    );
    for (const kind of ['WAITER', 'BILL']) {
      const refused = await gApi.request(fx.token, 'calls', 'POST', g, { kind });
      expect({ kind, status: refused.status, message: refused.data.message }).toEqual({
        kind,
        status: 409,
        message: 'CALLS_DISABLED',
      });
    }
    // The session is checked first: no session is 401, not CALLS_DISABLED.
    expect((await gApi.request(fx.token, 'calls', 'POST', '', { kind: 'WAITER' })).status).toBe(
      401,
    );
    const withdrawn = await gApi.request(fx.token, `calls/${open.data.id}`, 'DELETE', g);
    expect(withdrawn.status).toBe(200);
    expect(withdrawn.data.state).toBe('WITHDRAWN');
    // Off by default: a point with no service setting at all.
    const plain = await fixture(api, { settings: { visit: { mode: 'AUTO', idleMinutes: 60 } } });
    const gp = await gApi.guest(plain.token);
    const off = await gApi.request(plain.token, 'calls', 'POST', gp, { kind: 'WAITER' });
    expect(off.status).toBe(409);
    expect(off.data.message).toBe('CALLS_DISABLED');
  });

  it('a table closed and reopened: the old session is 401, the new one sees nothing from before', async () => {
    const fx = await fixture(api, {
      settings: {
        visit: { mode: 'AUTO', idleMinutes: 60 },
        ordering: { staffApproval: true },
        service: { callWaiter: true },
      },
    });
    const owner = (await loginStaff(api, await createOwner(api, fx.tenant))).token;
    const old = await gApi.guest(fx.token);
    const round = await gApi.submit(fx.token, old, await gApi.cartFor(fx.token));
    expect(round.status).toBe(201);
    const call = await gApi.request(fx.token, 'calls', 'POST', old, { kind: 'WAITER' });
    expect(call.status).toBe(200);
    const visit = (
      await owned(
        api,
        fx.tenant,
        'SELECT id, version FROM visits WHERE point_id = $1 AND closed_at IS NULL',
        [fx.pointId],
      )
    ).rows[0] as { id: string; version: number };
    await finishWork(api, fx.tenant, fx.pointId);
    const closed = await adminCall(api, 'POST', `visits/${visit.id}/close`, {
      cookie: owner,
      headers: { 'If-Match': `"${visit.version}"` },
      body: {},
    });
    expect(closed.status).toBe(200);

    // The old session: everything is 401, its rounds and calls included.
    for (const [path, method, body] of [
      ['rounds', 'GET', undefined],
      [`rounds/${round.data.id}/withdraw`, 'POST', undefined],
      ['calls', 'POST', { kind: 'BILL' }],
      [`calls/${call.data.id}`, 'DELETE', undefined],
    ] as const) {
      const r = await gApi.request(fx.token, path, method, old, body);
      expect({ path, method, status: r.status }).toEqual({ path, method, status: 401 });
    }

    // A new session opens a new visit, which shows nothing of the old one.
    const fresh = await gApi.guest(fx.token);
    const rounds = await gApi.request(fx.token, 'rounds', 'GET', fresh);
    expect(rounds.status).toBe(200);
    expect(rounds.data.rounds).toEqual([]);
    expect(rounds.data.calls).toEqual([]);
    const oldRound = await gApi.request(
      fx.token,
      `rounds/${round.data.id}/withdraw`,
      'POST',
      fresh,
    );
    expect(oldRound.status).toBe(404);
    const oldCall = await gApi.request(fx.token, `calls/${call.data.id}`, 'DELETE', fresh);
    expect(oldCall.status).toBe(404);
    // Its own call is a new one, not the old visit's.
    const mine = await gApi.request(fx.token, 'calls', 'POST', fresh, { kind: 'WAITER' });
    expect(mine.status).toBe(200);
    expect(mine.data.id).not.toBe(call.data.id);
  });

  it('enforces the dedicated guest `calls` rate-limit family independently of general guest traffic', async () => {
    const cApi = client(callsLimitedApi);
    const fx = await fixture(callsLimitedApi, {
      settings: { visit: { mode: 'AUTO', idleMinutes: 60 }, service: { callWaiter: true } },
    });
    const g = await cApi.guest(fx.token);
    expect((await cApi.request(fx.token, 'calls', 'POST', g, { kind: 'WAITER' })).status).toBe(200);
    expect((await cApi.request(fx.token, 'calls', 'POST', g, { kind: 'BILL' })).status).toBe(200);
    const third = await cApi.request(fx.token, 'calls', 'POST', g, { kind: 'WAITER' });
    expect(third.status).toBe(429);
    expect(third.data.message).toBe('RATE_LIMITED');
    // General guest endpoint (`/rounds`) still works under its own bucket.
    const rounds = await fetch(`${callsLimitedApi.origin}/v1/q/${fx.token}/rounds`, {
      headers: { Authorization: 'Bearer ' + g },
    });
    expect(rounds.status).toBe(200);
  });
});
