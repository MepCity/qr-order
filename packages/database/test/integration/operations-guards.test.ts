import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withTenant, writeTenant, type WrittenTenant } from '../../src/index.js';
import {
  BURGER,
  TEA,
  asGuest,
  gate,
  guestAt,
  insertRound,
  op,
  opsTenant,
  place,
  pointOf,
  stillWaiting,
  type Guest,
  type Json,
} from './operations-support.js';
import { failure, firstOwner, inStaff, login, member, type Login } from './staff-support.js';
import { connect, migrateScratch, scratchDatabase, type Scratch } from './support.js';

/**
 * The guards added after the first E1 review (docs/kararlar.md): prepared food and STAFF voids,
 * busy and closed visits, room charges, settlement flags, station archive against a release,
 * round numbers at commit, the feed purge and notifications, the call rate and the contract's
 * edge answers.
 */

let db: Scratch;
let owner: pg.Client, su: pg.Client, runtime: pg.Client, runtime2: pg.Client;
let staff: pg.Client, staff2: pg.Client;
let a: WrittenTenant, b: WrittenTenant;
const as = {} as { owner: Login; manager: Login; staff: Login; otherOwner: Login };
const ids = {} as { manager: string; staff: string };
let nextPoint = 0;

beforeAll(async () => {
  db = await scratchDatabase();
  await migrateScratch(db);
  owner = await connect(db.owner);
  su = await connect(db.superuser);
  runtime = await connect(db.runtime);
  runtime2 = await connect(db.runtime);
  staff = await connect(db.staff);
  staff2 = await connect(db.staff);
  a = await writeTenant(owner, opsTenant('a'));
  b = await writeTenant(owner, opsTenant('b'));
  const users = {
    owner: await firstOwner(owner, a.tenantId),
    manager: await member(su, a.tenantId, 'MANAGER'),
    staff: await member(su, a.tenantId, 'STAFF'),
    otherOwner: await firstOwner(owner, b.tenantId),
  };
  for (const [key, user] of Object.entries(users))
    as[key as keyof typeof as] = await login(staff, user);
  ids.manager = users.manager.id;
  ids.staff = users.staff.id;
}, 60_000);
afterAll(async () => {
  for (const client of [staff2, staff, runtime2, runtime, su, owner]) await client?.end();
  await db?.drop();
});

const freshGuest = () => guestAt(owner, a, nextPoint++);
const own = async <T extends pg.QueryResultRow = Json>(
  t: string,
  sql: string,
  params: unknown[] = [],
) => (await withTenant(owner, t, () => owner.query<T>(sql, params))).rows;
const roundRow = async (id: string) =>
  (await own(a.tenantId, 'SELECT * FROM rounds WHERE id = $1', [id]))[0]!;
const ticketsOf = (round: string) =>
  own<{ id: string; station: string; state: string; version: number }>(
    a.tenantId,
    `SELECT t.id, s.name AS station, t.state, t.version FROM tickets t
     JOIN stations s ON s.id = t.station_id WHERE t.round_id = $1 ORDER BY s.name`,
    [round],
  );
const version = async (round: string) => (await roundRow(round)).version as number;
const visitVersion = async (visit: string) =>
  (await own(a.tenantId, 'SELECT version FROM visits WHERE id = $1', [visit]))[0]!
    .version as number;
const due = async (round: string) =>
  (await own(a.tenantId, 'SELECT round_due($1)::int AS due', [round]))[0]!.due as number;

async function accepted(g: Guest, lines = [TEA, BURGER]) {
  const round = await place(runtime, g, { lines });
  await op(staff, as.owner, 'accept_round($1, $2)', [round, await version(round)]);
  return { round, tickets: await ticketsOf(round) };
}
const advance = (who: Login, ticket: { id: string; version: number }) =>
  op(staff, who, 'advance_ticket($1, $2)', [ticket.id, ticket.version]);
async function serveAll(round: string) {
  for (const ticket of await ticketsOf(round)) {
    let current = ticket;
    while (current.state !== 'SERVED' && current.state !== 'CANCELLED') {
      const moved = await advance(as.staff, current);
      current = { ...current, state: moved.state, version: moved.version };
    }
  }
}

