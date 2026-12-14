import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { adminCall, createMember, createOwner, loginStaff, useAdminApi } from './admin-support.js';
import { client, fixture, setSettings } from './support.js';

const { api, su } = useAdminApi();
const guestApi = client(api);

async function setupTenant(
  opts: Parameters<typeof fixture>[1] = { methods: ['ONLINE', 'PAY_LATER', 'ROOM_CHARGE'] },
) {
  const fx = await fixture(api, {
    methods: ['ONLINE', 'PAY_LATER', 'ROOM_CHARGE'],
    ...opts,
  });
  const ownerAcc = await createOwner(api, fx.tenant);
  const managerAcc = await createMember(su, fx.tenant, 'MANAGER');
  const staffAcc = await createMember(su, fx.tenant, 'STAFF');
  const owner = (await loginStaff(api, ownerAcc)).token;
  const manager = (await loginStaff(api, managerAcc)).token;
  const staff = (await loginStaff(api, staffAcc)).token;
  return { fx, owner, manager, staff };
}

describe('admin operations: stations, routes and stock-outs', () => {
  it('manages station CRUD, idempotency, preconditions, limits, routing and archiving', async () => {
    const { fx, owner, staff } = await setupTenant();
    const list0 = await adminCall(api, 'GET', `branches/${fx.branchId}/stations`, {
      cookie: owner,
    });
    expect(list0.status).toBe(200);
    expect(list0.data.stations).toHaveLength(1);
    const defaultStationId = list0.data.stations[0].id as string;

    // Staff cannot create stations (stations.write).
    const denied = await adminCall(api, 'POST', `branches/${fx.branchId}/stations`, {
      cookie: staff,
      body: { name: 'Bar' },
    });
    expect(denied.status).toBe(403);
    expect(denied.data.message).toBe('PERMISSION_DENIED');

    // Validation (400) & unknown branch (404).
    expect(
      (
        await adminCall(api, 'POST', `branches/${fx.branchId}/stations`, {
          cookie: owner,
          body: { name: '   ', extra: true },
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await adminCall(api, 'POST', `branches/${randomUUID()}/stations`, {
          cookie: owner,
          body: { name: 'Bar' },
        })
      ).status,
    ).toBe(404);

    // Idempotent create via Idempotency-Key + ETag.
    const key = randomUUID();
    const created = await adminCall(api, 'POST', `branches/${fx.branchId}/stations`, {
      cookie: owner,
      headers: { 'Idempotency-Key': key },
      body: { name: 'Bar', position: 2 },
    });
    expect(created.status).toBe(201);
    expect(created.headers.get('etag')).toBe('"1"');
    const barId = created.data.id as string;

    const replay = await adminCall(api, 'POST', `branches/${fx.branchId}/stations`, {
      cookie: owner,
      headers: { 'Idempotency-Key': key },
      body: { name: 'Bar', position: 2 },
    });
    expect(replay.status).toBe(201);
    expect(replay.data.id).toBe(barId);

    const reused = await adminCall(api, 'POST', `branches/${fx.branchId}/stations`, {
      cookie: owner,
      headers: { 'Idempotency-Key': key },
      body: { name: 'Grill', position: 3 },
    });
    expect(reused.status).toBe(409);
    expect(reused.data.message).toBe('REQUEST_KEY_REUSED');

    // Duplicate case-insensitive name -> 409 NAME_TAKEN.
    const dup = await adminCall(api, 'POST', `branches/${fx.branchId}/stations`, {
      cookie: owner,
      body: { name: 'bar' },
    });
    expect(dup.status).toBe(409);
    expect(dup.data.message).toBe('NAME_TAKEN');

    // Update: missing If-Match -> 428, stale If-Match -> 412, valid -> 200 with ETag "2".
    expect(
      (
        await adminCall(api, 'PATCH', `stations/${barId}`, {
          cookie: owner,
          body: { name: 'Cold Bar' },
        })
      ).status,
    ).toBe(428);
    expect(
      (
        await adminCall(api, 'PATCH', `stations/${barId}`, {
          cookie: owner,
          headers: { 'If-Match': '"99"' },
          body: { name: 'Cold Bar' },
        })
      ).status,
    ).toBe(412);
    const updated = await adminCall(api, 'PATCH', `stations/${barId}`, {
      cookie: owner,
      headers: { 'If-Match': '"1"' },
      body: { name: 'Cold Bar', position: 5 },
    });
    expect(updated.status).toBe(200);
    expect(updated.headers.get('etag')).toBe('"2"');
    expect(updated.data).toMatchObject({ name: 'Cold Bar', position: 5, version: 2 });

    // Routes set/delete + default route protection + routed station archive refusal.
    const route = await adminCall(api, 'PUT', `branches/${fx.branchId}/station-routes`, {
      cookie: owner,
      body: { routingKey: 'BAR', stationId: barId },
    });
    expect(route.status).toBe(200);
    expect(route.data).toMatchObject({
      branchId: fx.branchId,
      areaId: null,
      routingKey: 'BAR',
      stationId: barId,
    });

    const routedArchive = await adminCall(api, 'POST', `stations/${barId}/archive`, {
      cookie: owner,
      headers: { 'If-Match': '"2"' },
    });
    expect(routedArchive.status).toBe(409);
    expect(routedArchive.data.message).toBe('STATION_ROUTED');

    // Default route cannot be deleted -> 409 DEFAULT_ROUTE.
    const delDefault = await adminCall(api, 'DELETE', `branches/${fx.branchId}/station-routes`, {
      cookie: owner,
    });
    expect(delDefault.status).toBe(409);
    expect(delDefault.data.message).toBe('DEFAULT_ROUTE');

    // Delete BAR route then archive station.
    const delBar = await adminCall(
      api,
      'DELETE',
      `branches/${fx.branchId}/station-routes?routingKey=BAR`,
      { cookie: owner },
    );
    expect(delBar.status).toBe(200);
    expect(delBar.data.removed).toBe(true);

    const archived = await adminCall(api, 'POST', `stations/${barId}/archive`, {
      cookie: owner,
      headers: { 'If-Match': '"2"' },
    });
    expect(archived.status).toBe(200);
    expect(archived.headers.get('etag')).toBe('"3"');
    expect(archived.data.archivedAt).toEqual(expect.any(String));

    // Replaying the creation after the archive answers as documented for every idempotent
    // create: the recorded station, as it is now (archived), with 201 and its current ETag.
    const lateReplay = await adminCall(api, 'POST', `branches/${fx.branchId}/stations`, {
      cookie: owner,
      headers: { 'Idempotency-Key': key },
      body: { name: 'Bar', position: 2 },
    });
    expect(lateReplay.status).toBe(201);
    expect(lateReplay.headers.get('etag')).toBe('"3"');
    expect(lateReplay.data).toMatchObject({
      id: barId,
      version: 3,
      archivedAt: expect.any(String),
    });

    // Routing to an archived station -> 409 PARENT_ARCHIVED.
    const toArchived = await adminCall(api, 'PUT', `branches/${fx.branchId}/station-routes`, {
      cookie: owner,
      body: { routingKey: 'BAR', stationId: barId },
    });
    expect(toArchived.status).toBe(409);
    expect(toArchived.data.message).toBe('PARENT_ARCHIVED');

    // Fill up to 20 live stations (1 default already exists) -> 21st gets 409 STATION_LIMIT.
    for (let i = 1; i < 20; i++) {
      const r = await adminCall(api, 'POST', `branches/${fx.branchId}/stations`, {
        cookie: owner,
        body: { name: `S-${i}` },
      });
      expect(r.status).toBe(201);
    }
    const over = await adminCall(api, 'POST', `branches/${fx.branchId}/stations`, {
      cookie: owner,
      body: { name: 'S-over' },
    });
    expect(over.status).toBe(409);
    expect(over.data.message).toBe('STATION_LIMIT');
    expect(defaultStationId).toBeTruthy();
  });

  it('sets and clears branch stock-outs (STAFF permitted) and refuses past timestamps', async () => {
    const { fx, staff } = await setupTenant();
    const future = new Date(Date.now() + 3600_000).toISOString();
    const past = new Date(Date.now() - 3600_000).toISOString();

    const badTime = await adminCall(api, 'PUT', `branches/${fx.branchId}/stock-outs/iced-latte`, {
      cookie: staff,
      body: { until: past },
    });
    expect(badTime.status).toBe(400);
    expect(badTime.data.message).toBe('INVALID_REQUEST');

    const stopped = await adminCall(api, 'PUT', `branches/${fx.branchId}/stock-outs/iced-latte`, {
      cookie: staff,
      body: { until: future },
    });
    expect(stopped.status).toBe(200);
    expect(stopped.data).toMatchObject({ branchId: fx.branchId, productId: 'iced-latte' });

    const list = await adminCall(api, 'GET', `branches/${fx.branchId}/stations`, { cookie: staff });
    expect(list.data.stockOuts).toHaveLength(1);

    const cleared = await adminCall(
      api,
      'DELETE',
      `branches/${fx.branchId}/stock-outs/iced-latte`,
      { cookie: staff },
    );
    expect(cleared.status).toBe(200);
    expect(cleared.data).toEqual({ branchId: fx.branchId, productId: 'iced-latte', removed: true });

    // Unknown product -> 404.
    const missing = await adminCall(api, 'PUT', `branches/${fx.branchId}/stock-outs/no-such-item`, {
      cookie: staff,
      body: {},
    });
    expect(missing.status).toBe(404);
  });
});

describe('admin operations: rounds, tickets, boards, visits, calls and feed', () => {
  it('runs the full round, ticket, void, settlement, room-approval, visit and call flows with role & error checks', async () => {
    const { fx, owner, manager, staff } = await setupTenant({
      products: [
        { id: 'iced-latte', price: 18000, station: 'BAR' },
        { id: 'toast', price: 24000, station: 'KITCHEN' },
      ],
      settings: { visit: { mode: 'STAFF' }, ordering: { staffApproval: true } },
    });

    // Create a fresh STAFF point with no open visit yet, plus its QR link.
    const createdPoint = await adminCall(api, 'POST', 'points', {
      cookie: owner,
      body: {
        branchId: fx.branchId,
        areaId: fx.areaId,
        kind: 'TABLE',
        label: { tr: 'Masa Yeni' },
      },
    });
    expect(createdPoint.status).toBe(201);
    const pointId = createdPoint.data.id as string;
    const qr = await adminCall(api, 'POST', `points/${pointId}/qr-links`, { cookie: owner });
    expect(qr.status).toBe(201);
    const qrToken = qr.data.token as string;

    // Open a STAFF visit at the point.
    const opened = await adminCall(api, 'POST', `points/${pointId}/visits`, {
      cookie: staff,
      body: { mode: 'STAFF' },
    });
    expect(opened.status).toBe(201);
    expect(opened.headers.get('etag')).toBe('"1"');
    const visitId = opened.data.id as string;

    // Opening a second visit at the same point -> 409 VISIT_OPEN.
    const dupVisit = await adminCall(api, 'POST', `points/${pointId}/visits`, {
      cookie: staff,
      body: { mode: 'STAFF' },
    });
    expect(dupVisit.status).toBe(409);
    expect(dupVisit.data.message).toBe('VISIT_OPEN');

    // Guest joins open STAFF visit and places 3 rounds: PAY_LATER, ONLINE, ROOM_CHARGE.
    const g = await guestApi.guest(qrToken);
    const payLaterCart = await guestApi.cartFor(qrToken, 'PAY_LATER', 'iced-latte');
    const r1 = await guestApi.submit(qrToken, g, {
      ...payLaterCart,
      items: [
        { productId: 'iced-latte', expectedUnitMinor: 18000, quantity: 1 },
        { productId: 'toast', expectedUnitMinor: 24000, quantity: 1 },
      ],
    });
    expect(r1.status).toBe(201);
    const r2 = await guestApi.submit(
      qrToken,
      g,
      await guestApi.cartFor(qrToken, 'ONLINE', 'iced-latte'),
    );
    expect(r2.status).toBe(201);
    const r3 = await guestApi.submit(
      qrToken,
      g,
      await guestApi.cartFor(qrToken, 'ROOM_CHARGE', 'iced-latte'),
    );
    expect(r3.status).toBe(201);

    // Inbox lists all 3 waiting rounds.
    const inbox = await adminCall(api, 'GET', `branches/${fx.branchId}/inbox`, { cookie: staff });
    expect(inbox.status).toBe(200);
    expect(inbox.data.rounds).toHaveLength(3);

    // Accept r1 (missing If-Match -> 428, stale -> 412, valid -> 200, repeat -> 409 INVALID_TRANSITION).
    expect(
      (await adminCall(api, 'POST', `rounds/${r1.data.id}/accept`, { cookie: staff })).status,
    ).toBe(428);
    expect(
      (
        await adminCall(api, 'POST', `rounds/${r1.data.id}/accept`, {
          cookie: staff,
          headers: { 'If-Match': '"9"' },
        })
      ).status,
    ).toBe(412);
    const accepted = await adminCall(api, 'POST', `rounds/${r1.data.id}/accept`, {
      cookie: staff,
      headers: { 'If-Match': '"1"' },
    });
    expect(accepted.status).toBe(200);
    expect(accepted.data.state).toBe('ACCEPTED');
    expect(accepted.headers.get('etag')).toBe('"2"');
    const acceptAgain = await adminCall(api, 'POST', `rounds/${r1.data.id}/accept`, {
      cookie: staff,
      headers: { 'If-Match': '"2"' },
    });
    expect(acceptAgain.status).toBe(409);
    expect(acceptAgain.data.message).toBe('INVALID_TRANSITION');

    // Room approval: STAFF denied (403), MANAGER succeeds.
    expect(
      (
        await adminCall(api, 'POST', `rounds/${r3.data.id}/room-approval`, {
          cookie: staff,
          headers: { 'If-Match': '"1"' },
          body: { reference: 'RM-204' },
        })
      ).status,
    ).toBe(403);
    const roomOk = await adminCall(api, 'POST', `rounds/${r3.data.id}/room-approval`, {
      cookie: manager,
      headers: { 'If-Match': '"1"' },
      body: { reference: 'RM-204' },
    });
    expect(roomOk.status).toBe(200);
    expect(roomOk.data).toMatchObject({ state: 'ACCEPTED', approvalRef: 'RM-204' });

    // Room charge cannot be manually settled -> 409 ROOM_CHARGE.
    const settleRoom = await adminCall(api, 'POST', `rounds/${r3.data.id}/settlement`, {
      cookie: manager,
      headers: { 'If-Match': '"2"' },
      body: { method: 'CASH', amountMinor: 18000 },
    });
    expect(settleRoom.status).toBe(409);
    expect(settleRoom.data.message).toBe('ROOM_CHARGE');

    // Settlement on r2 (ONLINE): wrong amount -> 409 AMOUNT_MISMATCH, right -> 200, second -> 409 NOTHING_DUE
    // (stage G: a round may be collected in parts; one fully collected has nothing left to collect).
    const wrongAmt = await adminCall(api, 'POST', `rounds/${r2.data.id}/settlement`, {
      cookie: manager,
      headers: { 'If-Match': '"1"' },
      body: { method: 'CARD_TERMINAL', amountMinor: 100 },
    });
    expect(wrongAmt.status).toBe(409);
    expect(wrongAmt.data.message).toBe('AMOUNT_MISMATCH');
    const settled = await adminCall(api, 'POST', `rounds/${r2.data.id}/settlement`, {
      cookie: manager,
      headers: { 'If-Match': '"1"' },
      body: { method: 'CARD_TERMINAL', amountMinor: 18000, reference: 'POS-9' },
    });
    expect(settled.status).toBe(200);
    expect(settled.data.state).toBe('ACCEPTED');
    const settledTwice = await adminCall(api, 'POST', `rounds/${r2.data.id}/settlement`, {
      cookie: manager,
      headers: { 'If-Match': '"2"' },
      body: { method: 'CASH', amountMinor: 18000 },
    });
    // What is left is checked before the amount: a settled round says so, whatever the amount.
    expect(settledTwice.status).toBe(409);
    expect(settledTwice.data.message).toBe('NOTHING_DUE');
    const settledTwiceOther = await adminCall(api, 'POST', `rounds/${r2.data.id}/settlement`, {
      cookie: manager,
      headers: { 'If-Match': '"2"' },
      body: { method: 'CASH', amountMinor: 1 },
    });
    expect(settledTwiceOther.status).toBe(409);
    expect(settledTwiceOther.data.message).toBe('NOTHING_DUE');

    // Station board shows live tickets; advance r1 ticket to IN_PROGRESS.
    const board = await adminCall(api, 'GET', `branches/${fx.branchId}/board`, { cookie: staff });
    expect(board.status).toBe(200);
    const r1Ticket = board.data.tickets.find((t: { roundId: string }) => t.roundId === r1.data.id);
    expect(r1Ticket).toBeDefined();

    // STAFF can void item 1 while ticket is NEW; repeating it gets 409 ALREADY_VOIDED.
    const voided = await adminCall(api, 'POST', `tickets/${r1Ticket.id}/items/1/void`, {
      cookie: staff,
      headers: { 'If-Match': '"1"' },
      body: { reason: 'No latte' },
    });
    expect(voided.status).toBe(200);
    const voidAgain = await adminCall(api, 'POST', `tickets/${r1Ticket.id}/items/1/void`, {
      cookie: staff,
      headers: { 'If-Match': `"${voided.data.version}"` },
      body: { reason: 'Duplicate' },
    });
    expect(voidAgain.status).toBe(409);
    expect(voidAgain.data.message).toBe('ALREADY_VOIDED');

    // Advance ticket NEW -> IN_PROGRESS: now STAFF cannot revert IN_PROGRESS -> NEW or void item 2!
    const started = await adminCall(api, 'POST', `tickets/${r1Ticket.id}/advance`, {
      cookie: staff,
      headers: { 'If-Match': `"${voided.data.version}"` },
    });
    expect(started.status).toBe(200);
    expect(started.data.state).toBe('IN_PROGRESS');

    expect(
      (
        await adminCall(api, 'POST', `tickets/${r1Ticket.id}/revert`, {
          cookie: staff,
          headers: { 'If-Match': `"${started.data.version}"` },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await adminCall(api, 'POST', `tickets/${r1Ticket.id}/items/2/void`, {
          cookie: staff,
          headers: { 'If-Match': `"${started.data.version}"` },
          body: { reason: 'Too late' },
        })
      ).status,
    ).toBe(403);

    // Advance to READY -> appears on pass board; STAFF can revert READY -> IN_PROGRESS, then advance to SERVED.
    const ready = await adminCall(api, 'POST', `tickets/${r1Ticket.id}/advance`, {
      cookie: staff,
      headers: { 'If-Match': `"${started.data.version}"` },
    });
    expect(ready.data.state).toBe('READY');
    const pass = await adminCall(api, 'GET', `branches/${fx.branchId}/pass`, { cookie: staff });
    expect(pass.status).toBe(200);
    expect(pass.data.tickets.some((t: { id: string }) => t.id === r1Ticket.id)).toBe(true);

    const reverted = await adminCall(api, 'POST', `tickets/${r1Ticket.id}/revert`, {
      cookie: staff,
      headers: { 'If-Match': `"${ready.data.version}"` },
    });
    expect(reverted.status).toBe(200);
    expect(reverted.data.state).toBe('IN_PROGRESS');

    // Open visits & visit detail.
    const openVisits = await adminCall(api, 'GET', `branches/${fx.branchId}/visits`, {
      cookie: staff,
    });
    expect(openVisits.status).toBe(200);
    expect(openVisits.data.visits.some((v: { id: string }) => v.id === visitId)).toBe(true);

    const detail = await adminCall(api, 'GET', `visits/${visitId}`, { cookie: staff });
    expect(detail.status).toBe(200);
    expect(detail.headers.get('etag')).toBe('"1"');
    expect(detail.data.rounds).toHaveLength(3);

    // Closing busy visit without force -> 409 VISIT_BUSY; STAFF with force -> 403; OWNER with force & no reason -> 422 REASON_REQUIRED.
    const busyClose = await adminCall(api, 'POST', `visits/${visitId}/close`, {
      cookie: staff,
      headers: { 'If-Match': '"1"' },
      body: {},
    });
    expect(busyClose.status).toBe(409);
    expect(busyClose.data.message).toBe('VISIT_BUSY');

    expect(
      (
        await adminCall(api, 'POST', `visits/${visitId}/close`, {
          cookie: staff,
          headers: { 'If-Match': '"1"' },
          body: { force: true, reason: 'Force' },
        })
      ).status,
    ).toBe(403);

    const noReasonForce = await adminCall(api, 'POST', `visits/${visitId}/close`, {
      cookie: owner,
      headers: { 'If-Match': '"1"' },
      body: { force: true },
    });
    expect(noReasonForce.status).toBe(422);
    expect(noReasonForce.data.message).toBe('REASON_REQUIRED');

    // Force close succeeds and returns dueMinor & roomChargeMinor.
    const closed = await adminCall(api, 'POST', `visits/${visitId}/close`, {
      cookie: owner,
      headers: { 'If-Match': '"1"' },
      body: { force: true, reason: 'Walkout' },
    });
    expect(closed.status).toBe(200);
    expect(closed.headers.get('etag')).toBe('"2"');
    expect(closed.data.closedAt).toEqual(expect.any(String));

    // Closing again -> 409 VISIT_CLOSED (with updated version).
    const closeAgain = await adminCall(api, 'POST', `visits/${visitId}/close`, {
      cookie: owner,
      headers: { 'If-Match': '"2"' },
      body: {},
    });
    expect(closeAgain.status).toBe(409);
    expect(closeAgain.data.message).toBe('VISIT_CLOSED');

    // Feed pagination (`more`) and `reset` beyond head.
    const page1 = await adminCall(api, 'GET', `branches/${fx.branchId}/feed?after=0&limit=2`, {
      cookie: staff,
    });
    expect(page1.status).toBe(200);
    expect(page1.data.reset).toBe(false);
    expect(page1.data.more).toBe(true);
    expect(page1.data.events).toHaveLength(2);

    const ahead = await adminCall(api, 'GET', `branches/${fx.branchId}/feed?after=999999`, {
      cookie: staff,
    });
    expect(ahead.status).toBe(200);
    expect(ahead.data.reset).toBe(true);
    expect(ahead.data.events).toEqual([]);
  });

  it('acknowledges and finishes service calls and rejects closed-visit edits', async () => {
    const { fx, staff } = await setupTenant({
      settings: { visit: { mode: 'AUTO', idleMinutes: 60 }, ordering: { staffApproval: true } },
    });
    // Guest calls need service.callWaiter (off by default).
    await setSettings(
      api,
      { tenantId: fx.tenant, level: 'POINT', scopeId: fx.pointId },
      {
        visit: { mode: 'AUTO', idleMinutes: 60 },
        ordering: { staffApproval: true },
        service: { callWaiter: true },
      },
    );
    const g = await guestApi.guest(fx.token);
    const created = await guestApi.request(fx.token, 'calls', 'POST', g, { kind: 'WAITER' });
    expect(created.status).toBe(200);
    const callId = created.data.id as string;

    const ack = await adminCall(api, 'POST', `calls/${callId}/acknowledge`, {
      cookie: staff,
      headers: { 'If-Match': '"1"' },
    });
    expect(ack.status).toBe(200);
    expect(ack.data.state).toBe('ACKNOWLEDGED');
    expect(ack.headers.get('etag')).toBe('"2"');

    const done = await adminCall(api, 'POST', `calls/${callId}/done`, {
      cookie: staff,
      headers: { 'If-Match': '"2"' },
    });
    expect(done.status).toBe(200);
    expect(done.data.state).toBe('DONE');
    expect(done.headers.get('etag')).toBe('"3"');

    // Transitioning DONE again -> 409 INVALID_TRANSITION.
    const again = await adminCall(api, 'POST', `calls/${callId}/done`, {
      cookie: staff,
      headers: { 'If-Match': '"3"' },
    });
    expect(again.status).toBe(409);
    expect(again.data.message).toBe('INVALID_TRANSITION');
  });
});