/** Runs `first` in a staff transaction held open until `second` has had time to queue. */
async function race(
  first: { who: Login; call: string; params: unknown[] },
  second: () => Promise<unknown>,
) {
  const held = gate();
  const running = inStaff(staff, first.who.token, async () => {
    await staff.query(`SELECT ${first.call} AS r`, first.params);
    await held.opened;
  });
  await new Promise((resolve) => setTimeout(resolve, 50));
  const waiting = second();
  const blocked = await stillWaiting(waiting);
  held.open();
  await running;
  return { blocked, second: await failure(waiting) };
}

describe('prepared food', () => {
  it('stays started: STAFF neither takes a ticket back to NEW nor voids it after a manager did', async () => {
    const g = await freshGuest();
    const { round, tickets } = await accepted(g);
    const [bar, kitchen] = tickets;
    const started = await advance(as.staff, kitchen!);
    expect(started.firstStartedAt).toBe(started.startedAt);
    expect(await failure(op(staff, as.staff, 'revert_ticket($1, 2)', [kitchen!.id]))).toEqual({
      code: '42501',
    });
    const back = await op(staff, as.manager, 'revert_ticket($1, 2)', [kitchen!.id]);
    expect(back).toMatchObject({ state: 'NEW', startedAt: null });
    expect(back.firstStartedAt).toBe(started.startedAt);
    // Not even the owner's own write clears it.
    await own(a.tenantId, 'UPDATE tickets SET first_started_at = NULL WHERE id = $1', [
      kitchen!.id,
    ]);
    const kept = await own(a.tenantId, 'SELECT first_started_at FROM tickets WHERE id = $1', [
      kitchen!.id,
    ]);
    expect(kept[0]!.first_started_at).not.toBeNull();
    const v = (await ticketsOf(round)).find((t) => t.id === kitchen!.id)!.version;
    for (const call of ["void_ticket_item($1, 1, $2, 'Yanlış')", "cancel_ticket($1, $2, 'Yanlış')"])
      expect(await failure(op(staff, as.staff, call, [kitchen!.id, v]))).toEqual({
        code: '42501',
      });
    // The ticket that never started is still STAFF's to cancel.
    expect(
      await op(staff, as.staff, "cancel_ticket($1, $2, 'Yanlış')", [bar!.id, bar!.version]),
    ).toMatchObject({ state: 'CANCELLED' });
    const card = await op(staff, as.manager, "void_ticket_item($1, 1, $2, 'İade')", [
      kitchen!.id,
      v,
    ]);
    expect(card.items[0]).toMatchObject({ status: 'VOIDED', voidReason: 'İade' });
    expect(await roundRow(round)).toMatchObject({ state: 'CANCELLED' });
    const trail = await su.query<{ actor: string }>(
      `SELECT actor_id AS actor FROM identity.audit_log
       WHERE tenant_id = $1 AND entity = 'line_voids' AND action = 'INSERT' AND entity_id LIKE $2`,
      [a.tenantId, `%${round}%`],
    );
    expect(trail.rows.map((r) => r.actor).sort()).toEqual([ids.manager, ids.staff].sort());
  });
});

describe('busy visits', () => {
  type Setup = (g: Guest) => Promise<unknown>;
  const ticketIn = (steps: number) => async (g: Guest) => {
    const { tickets } = await accepted(g, [TEA]);
    let t = tickets[0]!;
    for (let i = 0; i < steps; i++) {
      const moved = await advance(as.staff, t);
      t = { ...t, version: moved.version };
    }
  };
  const CASES: Record<string, Setup> = {
    nothing: () => Promise.resolve(),
    'round AWAITING_STAFF': (g) => place(runtime, g),
    'round AWAITING_ROOM_APPROVAL': (g) => place(runtime, g, { method: 'ROOM_CHARGE' }),
    'round AWAITING_PAYMENT': (g) => place(runtime, g, { method: 'ONLINE' }),
    'round REJECTED': async (g) => {
      const round = await place(runtime, g);
      await op(staff, as.manager, "reject_round($1, 1, 'Yok')", [round]);
    },
    'ticket NEW': ticketIn(0),
    'ticket IN_PROGRESS': ticketIn(1),
    'ticket READY': ticketIn(2),
    'ticket SERVED': ticketIn(3),
    'open call': (g) => asGuest(runtime, g, "guest_create_call($1, 'WAITER')", [g.hash]),
  };
  const BUSY = new Set([
    'round AWAITING_STAFF',
    'round AWAITING_ROOM_APPROVAL',
    'round AWAITING_PAYMENT',
    'ticket NEW',
    'ticket IN_PROGRESS',
    'ticket READY',
  ]);

  it('are never closed, whoever closes them; open calls and finished work do not count', async () => {
    const outcomes: Record<string, unknown> = {};
    for (const [name, setup] of Object.entries(CASES)) {
      const g = await freshGuest();
      await setup(g);
      const busy = await su.query<{ busy: boolean }>('SELECT visit_busy($1, $2) AS busy', [
        a.tenantId,
        g.visit,
      ]);
      // The owner itself, below every function: the close_guard trigger.
      const closed = await failure(
        own(
          a.tenantId,
          'UPDATE visits SET closed_at = greatest(now(), last_activity_at) WHERE id = $1',
          [g.visit],
        ),
      );
      outcomes[name] = { busy: busy.rows[0]!.busy, closed };
    }
    const expected: Record<string, unknown> = {};
    for (const name of Object.keys(CASES))
      expected[name] = BUSY.has(name)
        ? { busy: true, closed: { code: '23514', constraint: 'visits_busy' } }
        : { busy: false, closed: null };
    expect(outcomes).toEqual(expected);
  });

  it('idle AUTO: neither the guest API nor the cleanup job closes it while its round waits', async () => {
    const point = pointOf(a, nextPoint++);
    // The tenant writer opened a STAFF visit at every point; this one becomes an AUTO table.
    await own(
      a.tenantId,
      'UPDATE visits SET closed_at = greatest(now(), last_activity_at) WHERE point_id = $1',
      [point.id],
    );
    const visit = randomUUID();
    await own(
      a.tenantId,
      `INSERT INTO visits (tenant_id, id, point_id, mode, idle_minutes) VALUES ($1, $2, $3, 'AUTO', 30)`,
      [a.tenantId, visit, point.id],
    );
    const hash = randomUUID().replaceAll('-', '').repeat(2);
    const guest = randomUUID();
    await own(
      a.tenantId,
      'INSERT INTO guests (tenant_id, id, visit_id, token_hash) VALUES ($1, $2, $3, $4)',
      [a.tenantId, guest, visit, hash],
    );
    const g: Guest = { ...(await freshGuest()), id: guest, hash, visit, point: point.id };
    const round = await place(runtime, g);
    await own(
      a.tenantId,
      `UPDATE visits SET opened_at = now() - interval '2 hours',
         last_activity_at = now() - interval '1 hour' WHERE id = $1`,
      [visit],
    );
    // As joinVisit (apps/api) closes an idle AUTO visit before a new guest joins.
    const guestClose = () =>
      withTenant(runtime, a.tenantId, () =>
        runtime.query(
          `UPDATE visits SET closed_at = idle_deadline(last_activity_at, idle_minutes)
           WHERE point_id = $1 AND closed_at IS NULL AND mode = 'AUTO'
             AND idle_deadline(last_activity_at, idle_minutes) <= now()`,
          [point.id],
        ),
      );
    expect(await failure(guestClose())).toEqual({ code: '23514', constraint: 'visits_busy' });
    // The cleanup job filters busy visits; without that filter the trigger still refuses.
    await su.query('BEGIN');
    try {
      await su.query('SET LOCAL ROLE qr_worker');
      expect(
        await failure(
          su.query(
            `UPDATE visits SET closed_at = idle_deadline(last_activity_at, idle_minutes)
             WHERE id = $1`,
            [visit],
          ),
        ),
      ).toEqual({ code: '23514', constraint: 'visits_busy' });
    } finally {
      await su.query('ROLLBACK');
    }
    await op(staff, as.manager, "reject_round($1, 1, 'Masa boş')", [round]);
    // Staff work counted as activity; once idle again the table is free.
    expect((await guestClose()).rowCount).toBe(0);
    await own(
      a.tenantId,
      `UPDATE visits SET opened_at = opened_at - interval '1 hour',
         last_activity_at = now() - interval '1 hour' WHERE id = $1`,
      [visit],
    );
    expect((await guestClose()).rowCount).toBe(1);
  });
});

describe('room charges', () => {
  it('are owed to the room, never at the till: nothing due, no settlement, closing needs no reason', async () => {
    const g = await freshGuest();
    const room = await place(runtime, g, { method: 'ROOM_CHARGE', lines: [TEA, BURGER] });
    await op(staff, as.manager, "approve_room_round($1, 1, 'F-7')", [room]);
    expect(await due(room)).toBe(0);
    const [, kitchen] = await ticketsOf(room);
    await op(staff, as.manager, "void_ticket_item($1, 1, $2, 'Bitti')", [
      kitchen!.id,
      kitchen!.version,
    ]);
    await serveAll(room);
    expect(
      await failure(
        op(staff, as.manager, "record_manual_settlement($1, $2, 'CASH', 5000)", [
          room,
          await version(room),
        ]),
      ),
    ).toEqual({ code: '23514', constraint: 'round_settlements_room_charge' });
    const detail = await op(staff, as.manager, 'visit_detail($1)', [g.visit]);
    expect(detail).toMatchObject({ dueMinor: 0, roomChargeMinor: 5000 });
    expect(detail.rounds[0]).toMatchObject({ dueMinor: 0, roomChargeMinor: 5000 });
    const open = await op(staff, as.manager, 'open_visits($1)', [g.branch]);
    expect(open.visits.find((v: Json) => v.id === g.visit)).toMatchObject({
      dueMinor: 0,
      roomChargeMinor: 5000,
    });
    const closed = await op(staff, as.staff, 'close_visit($1, $2)', [
      g.visit,
      await visitVersion(g.visit),
    ]);
    expect(closed).toMatchObject({ closeReason: null, dueMinor: 0, roomChargeMinor: 5000 });
  });

  it('do not hide what a pay-later round of the same visit owes', async () => {
    const g = await freshGuest();
    const room = await place(runtime, g, { method: 'ROOM_CHARGE' });
    await op(staff, as.manager, 'approve_room_round($1, 1)', [room]);
    const { round } = await accepted(g, [TEA]);
    await serveAll(room);
    await serveAll(round);
    const close = async () =>
      op(staff, as.staff, 'close_visit($1, $2)', [g.visit, await visitVersion(g.visit)]);
    expect(await failure(close())).toEqual({ code: '23514', constraint: 'visits_close_reason' });
    await op(staff, as.manager, "record_manual_settlement($1, $2, 'CARD_TERMINAL', 5000)", [
      round,
      await version(round),
    ]);
    expect(await close()).toMatchObject({ dueMinor: 0, roomChargeMinor: 5000 });
  });
});

describe('closed visits', () => {
  it('refuse every write but a late manual settlement, which is marked as such', async () => {
    const g = await freshGuest();
    const waiting = await place(runtime, g);
    const room = await place(runtime, g, { method: 'ROOM_CHARGE' });
    const { round: served, tickets } = await accepted(g, [TEA]);
    await serveAll(served);
    const call = await asGuest(runtime, g, "guest_create_call($1, 'WAITER')", [g.hash]);
    await op(staff, as.manager, "close_visit($1, $2, 'Gitti', true)", [
      g.visit,
      await visitVersion(g.visit),
    ]);
    const ticket = (await ticketsOf(served))[0]!;
    const refused = {
      accept: ['accept_round($1, $2)', [waiting, await version(waiting)]],
      reject: ["reject_round($1, $2, 'x')", [waiting, await version(waiting)]],
      approve: ['approve_room_round($1, $2)', [room, await version(room)]],
      cancel: ["cancel_round($1, $2, 'x')", [served, await version(served)]],
      advance: ['advance_ticket($1, $2)', [ticket.id, ticket.version]],
      revert: ['revert_ticket($1, $2)', [ticket.id, ticket.version]],
      cancelTicket: ["cancel_ticket($1, $2, 'x')", [ticket.id, ticket.version]],
      void: ["void_ticket_item($1, 1, $2, 'x')", [ticket.id, ticket.version]],
      acknowledge: ['acknowledge_call($1, $2)', [call.id, call.version + 1]],
      finish: ['finish_call($1, $2)', [call.id, call.version + 1]],
    } as const;
    const outcomes: Record<string, unknown> = {};
    for (const [name, [sql, params]] of Object.entries(refused))
      outcomes[name] = await failure(op(staff, as.owner, sql, [...params]));
    expect(outcomes).toEqual(
      Object.fromEntries(
        Object.keys(refused).map((k) => [k, { code: '23514', constraint: 'visits_closed' }]),
      ),
    );
    expect(tickets).toHaveLength(1);
    const settled = await op(staff, as.manager, "record_manual_settlement($1, $2, 'CASH', 5000)", [
      served,
      await version(served),
    ]);
    expect(settled.id).toBe(served);
    const detail = await op(staff, as.manager, 'visit_detail($1)', [g.visit]);
    expect(detail.rounds.find((r: Json) => r.id === served).settlement).toMatchObject({
      afterClose: true,
      source: 'MANUAL',
    });
    // No path leaves work on a closed visit, anywhere in the tenant.
    const left = await own(
      a.tenantId,
      `SELECT (SELECT count(*) FROM rounds r JOIN visits v ON v.id = r.visit_id
               WHERE v.closed_at IS NOT NULL
                 AND r.state IN ('AWAITING_STAFF', 'AWAITING_ROOM_APPROVAL', 'AWAITING_PAYMENT'))::int
              AS rounds,
              (SELECT count(*) FROM tickets t JOIN visits v ON v.id = t.visit_id
               WHERE v.closed_at IS NOT NULL AND t.state IN ('NEW', 'IN_PROGRESS', 'READY'))::int
              AS tickets`,
    );
    expect(left).toEqual([{ rounds: 0, tickets: 0 }]);
  });
});

describe('settlements', () => {
  it('a cancel after the settlement is flagged and leaves a refund due', async () => {
    const g = await freshGuest();
    const { round } = await accepted(g, [TEA]);
    await op(staff, as.manager, "record_manual_settlement($1, $2, 'CASH', 5000)", [
      round,
      await version(round),
    ]);
    await op(staff, as.manager, "cancel_round($1, $2, 'İade')", [round, await version(round)]);
    expect(await due(round)).toBe(-5000);
    const detail = await op(staff, as.manager, 'visit_detail($1)', [g.visit]);
    expect(detail.dueMinor).toBe(-5000);
    expect(detail.rounds[0].settlement).toMatchObject({
      voidedAfter: true,
      sameActorVoided: true,
      afterClose: false,
    });
  });

  it('against a void: a settlement second sees the new version, a void second is flagged', async () => {
    const g = await freshGuest();
    const { round, tickets } = await accepted(g, [TEA, BURGER]);
    const kitchen = tickets[1]!;
    const v = await version(round);
    const voidFirst = await race(
      {
        who: as.manager,
        call: "void_ticket_item($1, 1, $2, 'Bitti')",
        params: [kitchen.id, kitchen.version],
      },
      () => op(staff2, as.owner, "record_manual_settlement($1, $2, 'CASH', 25000)", [round, v]),
    );
    expect(voidFirst).toEqual({
      blocked: true,
      second: { code: '23514', constraint: 'rounds_version' },
    });
    expect(await due(round)).toBe(5000);

    const g2 = await freshGuest();
    const other = await accepted(g2, [TEA, BURGER]);
    const k2 = other.tickets[1]!;
    const settleFirst = await race(
      {
        who: as.manager,
        call: "record_manual_settlement($1, $2, 'CASH', 25000)",
        params: [other.round, await version(other.round)],
      },
      () => op(staff2, as.owner, "void_ticket_item($1, 1, $2, 'Bitti')", [k2.id, k2.version]),
    );
    expect(settleFirst).toEqual({ blocked: true, second: null });
    expect(await due(other.round)).toBe(-20000);
    const detail = await op(staff, as.manager, 'visit_detail($1)', [g2.visit]);
    expect(detail.rounds[0].settlement).toMatchObject({ voidedAfter: true });
  });
});

describe('stations', () => {
  it('a release holds its routes: a route removal waits for it, so no ticket lands on an archived station', async () => {
    const c = await writeTenant(owner, opsTenant('c'));
    const cOwner = await login(staff2, await firstOwner(owner, c.tenantId));
    const g = await guestAt(owner, c, 0);
    const bar = (
      await own(c.tenantId, "SELECT id, version FROM stations WHERE name = 'Bar'")
    )[0]! as { id: string; version: number };
    const released = gate();
    const committed = gate();
    // A guest order accepted at once (no staff approval), held open after its release.
    const order = withTenant(runtime, c.tenantId, async () => {
      await insertRound(runtime, g, { approval: false, lines: [TEA] });
      await runtime.query('SET CONSTRAINTS release_round IMMEDIATE');
      released.open();
      await committed.opened;
    });
    await released.opened;
    const removal = op(staff2, cOwner, "delete_station_route($1, NULL, 'BAR')", [g.branch]);
    expect(await stillWaiting(removal)).toBe(true);
    committed.open();
    await order;
    expect(await removal).toMatchObject({ removed: true });
    // The ticket did land on the bar, which therefore cannot be archived yet.
    expect(
      await failure(op(staff2, cOwner, 'archive_station($1, $2)', [bar.id, bar.version])),
    ).toEqual({ code: '23514', constraint: 'stations_busy' });
    // Orders after the removal go to the default station.
    const round = await withTenant(runtime, c.tenantId, () =>
      insertRound(runtime, g, { approval: false, lines: [TEA] }),
    );
    const stations = await own(
      c.tenantId,
      'SELECT s.name FROM tickets t JOIN stations s ON s.id = t.station_id WHERE t.round_id = $1',
      [round],
    );
    expect(stations).toEqual([{ name: 'Mutfak' }]);
    // The default station is never archived: its default route cannot go.
    const kitchen = (
      await own(c.tenantId, "SELECT id, version FROM stations WHERE name = 'Mutfak'")
    )[0]!;
    expect(
      await failure(op(staff2, cOwner, 'archive_station($1, $2)', [kitchen.id, kitchen.version])),
    ).toEqual({ code: '23514', constraint: 'stations_routed' });
  });
});

describe('round numbers', () => {
  it('are given at commit: an open order holds up no other, and numbers follow the commits', async () => {
    const g1 = await freshGuest();
    const g2 = await freshGuest();
    const inserted = gate();
    const release = gate();
    let first = '';
    let seenInside: unknown = 'unset';
    const holding = withTenant(runtime, a.tenantId, async () => {
      first = await insertRound(runtime, g1);
      seenInside = (await runtime.query('SELECT number FROM rounds WHERE id = $1', [first])).rows[0]
        ?.number;
      inserted.open();
      await release.opened;
    });
    await inserted.opened;
    const second = place(runtime2, g2);
    expect(await stillWaiting(second, 300)).toBe(false);
    const secondId = await second;
    release.open();
    await holding;
    expect(seenInside).toBeNull();
    const [r1, r2] = [await roundRow(first), await roundRow(secondId)];
    expect(r1.number).toBe((r2.number as number) + 1);
    // Numbering is part of recording the round: no new version, no audit row, no feed row.
    expect(r1.version).toBe(1);
    const trail = await su.query(
      "SELECT 1 FROM identity.audit_log WHERE entity = 'rounds' AND entity_id LIKE $1",
      [`%${first}%`],
    );
    expect(trail.rows).toEqual([]);
    const feed = await own(a.tenantId, 'SELECT kind FROM branch_feed WHERE entity_id = $1', [
      first,
    ]);
    expect(feed).toEqual([{ kind: 'ROUND' }]);
  });
});

describe('releases', () => {
  it('refuse a round released before its lines', async () => {
    const g = await freshGuest();
    const attempt = withTenant(runtime, a.tenantId, async () => {
      await runtime.query(
        `INSERT INTO rounds (tenant_id, id, visit_id, guest_id, point_id, menu_id, currency,
           request_key, fingerprint, payment_method, settings_version, settings, state,
           total_minor, note)
         VALUES ($1, $2, $3, $4, $5, $6, 'TRY', $7, 'f', 'PAY_LATER', $8, '{}',
           'AWAITING_STAFF', 5000, '')`,
        [g.tenant, randomUUID(), g.visit, g.id, g.point, g.menu, randomUUID(), '0'.repeat(32)],
      );
      await runtime.query('SET CONSTRAINTS release_round IMMEDIATE');
    });
    expect(await failure(attempt)).toEqual({
      code: '23514',
      constraint: 'rounds_released_without_lines',
    });
  });
});

describe('the feed', () => {
  it('is purged as a prefix per branch, never leaving a hole; a reader behind it resets', async () => {
    const branch = pointOf(b, 0).branchId;
    // Start from an empty feed of known shape: old, old, young, old (commit order is not age).
    await own(b.tenantId, 'DELETE FROM branch_feed WHERE branch_id = $1', [branch]);
    const head = (
      await own(b.tenantId, 'SELECT seq::int AS seq FROM branch_feed_heads WHERE branch_id = $1', [
        branch,
      ])
    )[0]!.seq as number;
    await own(
      b.tenantId,
      `INSERT INTO branch_feed (tenant_id, branch_id, seq, kind, entity_id, at)
       SELECT $1, $2, $3 + n, 'STOCK', 'x' || n,
              CASE WHEN n = 3 THEN now() ELSE now() - interval '49 hours' END
       FROM generate_series(1, 4) AS n`,
      [b.tenantId, branch, head],
    );
    await own(b.tenantId, 'UPDATE branch_feed_heads SET seq = $2 WHERE branch_id = $1', [
      branch,
      head + 4,
    ]);
    const purged = await su.query<{ seq: string }>('SELECT seq FROM feed_purge(1000) AS seq');
    expect(purged.rows.map((r) => Number(r.seq)).sort()).toEqual([head + 1, head + 2]);
    expect((await su.query('SELECT * FROM feed_purge(1000)')).rows).toEqual([]);
    const left = await own(
      b.tenantId,
      'SELECT seq::int AS seq FROM branch_feed WHERE branch_id = $1 ORDER BY seq',
      [branch],
    );
    expect(left.map((r) => r.seq)).toEqual([head + 3, head + 4]);
    const read = (after: number) => op(staff, as.otherOwner, 'feed_read($1, $2)', [branch, after]);
    expect(await read(head)).toMatchObject({ reset: true, seq: head + 4 });
    expect((await read(head + 2)).events.map((e: Json) => e.seq)).toEqual([head + 3, head + 4]);
  });

  it('notifies a branch once per transaction, deferred releases included', async () => {
    const listener = await connect(db.owner);
    const heard: string[] = [];
    listener.on('notification', (n) => heard.push(n.payload ?? ''));
    await listener.query('LISTEN qr_feed');
    try {
      const g = await freshGuest();
      const { tickets } = await accepted(g, [TEA]);
      await new Promise((resolve) => setTimeout(resolve, 100));
      heard.length = 0;
      await withTenant(owner, a.tenantId, async () => {
        // A feed row first, then a round whose release fires after the first numbering.
        await owner.query('UPDATE tickets SET updated_at = now() WHERE id = $1', [tickets[0]!.id]);
        await insertRound(owner, g, { approval: false, lines: [TEA] });
      });
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(heard).toEqual([g.branch]);
    } finally {
      await listener.end();
    }
  });
});

describe('service calls', () => {
  it('are at most 10 per visit in 10 minutes, however often they are withdrawn', async () => {
    const g = await freshGuest();
    for (let i = 0; i < 10; i++) {
      const call = await asGuest(runtime, g, "guest_create_call($1, 'WAITER')", [g.hash]);
      await asGuest(runtime, g, 'guest_withdraw_call($1, $2)', [g.hash, call.id]);
    }
    for (const kind of ['WAITER', 'BILL'])
      expect(
        await failure(asGuest(runtime, g, 'guest_create_call($1, $2)', [g.hash, kind])),
      ).toEqual({ code: '23514', constraint: 'service_calls_rate' });
  });
});

describe('the contract', () => {
  it('answers edge cases as documented (docs/operasyon.md "E1 sözleşmesi")', async () => {
    const g = await freshGuest();
    const { tickets } = await accepted(g, [TEA]);
    const t = tickets[0]!;
    expect(
      await op(staff, as.manager, "void_ticket_item($1, 99, $2, 'x')", [t.id, t.version]),
    ).toBeNull();
    expect(await asGuest(runtime, g, 'guest_rounds_token($1)', ['0'.repeat(64)])).toBeNull();
    const checks = {
      nullName: ['create_station($1, NULL)', [g.branch]],
      blankName: ["create_station($1, ' ')", [g.branch]],
      position: ["create_station($1, 'Fırın', 1000)", [g.branch]],
    } as const;
    const outcomes: Record<string, unknown> = {};
    for (const [name, [sql, params]] of Object.entries(checks))
      outcomes[name] = await failure(op(staff, as.manager, sql, [...params]));
    expect(outcomes).toEqual({
      nullName: { code: '23502' },
      blankName: { code: '23514', constraint: 'stations_name_text' },
      position: { code: '23514', constraint: 'stations_position' },
    });
    const station = await op(staff, as.manager, "create_station($1, 'Fırın')", [g.branch]);
    expect(
      await failure(
        op(staff, as.manager, "set_station_route($1, NULL, 'bar', $2)", [g.branch, station.id]),
      ),
    ).toEqual({ code: '23514', constraint: 'station_routes_routing_key' });
  });
});
