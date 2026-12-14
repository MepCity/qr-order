import {
  CALL_STATES,
  ROUND_STATES,
  SETTLEMENT_METHODS,
  TICKET_STATES,
  canMoveCall,
  canMoveRound,
  canMoveTicket,
  can,
  guestRoundStatus,
  type StaffAction,
  type TicketState,
} from '@qr/domain';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withTenant, writeTenant, type WrittenTenant } from '../../src/index.js';
import {
  BURGER,
  COMBO,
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

let db: Scratch;
let owner: pg.Client, su: pg.Client, runtime: pg.Client, runtime2: pg.Client;
let staff: pg.Client, staff2: pg.Client;
let a: WrittenTenant, b: WrittenTenant;
const as = {} as { owner: Login; manager: Login; staff: Login; otherOwner: Login };
const ids = {} as { owner: string; manager: string; staff: string };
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
  ids.owner = users.owner.id;
  ids.manager = users.manager.id;
  ids.staff = users.staff.id;
}, 60_000);
afterAll(async () => {
  for (const client of [staff2, staff, runtime2, runtime, su, owner]) await client?.end();
  await db?.drop();
});

/** A guest at a point of tenant A no other test uses. */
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
const itemsOf = (round: string) =>
  own<{ station: string; line: number; selection: number | null; status: string }>(
    a.tenantId,
    `SELECT s.name AS station, i.line_position AS line, i.selection_position AS selection, i.status
     FROM ticket_items i JOIN tickets t ON t.id = i.ticket_id JOIN stations s ON s.id = t.station_id
     WHERE i.round_id = $1 ORDER BY 2, 3 NULLS FIRST, 1`,
    [round],
  );
const eventsOf = (round: string) =>
  own<{ event_type: string; dedupe_key: string }>(
    a.tenantId,
    // In the order of the dedupe key; the id is random.
    'SELECT event_type, dedupe_key FROM outbox WHERE round_id = $1 ORDER BY dedupe_key',
    [round],
  );
const version = async (round: string) => (await roundRow(round)).version as number;

/** Accepts a waiting round as the owner and returns its tickets. */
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

describe('the database rules match @qr/domain', () => {
  it('for every round, ticket and call transition', async () => {
    const pairs = <S extends string>(states: readonly S[]) =>
      states.flatMap((from) => states.map((to) => [from, to] as const));
    const check = async (fn: string, states: readonly string[]) => {
      const { rows } = await su.query<{ from: string; to: string; ok: boolean }>(
        `SELECT f AS from, t AS to, ${fn}(f, t) AS ok
         FROM unnest($1::text[]) AS f CROSS JOIN unnest($1::text[]) AS t`,
        [states],
      );
      return rows;
    };
    expect(await check('round_transition_allowed', ROUND_STATES)).toEqual(
      expect.arrayContaining(
        pairs(ROUND_STATES).map(([from, to]) => ({ from, to, ok: canMoveRound(from, to) })),
      ),
    );
    expect(await check('ticket_transition_allowed', TICKET_STATES)).toEqual(
      expect.arrayContaining(
        pairs(TICKET_STATES).map(([from, to]) => ({ from, to, ok: canMoveTicket(from, to) })),
      ),
    );
    expect(await check('call_transition_allowed', CALL_STATES)).toEqual(
      expect.arrayContaining(
        pairs(CALL_STATES).map(([from, to]) => ({ from, to, ok: canMoveCall(from, to) })),
      ),
    );
  });

  it('for the status a guest sees, and the states the tables admit', async () => {
    const ticketSets: TicketState[][] = [
      [],
      ['NEW'],
      ['CANCELLED'],
      ['NEW', 'READY'],
      ['IN_PROGRESS', 'SERVED'],
      ['READY', 'CANCELLED'],
      ['SERVED', 'SERVED'],
      ['SERVED', 'CANCELLED'],
    ];
    const cases = ROUND_STATES.flatMap((state) =>
      ticketSets.map((tickets) => ({ state, tickets })),
    );
    const { rows } = await su.query<{ status: string }>(
      `SELECT guest_round_status(c->>'state',
         ARRAY(SELECT jsonb_array_elements_text(c->'tickets'))) AS status
       FROM jsonb_array_elements($1::jsonb) WITH ORDINALITY AS x(c, n) ORDER BY n`,
      [JSON.stringify(cases)],
    );
    expect(rows.map((r) => r.status)).toEqual(
      cases.map((c) => guestRoundStatus(c.state, c.tickets)),
    );
    const checks = await su.query<{ name: string; def: string }>(
      `SELECT conname AS name, pg_get_constraintdef(oid) AS def FROM pg_constraint
       WHERE conname IN ('rounds_state', 'tickets_state', 'service_calls_state')`,
    );
    const def = (name: string) => checks.rows.find((r) => r.name === name)?.def ?? '';
    for (const state of ROUND_STATES) expect(def('rounds_state')).toContain(`'${state}'`);
    for (const state of TICKET_STATES) expect(def('tickets_state')).toContain(`'${state}'`);
    for (const state of CALL_STATES) expect(def('service_calls_state')).toContain(`'${state}'`);
    const methods = await su.query<{ def: string }>(
      `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
       WHERE conname = 'round_settlements_method'`,
    );
    // The manual methods, and ONLINE for the provider shares of stage G (0009 as amended).
    expect(methods.rows[0]!.def.match(/'[A-Z_]+'/g)).toEqual(
      [...SETTLEMENT_METHODS, 'ONLINE'].map((m) => `'${m}'`),
    );
  });

  it('for the busy rule: one function (visit_busy) for the cleanup job and the close guard', async () => {
    // close_visit has no copy of the rule; every combination is in operations-guards.test.ts.
    const fns = await su.query<{ name: string }>(
      "SELECT proname AS name FROM pg_proc WHERE proname LIKE '%visit_busy%' ORDER BY 1",
    );
    expect(fns.rows.map((r) => r.name)).toEqual(['visit_busy']);
  });
});

describe('rounds', () => {
  it('are accepted at commit without staff approval, with tickets per station and set menu component', async () => {
    const g = await freshGuest();
    const round = await place(runtime, g, {
      approval: false,
      lines: [TEA, BURGER, COMBO, { ...COMBO, drink: 'plain' }],
    });
    const row = await roundRow(round);
    expect(row).toMatchObject({ state: 'ACCEPTED', accepted_by: null, version: 2 });
    expect(row.accepted_at).not.toBeNull();
    expect((await ticketsOf(round)).map((t) => [t.station, t.state])).toEqual([
      ['Bar', 'NEW'],
      ['Mutfak', 'NEW'],
    ]);
    // The ayran of the first set menu is made at the bar; the plain one has no component.
    expect(await itemsOf(round)).toEqual([
      { station: 'Bar', line: 0, selection: null, status: 'ACTIVE' },
      { station: 'Mutfak', line: 1, selection: null, status: 'ACTIVE' },
      { station: 'Mutfak', line: 2, selection: null, status: 'ACTIVE' },
      { station: 'Bar', line: 2, selection: 0, status: 'ACTIVE' },
      { station: 'Mutfak', line: 3, selection: null, status: 'ACTIVE' },
    ]);
    expect((await eventsOf(round)).map((e) => e.event_type)).toEqual([
      'ROUND_ACCEPTED',
      'ROUND_SUBMITTED',
    ]);
  });

  it('wait for staff when asked, and are accepted once, against the version read', async () => {
    const g = await freshGuest();
    const round = await place(runtime, g);
    expect(await roundRow(round)).toMatchObject({ state: 'AWAITING_STAFF', version: 1 });
    expect(await ticketsOf(round)).toEqual([]);
    const inbox = await op(staff, as.staff, 'inbox($1)', [g.branch]);
    expect(inbox.rounds.map((r: Json) => r.id)).toContain(round);

    const done = await op(staff, as.staff, 'accept_round($1, $2)', [round, 1]);
    expect(done).toMatchObject({ id: round, state: 'ACCEPTED', version: 2, acceptedBy: ids.staff });
    expect(await failure(op(staff, as.staff, 'accept_round($1, $2)', [round, 1]))).toEqual({
      code: '23514',
      constraint: 'rounds_version',
    });
    expect(await failure(op(staff, as.staff, 'accept_round($1, $2)', [round, 2]))).toEqual({
      code: '23514',
      constraint: 'rounds_transition',
    });
    expect(await ticketsOf(round)).toHaveLength(1);
  });

  it('are rejected with a reason, which ends what they count against the spend limit', async () => {
    const g = await freshGuest();
    const spend = async () =>
      (
        await withTenant(runtime, g.tenant, () =>
          runtime.query<{ s: string }>('SELECT visit_spend($1)::text AS s', [g.visit]),
        )
      ).rows[0]!.s;
    const round = await place(runtime, g);
    expect(await spend()).toBe('5000');
    expect(
      await failure(op(staff, as.staff, 'reject_round($1, $2, $3)', [round, 1, '  '])),
    ).toEqual({ code: '22023', constraint: 'operations_reason_required' });
    expect(
      await failure(op(staff, as.staff, 'reject_round($1, $2, $3)', [round, 1, 'x'.repeat(201)])),
    ).toEqual({ code: '22023', constraint: 'operations_reason_length' });
    const rejected = await op(staff, as.staff, 'reject_round($1, $2, $3)', [round, 1, ' Kapalı ']);
    expect(rejected).toMatchObject({ state: 'REJECTED', endReason: 'Kapalı', endedBy: ids.staff });
    expect(await spend()).toBe('0');
    expect(await eventsOf(round)).toHaveLength(1);
  });

  it('are withdrawn by their own session only, while they wait', async () => {
    const g = await freshGuest();
    const other = await freshGuest();
    const round = await place(runtime, g);
    expect(await asGuest(runtime, other, 'guest_withdraw_round($1, $2)', [other.hash, round])).toBe(
      null,
    );
    // Another tenant's context finds nothing either.
    expect(
      await asGuest(runtime, { ...g, tenant: b.tenantId }, 'guest_withdraw_round($1, $2)', [
        g.hash,
        round,
      ]),
    ).toBe(null);
    const withdrawn = await asGuest(runtime, g, 'guest_withdraw_round($1, $2)', [g.hash, round]);
    expect(withdrawn).toMatchObject({ id: round, state: 'WITHDRAWN', status: 'WITHDRAWN' });
    expect(
      await failure(asGuest(runtime, g, 'guest_withdraw_round($1, $2)', [g.hash, round])),
    ).toEqual({ code: '23514', constraint: 'rounds_transition' });
  });

  it('show the guest its own rounds with the slowest ticket, and a token that follows them', async () => {
    const g = await freshGuest();
    const read = () => asGuest(runtime, g, 'guest_rounds($1)', [g.hash]);
    const empty = await read();
    expect(empty.rounds).toEqual([]);
    const { round, tickets } = await accepted(g);
    const first = await read();
    expect(first.token).not.toBe(empty.token);
    expect(first.rounds).toMatchObject([{ id: round, state: 'ACCEPTED', status: 'RECEIVED' }]);
    expect(await asGuest(runtime, g, 'guest_rounds_token($1)', [g.hash])).toBe(first.token);
    await advance(as.staff, tickets[0]!);
    const second = await read();
    expect(second.token).not.toBe(first.token);
    expect(second.rounds[0].status).toBe('RECEIVED');
    await advance(as.staff, tickets[1]!);
    expect((await read()).rounds[0].status).toBe('PREPARING');
    // Someone else's session reads nothing of it; an unknown one reads nothing at all.
    const other = await freshGuest();
    expect((await asGuest(runtime, other, 'guest_rounds($1)', [other.hash])).rounds).toEqual([]);
    expect(await asGuest(runtime, g, 'guest_rounds($1)', ['0'.repeat(64)])).toBe(null);
  });

  it("show the visit's open and acknowledged calls, to every session of that visit only", async () => {
    // Two sessions at the same table (the same visit) and a guest at another table.
    const table = nextPoint++;
    const g = await guestAt(owner, a, table);
    const mate = await guestAt(owner, a, table);
    expect(mate.visit).toBe(g.visit);
    const stranger = await freshGuest();
    const read = (who = g) => asGuest(runtime, who, 'guest_rounds($1)', [who.hash]);
    const token = (who = g) => asGuest(runtime, who, 'guest_rounds_token($1)', [who.hash]);
    const before = await read();
    expect(before.calls).toEqual([]);

    const call = await asGuest(runtime, g, "guest_create_call($1, 'WAITER')", [g.hash]);
    const opened = await read();
    expect(opened.token).not.toBe(before.token);
    expect(await token()).toBe(opened.token);
    expect(opened.calls).toEqual([
      {
        id: call.id,
        version: call.version,
        kind: 'WAITER',
        state: 'OPEN',
        createdAt: call.createdAt,
        acknowledgedAt: null,
      },
    ]);
    // The table's call: the other session of the visit sees it; no other visit does.
    expect((await read(mate)).calls).toMatchObject([{ id: call.id, state: 'OPEN' }]);
    expect((await read(stranger)).calls).toEqual([]);
    const strangerToken = await token(stranger);

    const seen = await op(staff, as.staff, 'acknowledge_call($1, $2)', [call.id, call.version]);
    const acknowledged = await read();
    expect(acknowledged.token).not.toBe(opened.token);
    expect(acknowledged.calls).toMatchObject([
      { id: call.id, state: 'ACKNOWLEDGED', version: seen.version },
    ]);
    expect(acknowledged.calls[0].acknowledgedAt).not.toBeNull();
    expect(JSON.stringify(acknowledged.calls)).not.toContain('acknowledgedBy');

    await op(staff, as.staff, 'finish_call($1, $2)', [call.id, seen.version]);
    const done = await read();
    expect(done.calls).toEqual([]);
    expect(done.token).not.toBe(acknowledged.token);
    // Nothing of that visit moved the stranger's token.
    expect(await token(stranger)).toBe(strangerToken);

    // A withdrawn call drops out as well.
    const bill = await asGuest(runtime, mate, "guest_create_call($1, 'BILL')", [mate.hash]);
    expect((await read()).calls).toMatchObject([{ id: bill.id, kind: 'BILL', state: 'OPEN' }]);
    await asGuest(runtime, g, 'guest_withdraw_call($1, $2)', [g.hash, bill.id]);
    expect((await read()).calls).toEqual([]);
  });

  it('waiting for payment are settled by hand for exactly what they owe, once', async () => {
    const g = await freshGuest();
    const round = await place(runtime, g, { method: 'ONLINE', lines: [TEA, BURGER] });
    expect(await roundRow(round)).toMatchObject({ state: 'AWAITING_PAYMENT' });
    const settle = (who: Login, v: number, amount: number, method = 'CASH') =>
      op(staff, who, 'record_manual_settlement($1, $2, $3, $4)', [round, v, method, amount]);
    expect(await failure(settle(as.staff, 1, 25000))).toEqual({ code: '42501' });
    for (const unknown of ['GOLD', 'CARD', 'ONLINE'])
      expect(await failure(settle(as.manager, 1, 25000, unknown))).toEqual({
        code: '22023',
        constraint: 'round_settlements_method',
      });
    expect(await failure(settle(as.manager, 1, 24000))).toEqual({
      code: '23514',
      constraint: 'round_settlements_amount',
    });
    expect(await settle(as.manager, 1, 25000)).toMatchObject({
      state: 'ACCEPTED',
      acceptedBy: ids.manager,
    });
    expect(await ticketsOf(round)).toHaveLength(2);
    // A second record is refused before the amount is looked at: since stage G a round may be
    // collected in parts, and one that owes nothing has nothing left to collect (the clearer
    // answer wins over a wrong amount).
    for (const amount of [25000, 0, 1])
      expect(await failure(settle(as.manager, 2, amount))).toEqual({
        code: '23514',
        constraint: 'round_settlements_nothing_due',
      });
    const detail = await op(staff, as.manager, 'visit_detail($1)', [g.visit]);
    const mine = detail.rounds.find((r: Json) => r.id === round);
    expect(mine).toMatchObject({
      dueMinor: 0,
      settlement: {
        method: 'CASH',
        amountMinor: 25000,
        source: 'MANUAL',
        afterClose: false,
        voidedAfter: false,
      },
    });
  });

  it('waiting for room approval are approved by a manager with a reference', async () => {
    const g = await freshGuest();
    const round = await place(runtime, g, { method: 'ROOM_CHARGE' });
    expect(
      await failure(op(staff, as.staff, 'approve_room_round($1, $2, $3)', [round, 1, 'R-1'])),
    ).toEqual({ code: '42501' });
    expect(
      await op(staff, as.manager, 'approve_room_round($1, $2, $3)', [round, 1, 'R-1']),
    ).toMatchObject({ state: 'ACCEPTED', approvalRef: 'R-1' });
  });

  it('are numbered per branch and business day, each tenant on its own', async () => {
    const g = await freshGuest();
    const first = (await roundRow(await place(runtime, g))).number as number;
    const second = (await roundRow(await place(runtime, g))).number as number;
    expect(second).toBe(first + 1);
    const elsewhere = await guestAt(owner, b, 0);
    const before = await own(b.tenantId, 'SELECT count(*)::int AS n FROM rounds');
    const round = await place(runtime, elsewhere);
    const row = (await own(b.tenantId, 'SELECT number FROM rounds WHERE id = $1', [round]))[0]!;
    expect(row.number).toBe(before[0]!.n + 1);
  });

  it('are cancelled after acceptance only by orders.void, voiding every line', async () => {
    const g = await freshGuest();
    const { round } = await accepted(g);
    const v = await version(round);
    expect(
      await failure(op(staff, as.staff, 'cancel_round($1, $2, $3)', [round, v, 'Yanlış'])),
    ).toEqual({ code: '42501' });
    const cancelled = await op(staff, as.manager, 'cancel_round($1, $2, $3)', [round, v, 'Yanlış']);
    expect(cancelled).toMatchObject({ state: 'CANCELLED', endReason: 'Yanlış' });
    expect((await ticketsOf(round)).map((t) => t.state)).toEqual(['CANCELLED', 'CANCELLED']);
    expect((await eventsOf(round)).map((e) => e.event_type)).toEqual([
      'LINE_VOIDED',
      'LINE_VOIDED',
      'ROUND_ACCEPTED',
      'ROUND_CANCELLED',
      'ROUND_SUBMITTED',
    ]);
    const due = await own(a.tenantId, 'SELECT round_due($1)::int AS due', [round]);
    expect(due[0]!.due).toBe(0);
  });
});

describe('tickets', () => {
  it('move forward and one step back, and the last one served completes the round', async () => {
    const g = await freshGuest();
    const { round, tickets } = await accepted(g);
    const [bar, kitchen] = tickets;
    let t = await advance(as.staff, bar!);
    expect(t).toMatchObject({ state: 'IN_PROGRESS', version: 2 });
    t = await advance(as.staff, { id: bar!.id, version: 2 });
    expect(t.state).toBe('READY');
    const pass = await op(staff, as.staff, 'pass_board($1)', [g.branch]);
    expect(pass.tickets.map((x: Json) => x.id)).toContain(bar!.id);
    t = await op(staff, as.staff, 'revert_ticket($1, $2)', [bar!.id, 3]);
    expect(t).toMatchObject({ state: 'IN_PROGRESS', readyAt: null });
    // Back to NEW makes the ticket look unstarted: orders.void (operations-guards.test.ts).
    expect(await failure(op(staff, as.staff, 'revert_ticket($1, $2)', [bar!.id, 4]))).toEqual({
      code: '42501',
    });
    t = await op(staff, as.manager, 'revert_ticket($1, $2)', [bar!.id, 4]);
    expect(t).toMatchObject({ state: 'NEW', startedAt: null, firstStartedAt: expect.any(String) });
    expect(await failure(op(staff, as.staff, 'revert_ticket($1, $2)', [bar!.id, 5]))).toEqual({
      code: '23514',
      constraint: 'tickets_transition',
    });
    expect(await failure(advance(as.staff, { id: kitchen!.id, version: 9 }))).toEqual({
      code: '23514',
      constraint: 'tickets_version',
    });
    await serveAll(round);
    expect(await roundRow(round)).toMatchObject({ state: 'COMPLETED' });
    expect((await roundRow(round)).completed_at).not.toBeNull();
  });

  it('lose items by void: staff only while NEW, a line voids its components elsewhere', async () => {
    const g = await freshGuest();
    const { round, tickets } = await accepted(g, [COMBO, TEA]);
    const [bar, kitchen] = tickets;
    // Bar has the tea (line 1) and the ayran of the set menu (line 0); the kitchen the menu.
    await advance(as.staff, kitchen!);
    expect(
      await failure(op(staff, as.staff, 'void_ticket_item($1, 1, 2, $2)', [kitchen!.id, 'Bitti'])),
    ).toEqual({ code: '42501' });
    const card = await op(staff, as.manager, 'void_ticket_item($1, 1, 2, $2)', [
      kitchen!.id,
      'Bitti',
    ]);
    // The only item of the kitchen ticket is gone: the ticket is cancelled.
    expect(card).toMatchObject({ state: 'CANCELLED', items: [{ status: 'VOIDED' }] });
    expect(await itemsOf(round)).toEqual([
      { station: 'Mutfak', line: 0, selection: null, status: 'VOIDED' },
      { station: 'Bar', line: 0, selection: 0, status: 'VOIDED' },
      { station: 'Bar', line: 1, selection: null, status: 'ACTIVE' },
    ]);
    const voids = await own(
      a.tenantId,
      'SELECT line_position, amount_minor::int AS amount FROM line_voids WHERE round_id = $1',
      [round],
    );
    expect(voids).toEqual([{ line_position: 0, amount: 30000 }]);
    expect((await own(a.tenantId, 'SELECT round_due($1)::int AS due', [round]))[0]!.due).toBe(5000);
    // Staff may void the tea while the bar ticket is still NEW.
    const barNow = (await ticketsOf(round)).find((t) => t.id === bar!.id)!;
    const items = (await op(staff, as.staff, 'station_board($1)', [g.branch])).tickets.find(
      (x: Json) => x.id === bar!.id,
    ).items as Json[];
    const tea = items.find((i) => i.linePosition === 1)!;
    expect(
      await op(staff, as.staff, 'void_ticket_item($1, $2, $3, $4)', [
        bar!.id,
        tea.itemNo,
        barNow.version,
        'İstemedi',
      ]),
    ).toMatchObject({ state: 'CANCELLED' });
    const barAfter = (await ticketsOf(round)).find((t) => t.id === bar!.id)!;
    expect(
      await failure(
        op(staff, as.staff, 'void_ticket_item($1, $2, $3, $4)', [
          bar!.id,
          tea.itemNo,
          barAfter.version,
          'tekrar',
        ]),
      ),
    ).toEqual({ code: '23514', constraint: 'ticket_items_voided' });
    // Every line voided: the round ends cancelled, by the last void.
    expect(await roundRow(round)).toMatchObject({
      state: 'CANCELLED',
      ended_by: ids.staff,
      end_reason: 'İstemedi',
    });
    // Two voids, two events with their own keys.
    expect((await eventsOf(round)).filter((e) => e.event_type === 'LINE_VOIDED')).toEqual([
      { event_type: 'LINE_VOIDED', dedupe_key: `LINE_VOIDED:${round}:0` },
      { event_type: 'LINE_VOIDED', dedupe_key: `LINE_VOIDED:${round}:1` },
    ]);
  });

  it('are cancelled by staff while NEW, and a round with one line left completes', async () => {
    const g = await freshGuest();
    const { round, tickets } = await accepted(g);
    const [bar, kitchen] = tickets;
    const cancelled = await op(staff, as.staff, 'cancel_ticket($1, $2, $3)', [
      bar!.id,
      bar!.version,
      'Yok',
    ]);
    expect(cancelled).toMatchObject({ state: 'CANCELLED', cancelledBy: ids.staff });
    await advance(as.staff, kitchen!);
    expect(
      await failure(op(staff, as.staff, 'cancel_ticket($1, $2, $3)', [kitchen!.id, 2, 'Yok'])),
    ).toEqual({ code: '42501' });
    await serveAll(round);
    expect(await roundRow(round)).toMatchObject({ state: 'COMPLETED' });
    const spend = await own(a.tenantId, 'SELECT visit_spend($1)::int AS s', [g.visit]);
    expect(spend[0]!.s).toBe(20000);
  });

  it('refuse a qr_runtime that writes states, tickets or voids itself', async () => {
    const g = await freshGuest();
    const round = await place(runtime, g);
    const attempt = (sql: string, params: unknown[]) =>
      failure(withTenant(runtime, g.tenant, () => runtime.query(sql, params)));
    expect(await attempt("UPDATE rounds SET state = 'ACCEPTED' WHERE id = $1", [round])).toEqual({
      code: '42501',
    });
    expect(await attempt('SELECT * FROM tickets WHERE round_id = $1', [round])).toEqual({
      code: '42501',
    });
    expect(
      await attempt(
        `INSERT INTO line_voids (tenant_id, round_id, line_position, amount_minor, reason,
           voided_by) VALUES ($1, $2, 0, 5000, 'x', gen_random_uuid())`,
        [g.tenant, round],
      ),
    ).toEqual({ code: '42501' });
    expect(
      await attempt(
        `INSERT INTO service_calls (tenant_id, id, visit_id, branch_id, point_id, kind)
         VALUES ($1, gen_random_uuid(), $2, $3, $4, 'WAITER')`,
        [g.tenant, g.visit, g.branch, g.point],
      ),
    ).toEqual({ code: '42501' });
    // A guest cannot place a round that starts accepted either.
    expect(
      await failure(
        withTenant(runtime, g.tenant, async () => {
          const id = await insertRound(runtime, g);
          await runtime.query("UPDATE rounds SET state = 'ACCEPTED' WHERE id = $1", [id]);
        }),
      ),
    ).toEqual({ code: '42501' });
  });
});

describe('service calls', () => {
  it('are one open call per kind and visit, acknowledged, finished or withdrawn', async () => {
    const g = await freshGuest();
    const call = (kind: string) => asGuest(runtime, g, 'guest_create_call($1, $2)', [g.hash, kind]);
    expect(await failure(call('DANCE'))).toEqual({
      code: '22023',
      constraint: 'service_calls_kind',
    });
    const waiter = await call('WAITER');
    expect(waiter).toMatchObject({ kind: 'WAITER', state: 'OPEN', version: 1 });
    expect((await call('WAITER')).id).toBe(waiter.id);
    const bill = await call('BILL');
    expect(bill.id).not.toBe(waiter.id);
    const inbox = await op(staff, as.staff, 'inbox($1)', [g.branch]);
    expect(inbox.calls.map((c: Json) => c.id)).toEqual(
      expect.arrayContaining([waiter.id, bill.id]),
    );
    const seen = await op(staff, as.staff, 'acknowledge_call($1, $2)', [waiter.id, 1]);
    expect(seen).toMatchObject({ state: 'ACKNOWLEDGED', acknowledgedBy: ids.staff, version: 2 });
    expect(
      await failure(asGuest(runtime, g, 'guest_withdraw_call($1, $2)', [g.hash, waiter.id])),
    ).toEqual({ code: '23514', constraint: 'service_calls_transition' });
    expect(await op(staff, as.staff, 'finish_call($1, $2)', [waiter.id, 2])).toMatchObject({
      state: 'DONE',
    });
    const other = await freshGuest();
    expect(
      await asGuest(runtime, other, 'guest_withdraw_call($1, $2)', [other.hash, bill.id]),
    ).toBe(null);
    expect(
      await asGuest(runtime, g, 'guest_withdraw_call($1, $2)', [g.hash, bill.id]),
    ).toMatchObject({ state: 'WITHDRAWN' });
    // Pressed again after it was answered: a new call.
    expect((await call('WAITER')).id).not.toBe(waiter.id);
  });

  it('survive their guest session being deleted', async () => {
    const g = await freshGuest();
    const call = await asGuest(runtime, g, 'guest_create_call($1, $2)', [g.hash, 'WAITER']);
    await own(a.tenantId, 'DELETE FROM guests WHERE id = $1', [g.id]);
    const rows = await own(a.tenantId, 'SELECT guest_id, state FROM service_calls WHERE id = $1', [
      call.id,
    ]);
    expect(rows).toEqual([{ guest_id: null, state: 'OPEN' }]);
  });
});

describe('visits', () => {
  it('are closed only when idle of work, by force with a reason, and close their calls', async () => {
    const g = await freshGuest();
    const waiting = await place(runtime, g);
    const { round: cooking } = await accepted(g);
    const call = await asGuest(runtime, g, 'guest_create_call($1, $2)', [g.hash, 'BILL']);
    const visit = (await own(a.tenantId, 'SELECT version FROM visits WHERE id = $1', [g.visit]))[0]!
      .version as number;
    const close = (who: Login, args: unknown[]) =>
      op(staff, who, 'close_visit($1, $2, $3, $4)', [g.visit, ...args]);
    expect(await failure(close(as.staff, [visit, null, false]))).toEqual({
      code: '23514',
      constraint: 'visits_busy',
    });
    expect(await failure(close(as.staff, [visit, 'Gitti', true]))).toEqual({ code: '42501' });
    expect(await failure(close(as.manager, [visit, null, true]))).toEqual({
      code: '22023',
      constraint: 'operations_reason_required',
    });
    expect(await failure(close(as.manager, [visit + 1, 'Gitti', true]))).toEqual({
      code: '23514',
      constraint: 'visits_version',
    });
    const closed = await close(as.manager, [visit, 'Gitti', true]);
    expect(closed).toMatchObject({
      version: visit + 1,
      closedBy: ids.manager,
      closeReason: 'Gitti',
      dueMinor: 0,
    });
    expect(await roundRow(waiting)).toMatchObject({ state: 'REJECTED', end_reason: 'Gitti' });
    expect(await roundRow(cooking)).toMatchObject({ state: 'CANCELLED' });
    const calls = await own(a.tenantId, 'SELECT state FROM service_calls WHERE id = $1', [call.id]);
    expect(calls).toEqual([{ state: 'DONE' }]);
    const events = await own(
      a.tenantId,
      "SELECT payload->>'visitId' AS visit FROM outbox WHERE event_type = 'VISIT_CLOSED' AND payload->>'visitId' = $1",
      [g.visit],
    );
    expect(events).toHaveLength(1);
    expect(await failure(close(as.manager, [visit + 1, 'Gitti', true]))).toEqual({
      code: '23514',
      constraint: 'visits_closed',
    });
    // Calls need an open visit.
    expect(
      await failure(asGuest(runtime, g, 'guest_create_call($1, $2)', [g.hash, 'WAITER'])),
    ).toEqual({ code: '23514', constraint: 'service_calls_open_visit' });
    // The session of a closed visit reads and withdraws nothing, whatever the API checked first.
    for (const [fn, params] of [
      ['guest_rounds($1)', [g.hash]],
      ['guest_rounds_token($1)', [g.hash]],
      ['guest_withdraw_round($1, $2)', [g.hash, waiting]],
      ['guest_withdraw_call($1, $2)', [g.hash, call.id]],
    ] as const)
      expect({ fn, r: await asGuest(runtime, g, fn, [...params]) }).toEqual({ fn, r: null });
  });

  it('end what an idle AUTO visit lets its sessions read or withdraw', async () => {
    const g = await freshGuest();
    const waiting = await place(runtime, g);
    const call = await asGuest(runtime, g, 'guest_create_call($1, $2)', [g.hash, 'WAITER']);
    expect((await asGuest(runtime, g, 'guest_rounds($1)', [g.hash])).rounds).toHaveLength(1);
    await own(
      a.tenantId,
      `UPDATE visits SET mode = 'AUTO', idle_minutes = 10, opened_at = now() - interval '1 hour',
         last_activity_at = now() - interval '11 minutes' WHERE id = $1`,
      [g.visit],
    );
    for (const [fn, params] of [
      ['guest_rounds($1)', [g.hash]],
      ['guest_rounds_token($1)', [g.hash]],
      ['guest_withdraw_round($1, $2)', [g.hash, waiting]],
      ['guest_withdraw_call($1, $2)', [g.hash, call.id]],
    ] as const)
      expect({ fn, r: await asGuest(runtime, g, fn, [...params]) }).toEqual({ fn, r: null });
    expect(await roundRow(waiting)).toMatchObject({ state: 'AWAITING_STAFF' });
  });

  it('with money due close only with a reason, and staff open new ones', async () => {
    const g = await freshGuest();
    const { round } = await accepted(g, [TEA]);
    await serveAll(round);
    const visit = (await own(a.tenantId, 'SELECT version FROM visits WHERE id = $1', [g.visit]))[0]!
      .version as number;
    const close = (reason: string | null) =>
      op(staff, as.staff, 'close_visit($1, $2, $3)', [g.visit, visit, reason]);
    expect(await failure(close(null))).toEqual({
      code: '23514',
      constraint: 'visits_close_reason',
    });
    expect(await close('Ödemedi')).toMatchObject({ closeReason: 'Ödemedi', dueMinor: 5000 });
    expect(await failure(op(staff, as.staff, 'open_visit($1, $2)', [g.point, 'AUTO']))).toEqual({
      code: '22023',
      constraint: 'visits_staff_mode',
    });
    const opened = await op(staff, as.staff, 'open_visit($1, $2)', [g.point, 'STAFF']);
    expect(opened).toMatchObject({ mode: 'STAFF', openedBy: ids.staff, version: 1 });
    expect(await failure(op(staff, as.staff, 'open_visit($1, $2)', [g.point, 'STAFF']))).toEqual({
      code: '23505',
      constraint: 'visits_one_open',
    });
    const open = await op(staff, as.staff, 'open_visits($1)', [g.branch]);
    expect(open.visits.map((v: Json) => v.id)).toContain(opened.id);
  });

  it('count staff work as activity', async () => {
    const g = await freshGuest();
    const round = await place(runtime, g);
    await own(
      a.tenantId,
      "UPDATE visits SET opened_at = now() - interval '1 hour', last_activity_at = now() - interval '30 minutes' WHERE id = $1",
      [g.visit],
    );
    await op(staff, as.staff, 'accept_round($1, $2)', [round, 1]);
    const rows = await own(
      a.tenantId,
      "SELECT last_activity_at > now() - interval '1 minute' AS fresh FROM visits WHERE id = $1",
      [g.visit],
    );
    expect(rows).toEqual([{ fresh: true }]);
  });
});

describe('stock stops', () => {
  it('refuse lines and set menu components of the stopped product at that branch only', async () => {
    const g = await freshGuest();
    expect(
      await failure(
        op(staff, as.staff, "set_stock_out($1, 'ayran', now() - interval '1 minute')", [g.branch]),
      ),
    ).toEqual({ code: '22023', constraint: 'branch_stock_outs_until' });
    const stop = await op(staff, as.staff, "set_stock_out($1, 'ayran')", [g.branch]);
    expect(stop).toMatchObject({ productId: 'ayran', until: null, createdBy: ids.staff });
    const ayran = { product: 'ayran', station: 'BAR', unit: 4000 };
    const refusal = async (lines: (typeof TEA)[]) => {
      try {
        await place(runtime, g, { lines });
        return null;
      } catch (error) {
        const { code, constraint, detail } = error as Json;
        return { code, constraint, detail };
      }
    };
    expect(await refusal([TEA, ayran])).toEqual({
      code: '23514',
      constraint: 'lines_stocked_out',
      detail: '1',
    });
    expect(await refusal([COMBO])).toEqual({
      code: '23514',
      constraint: 'line_selections_stocked_out',
      detail: '0',
    });
    expect(await refusal([{ ...COMBO, drink: 'plain' }])).toBeNull();
    // Tenant B's branch sells it.
    expect(await place(runtime, await guestAt(owner, b, 1), { lines: [ayran] })).toEqual(
      expect.any(String),
    );
    const listed = await op(staff, as.staff, 'list_stations($1)', [g.branch]);
    expect(listed.stockOuts).toEqual([expect.objectContaining({ productId: 'ayran' })]);
    expect(await op(staff, as.staff, "clear_stock_out($1, 'ayran')", [g.branch])).toMatchObject({
      removed: true,
    });
    expect(await refusal([ayran])).toBeNull();
  });
});

describe('stations', () => {
  it('route keys per branch and area, keep the default route, and archive when unused', async () => {
    const branch = pointOf(a, 0).branchId;
    const area = pointOf(a, 0).areaId;
    const create = (who: Login, name: string) =>
      op(staff, who, 'create_station($1, $2)', [branch, name]);
    expect(await failure(create(as.staff, 'Tatlı'))).toEqual({ code: '42501' });
    const dessert = await create(as.manager, ' Tatlı ');
    expect(dessert).toMatchObject({ name: 'Tatlı', version: 1 });
    expect(await failure(create(as.manager, 'tatlı'))).toEqual({
      code: '23505',
      constraint: 'stations_name',
    });
    const route = await op(staff, as.manager, "set_station_route($1, $2, 'BAR', $3)", [
      branch,
      area,
      dessert.id,
    ]);
    expect(route).toMatchObject({ areaId: area, routingKey: 'BAR', stationId: dessert.id });
    // Tea in this area now goes to the dessert station.
    const g = await freshGuest();
    const { round } = await accepted(g, [TEA]);
    expect((await ticketsOf(round)).map((t) => t.station)).toEqual(['Tatlı']);
    expect(
      await failure(op(staff, as.manager, 'archive_station($1, $2)', [dessert.id, 1])),
    ).toEqual({ code: '23514', constraint: 'stations_routed' });
    await op(staff, as.manager, "delete_station_route($1, $2, 'BAR')", [branch, area]);
    expect(
      await failure(op(staff, as.manager, 'archive_station($1, $2)', [dessert.id, 1])),
    ).toEqual({ code: '23514', constraint: 'stations_busy' });
    await serveAll(round);
    const renamed = await op(staff, as.manager, 'update_station($1, $2, $3, $4)', [
      dessert.id,
      1,
      'Pasta',
      7,
    ]);
    expect(renamed).toMatchObject({ name: 'Pasta', position: 7, version: 2 });
    expect(await op(staff, as.manager, 'archive_station($1, $2)', [dessert.id, 2])).toMatchObject({
      archivedAt: expect.any(String),
    });
    const listed = await op(staff, as.staff, 'list_stations($1)', [branch]);
    const fallback = listed.routes.find((r: Json) => r.areaId === null && r.routingKey === null);
    expect(fallback).toBeDefined();
    expect(
      await failure(op(staff, as.manager, 'delete_station_route($1, NULL, NULL)', [branch])),
    ).toEqual({ code: '23514', constraint: 'station_routes_default' });
  });

  it('are at most 20 live per branch', async () => {
    const branch = pointOf(b, 0).branchId;
    const live = (
      await own(b.tenantId, 'SELECT count(*)::int AS n FROM stations WHERE archived_at IS NULL')
    )[0]!.n as number;
    for (let i = live; i < 20; i++)
      await op(staff, as.otherOwner, 'create_station($1, $2)', [branch, 'S' + i]);
    expect(
      await failure(op(staff, as.otherOwner, 'create_station($1, $2)', [branch, 'S21'])),
    ).toEqual({ code: '23514', constraint: 'stations_limit' });
  });
});

describe('the feed', () => {
  it('numbers every change of a branch, and a stale position is reset', async () => {
    const g = await freshGuest();
    // A position past the head is reset to it.
    const head = (await op(staff, as.staff, 'feed_read($1, 1000000000)', [g.branch])).seq as number;
    const from = await op(staff, as.staff, 'feed_read($1, $2)', [g.branch, head]);
    expect(from).toMatchObject({ reset: false, events: [], more: false });
    const round = await place(runtime, g);
    await op(staff, as.staff, 'accept_round($1, $2)', [round, 1]);
    const after = await op(staff, as.staff, 'feed_read($1, $2)', [g.branch, from.seq]);
    expect(after.reset).toBe(false);
    const seqs = after.events.map((e: Json) => e.seq);
    expect(seqs).toEqual(seqs.map((_: number, i: number) => from.seq + 1 + i));
    // The round written, its ticket, the round accepted; activity is not a visit change.
    expect(after.events.map((e: Json) => e.kind)).toEqual(['ROUND', 'TICKET', 'ROUND']);
    // Paged: the next read continues where a full page ended.
    const page = await op(staff, as.staff, 'feed_read($1, $2, 1)', [g.branch, from.seq]);
    expect(page).toMatchObject({ seq: from.seq + 1, more: true });
    expect(
      await op(staff, as.staff, 'feed_read($1, $2)', [g.branch, after.seq + 50]),
    ).toMatchObject({ reset: true, seq: after.seq });
    expect(await failure(op(staff, as.staff, 'feed_read($1, -1)', [g.branch]))).toEqual({
      code: '22023',
      constraint: 'feed_read_range',
    });
    // The position alone, without reading events: what a stream without a position starts at.
    expect(await op(staff, as.staff, 'feed_position($1)', [g.branch])).toEqual({ seq: after.seq });
  });
});

describe('audit', () => {
  /** Audit rows per entity id written by `run`. */
  async function auditedBy(ids: string[], run: () => Promise<unknown>) {
    const count = async () =>
      (
        await su.query<{ id: string; n: number }>(
          `SELECT entity_id AS id, count(*)::int AS n FROM identity.audit_log
           WHERE tenant_id = $1 AND entity_id = ANY ($2) GROUP BY 1`,
          [a.tenantId, ids],
        )
      ).rows;
    const before = new Map((await count()).map((r) => [r.id, r.n]));
    await run();
    return Object.fromEntries((await count()).map((r) => [r.id, r.n - (before.get(r.id) ?? 0)]));
  }

  it('records one change of a ticket and of its round when the last item is voided', async () => {
    const g = await freshGuest();
    const { round, tickets } = await accepted(g, [TEA]);
    const [bar] = tickets;
    const changes = await auditedBy([round, bar!.id], () =>
      op(staff, as.staff, 'void_ticket_item($1, 1, $2, $3)', [bar!.id, bar!.version, 'Yok']),
    );
    // The ticket is cancelled and the round ends in one update each, not a version bump first.
    expect(changes).toEqual({ [round]: 1, [bar!.id]: 1 });
    expect(await roundRow(round)).toMatchObject({ state: 'CANCELLED', version: 3 });
    // A line void that leaves the round running versions the round and the ticket once each.
    const g2 = await freshGuest();
    const two = await accepted(g2, [TEA, TEA]);
    const [bar2] = two.tickets;
    const v = await version(two.round);
    const partial = await auditedBy([two.round, bar2!.id], () =>
      op(staff, as.staff, 'void_ticket_item($1, 1, $2, $3)', [bar2!.id, bar2!.version, 'Yok']),
    );
    expect(partial).toEqual({ [two.round]: 1, [bar2!.id]: 1 });
    expect(await version(two.round)).toBe(v + 1);
    // A round cancel writes the round once, whether ticket_ended or cancel_round ends it.
    const g3 = await freshGuest();
    const three = await accepted(g3);
    const cancel = await auditedBy([three.round], () =>
      op(staff, as.manager, 'cancel_round($1, $2, $3)', [three.round, 2, 'Yanlış']),
    );
    expect(cancel).toEqual({ [three.round]: 1 });
  });

  it('records transitions with the staff member who made them', async () => {
    const g = await freshGuest();
    const round = await place(runtime, g);
    await op(staff, as.manager, 'accept_round($1, $2)', [round, 1]);
    const [ticket] = await ticketsOf(round);
    await advance(as.staff, ticket!);
    await op(staff, as.staff, "set_stock_out($1, 'burger')", [g.branch]);
    const { rows } = await su.query<{ entity: string; action: string; actor: string }>(
      `SELECT entity, action, actor_id AS actor FROM identity.audit_log
       WHERE tenant_id = $1 AND entity_id IN ($2, $3, $4)
         AND entity IN ('rounds', 'tickets', 'branch_stock_outs') ORDER BY id`,
      [a.tenantId, round, ticket!.id, `${a.tenantId}/${g.branch}/burger`],
    );
    expect(rows).toEqual(
      expect.arrayContaining([
        { entity: 'rounds', action: 'UPDATE', actor: ids.manager },
        { entity: 'tickets', action: 'UPDATE', actor: ids.staff },
      ]),
    );
    const stops = await su.query<{ actor: string }>(
      `SELECT actor_id AS actor FROM identity.audit_log
       WHERE tenant_id = $1 AND entity = 'branch_stock_outs' AND action = 'INSERT'`,
      [a.tenantId],
    );
    expect(stops.rows.map((r) => r.actor)).toContain(ids.staff);
    await op(staff, as.staff, "clear_stock_out($1, 'burger')", [g.branch]);
  });
});

describe('races between two connections', () => {
  /** Runs `first` in a staff transaction held open until `second` has had time to queue. */
  async function race<T>(
    first: { who: Login; call: string; params: unknown[] },
    second: () => Promise<T>,
  ) {
    const g1 = gate();
    let firstResult: Json | undefined;
    const held = inStaff(staff, first.who.token, async () => {
      firstResult = (await staff.query(`SELECT ${first.call} AS r`, first.params)).rows[0].r;
      await g1.opened;
    });
    // Let the first transaction take its locks before the second asks for them.
    await new Promise((resolve) => setTimeout(resolve, 50));
    const waiting = second();
    const blocked = await stillWaiting(waiting);
    g1.open();
    await held;
    return { firstResult, blocked, second: await failure(waiting), value: waiting };
  }
  const opOn = (client: pg.Client, who: Login, call: string, params: unknown[]) =>
    op(client, who, call, params);

  it('double accept: one wins, one ticket set, the other gets the version error', async () => {
    const g = await freshGuest();
    const round = await place(runtime, g, { lines: [TEA, BURGER] });
    const result = await race({ who: as.staff, call: 'accept_round($1, 1)', params: [round] }, () =>
      opOn(staff2, as.manager, 'accept_round($1, 1)', [round]),
    );
    expect(result.blocked).toBe(true);
    expect(result.second).toEqual({ code: '23514', constraint: 'rounds_version' });
    expect(await ticketsOf(round)).toHaveLength(2);
    expect((await eventsOf(round)).filter((e) => e.event_type === 'ROUND_ACCEPTED')).toHaveLength(
      1,
    );
  });

  it('two tablets advance one ticket: one moves it, the other gets the version error', async () => {
    const g = await freshGuest();
    const { tickets } = await accepted(g, [TEA]);
    const t = tickets[0]!;
    const result = await race(
      { who: as.staff, call: 'advance_ticket($1, $2)', params: [t.id, t.version] },
      () => opOn(staff2, as.manager, 'advance_ticket($1, $2)', [t.id, t.version]),
    );
    expect(result.blocked).toBe(true);
    expect(result.second).toEqual({ code: '23514', constraint: 'tickets_version' });
    const now = await own(a.tenantId, 'SELECT state, version FROM tickets WHERE id = $1', [t.id]);
    expect(now).toEqual([{ state: 'IN_PROGRESS', version: 2 }]);
  });

  it('two stations serve the last two tickets at once: the round completes', async () => {
    const g = await freshGuest();
    const { round, tickets } = await accepted(g);
    for (const ticket of tickets) {
      await advance(as.staff, ticket);
      await advance(as.staff, { id: ticket.id, version: ticket.version + 1 });
    }
    const [bar, kitchen] = await ticketsOf(round);
    const result = await race(
      { who: as.staff, call: 'advance_ticket($1, $2)', params: [bar!.id, bar!.version] },
      () => opOn(staff2, as.manager, 'advance_ticket($1, $2)', [kitchen!.id, kitchen!.version]),
    );
    expect(result.second).toBeNull();
    expect(await roundRow(round)).toMatchObject({ state: 'COMPLETED' });
    // Also with no head start: both at once.
    const g2 = await freshGuest();
    const second = await accepted(g2);
    for (const ticket of second.tickets) {
      await advance(as.staff, ticket);
      await advance(as.staff, { id: ticket.id, version: ticket.version + 1 });
    }
    const [x, y] = await ticketsOf(second.round);
    await Promise.all([
      opOn(staff, as.staff, 'advance_ticket($1, $2)', [x!.id, x!.version]),
      opOn(staff2, as.manager, 'advance_ticket($1, $2)', [y!.id, y!.version]),
    ]);
    expect(await roundRow(second.round)).toMatchObject({ state: 'COMPLETED' });
  });

  it('accept against a visit close: the close sees the new tickets and refuses', async () => {
    const g = await freshGuest();
    const round = await place(runtime, g, { lines: [TEA] });
    const v = (await own(a.tenantId, 'SELECT version FROM visits WHERE id = $1', [g.visit]))[0]!
      .version;
    const result = await race({ who: as.staff, call: 'accept_round($1, 1)', params: [round] }, () =>
      opOn(staff2, as.manager, 'close_visit($1, $2, $3)', [g.visit, v, 'Kapanış']),
    );
    expect(result.blocked).toBe(true);
    expect(result.second).toEqual({ code: '23514', constraint: 'visits_busy' });
    expect(await ticketsOf(round)).toHaveLength(1);
  });

  it('guest withdraw against staff accept: whoever is second is refused', async () => {
    const g = await freshGuest();
    const first = await place(runtime, g);
    const accepted1 = await race(
      { who: as.staff, call: 'accept_round($1, 1)', params: [first] },
      () => asGuest(runtime2, g, 'guest_withdraw_round($1, $2)', [g.hash, first]),
    );
    expect(accepted1.blocked).toBe(true);
    expect(accepted1.second).toEqual({ code: '23514', constraint: 'rounds_transition' });
    expect(await roundRow(first)).toMatchObject({ state: 'ACCEPTED' });

    const second = await place(runtime, g);
    const g1 = gate();
    const held = withTenant(runtime2, g.tenant, async () => {
      await runtime2.query('SELECT guest_withdraw_round($1, $2)', [g.hash, second]);
      await g1.opened;
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    const accepting = op(staff2, as.staff, 'accept_round($1, 1)', [second]);
    expect(await stillWaiting(accepting)).toBe(true);
    g1.open();
    await held;
    expect(await failure(accepting)).toEqual({ code: '23514', constraint: 'rounds_version' });
    expect(await roundRow(second)).toMatchObject({ state: 'WITHDRAWN' });
  });

  it('guest order against a stock stop: lines checked after the stop commits are refused', async () => {
    const g = await freshGuest();
    const ayran = { product: 'ayran', station: 'BAR', unit: 4000 };
    // The stop is not committed yet: the order in flight goes through.
    const g1 = gate();
    const stopping = inStaff(staff, as.staff.token, async () => {
      await staff.query("SELECT set_stock_out($1, 'ayran')", [g.branch]);
      await g1.opened;
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(await place(runtime, g, { lines: [ayran] })).toEqual(expect.any(String));
    g1.open();
    await stopping;
    // An order begun before the stop, whose lines come after it, is refused.
    await op(staff, as.staff, "clear_stock_out($1, 'ayran')", [g.branch]);
    const g2 = gate();
    const ordering = withTenant(runtime2, g.tenant, async () => {
      await g2.opened;
      return insertRound(runtime2, g, { lines: [ayran] });
    });
    await op(staff, as.staff, "set_stock_out($1, 'ayran')", [g.branch]);
    g2.open();
    expect(await failure(ordering)).toEqual({ code: '23514', constraint: 'lines_stocked_out' });
    await op(staff, as.staff, "clear_stock_out($1, 'ayran')", [g.branch]);
  });
});

describe('every operations function refuses other tenants, other roles and other database roles', () => {
  /** Public functions of earlier stages the roles may call; everything else is listed below. */
  const EARLIER = {
    qr_staff: [
      // Granted in 0012_payments_api.sql: the branch answers' currentBusinessDay (G3).
      'business_day(timestamp with time zone,text)',
      'current_tenant()',
      'is_locale(text)',
      'is_locale_list(text[])',
      'is_localized_text(jsonb)',
      'is_localized_text_within(jsonb,integer)',
    ],
    qr_runtime: [
      'current_tenant()',
      'idle_deadline(timestamp with time zone,integer)',
      'resolve_qr_link(bytea)',
    ],
  };
  interface Ctx {
    branch: string;
    waiting: string;
    accepted: string;
    acceptedVersion: number;
    online: string;
    room: string;
    newTicket: { id: string; version: number };
    startedTicket: { id: string; version: number };
    call: string;
    emptyVisit: string;
    emptyVisitVersion: number;
    freePoint: string;
    spare: string;
    guest: Guest;
  }
  type Call = (c: Ctx) => [string, unknown[]];
  const STAFF_FUNCTIONS: Record<string, { action: StaffAction; call: Call }> = {
    'accept_round(uuid,integer)': {
      action: 'orders.manage',
      call: (c) => ['accept_round($1, 1)', [c.waiting]],
    },
    'reject_round(uuid,integer,text)': {
      action: 'orders.manage',
      call: (c) => ["reject_round($1, 1, 'x')", [c.waiting]],
    },
    'cancel_round(uuid,integer,text)': {
      action: 'orders.void',
      call: (c) => ["cancel_round($1, $2, 'x')", [c.accepted, c.acceptedVersion]],
    },
    'record_manual_settlement(uuid,integer,text,bigint,text,boolean)': {
      action: 'orders.settle',
      call: (c) => ["record_manual_settlement($1, 1, 'CASH', 5000)", [c.online]],
    },
    'approve_room_round(uuid,integer,text)': {
      action: 'orders.settle',
      call: (c) => ['approve_room_round($1, 1)', [c.room]],
    },
    'advance_ticket(uuid,integer)': {
      action: 'orders.manage',
      call: (c) => ['advance_ticket($1, $2)', [c.newTicket.id, c.newTicket.version]],
    },
    // IN_PROGRESS → NEW needs orders.void; READY → IN_PROGRESS orders.manage.
    'revert_ticket(uuid,integer)': {
      action: 'orders.void',
      call: (c) => ['revert_ticket($1, $2)', [c.startedTicket.id, c.startedTicket.version]],
    },
    'cancel_ticket(uuid,integer,text)': {
      action: 'orders.manage',
      call: (c) => ["cancel_ticket($1, $2, 'x')", [c.newTicket.id, c.newTicket.version]],
    },
    'void_ticket_item(uuid,integer,integer,text)': {
      action: 'orders.manage',
      call: (c) => ["void_ticket_item($1, 1, $2, 'x')", [c.newTicket.id, c.newTicket.version]],
    },
    'acknowledge_call(uuid,integer)': {
      action: 'orders.manage',
      call: (c) => ['acknowledge_call($1, 1)', [c.call]],
    },
    'finish_call(uuid,integer)': {
      action: 'orders.manage',
      call: (c) => ['finish_call($1, 1)', [c.call]],
    },
    'open_visit(uuid,text)': {
      action: 'orders.manage',
      call: (c) => ["open_visit($1, 'STAFF')", [c.freePoint]],
    },
    'close_visit(uuid,integer,text,boolean)': {
      action: 'orders.manage',
      call: (c) => ['close_visit($1, $2)', [c.emptyVisit, c.emptyVisitVersion]],
    },
    'set_stock_out(uuid,text,timestamp with time zone)': {
      action: 'orders.manage',
      call: (c) => ["set_stock_out($1, 'tea')", [c.branch]],
    },
    'clear_stock_out(uuid,text)': {
      action: 'orders.manage',
      call: (c) => ["clear_stock_out($1, 'tea')", [c.branch]],
    },
    'create_station(uuid,text,integer)': {
      action: 'stations.write',
      call: (c) => ["create_station($1, 'Matris')", [c.branch]],
    },
    'update_station(uuid,integer,text,integer)': {
      action: 'stations.write',
      call: (c) => ["update_station($1, 1, 'Yeni', 3)", [c.spare]],
    },
    'archive_station(uuid,integer)': {
      action: 'stations.write',
      call: (c) => ['archive_station($1, 1)', [c.spare]],
    },
    'set_station_route(uuid,uuid,text,uuid)': {
      action: 'stations.write',
      call: (c) => ["set_station_route($1, NULL, 'MATRIS', $2)", [c.branch, c.spare]],
    },
    'delete_station_route(uuid,uuid,text)': {
      action: 'stations.write',
      call: (c) => ["delete_station_route($1, NULL, 'YOK')", [c.branch]],
    },
    'list_stations(uuid)': {
      action: 'orders.read',
      call: (c) => ['list_stations($1)', [c.branch]],
    },
    'station_board(uuid,uuid)': {
      action: 'orders.read',
      call: (c) => ['station_board($1)', [c.branch]],
    },
    'pass_board(uuid)': { action: 'orders.read', call: (c) => ['pass_board($1)', [c.branch]] },
    'inbox(uuid)': { action: 'orders.read', call: (c) => ['inbox($1)', [c.branch]] },
    'open_visits(uuid)': { action: 'orders.read', call: (c) => ['open_visits($1)', [c.branch]] },
    'visit_detail(uuid)': {
      action: 'orders.read',
      call: (c) => ['visit_detail($1)', [c.emptyVisit]],
    },
    'feed_read(uuid,bigint,integer)': {
      action: 'orders.read',
      call: (c) => ['feed_read($1, 0, 10)', [c.branch]],
    },
    'feed_position(uuid)': {
      action: 'orders.read',
      call: (c) => ['feed_position($1)', [c.branch]],
    },
  };
  const GUEST_FUNCTIONS: Record<string, Call> = {
    'guest_rounds_token(text)': (c) => ['guest_rounds_token($1)', [c.guest.hash]],
    'guest_rounds(text)': (c) => ['guest_rounds($1)', [c.guest.hash]],
    'guest_withdraw_round(text,uuid)': (c) => [
      'guest_withdraw_round($1, $2)',
      [c.guest.hash, c.waiting],
    ],
    'guest_create_call(text,text)': (c) => ["guest_create_call($1, 'BILL')", [c.guest.hash]],
    'guest_withdraw_call(text,uuid)': (c) => [
      'guest_withdraw_call($1, $2)',
      [c.guest.hash, c.call],
    ],
    // The order path's spend limit check (an invoker function: row-level security decides).
    'visit_spend(uuid)': (c) => ['visit_spend($1)', [c.guest.visit]],
  };

  const ctx = {} as Ctx;
  beforeAll(async () => {
    const g = await freshGuest();
    ctx.guest = g;
    ctx.branch = g.branch;
    ctx.waiting = await place(runtime, g);
    ctx.online = await place(runtime, g, { method: 'ONLINE', lines: [TEA] });
    ctx.room = await place(runtime, g, { method: 'ROOM_CHARGE' });
    const { round, tickets } = await accepted(g);
    ctx.accepted = round;
    const [bar, kitchen] = tickets;
    const started = await advance(as.owner, kitchen!);
    ctx.acceptedVersion = await version(round);
    ctx.newTicket = { id: bar!.id, version: bar!.version };
    ctx.startedTicket = { id: kitchen!.id, version: started.version };
    ctx.call = (await asGuest(runtime, g, "guest_create_call($1, 'WAITER')", [g.hash])).id;
    const empty = await freshGuest();
    ctx.emptyVisit = empty.visit;
    ctx.emptyVisitVersion = (
      await own(a.tenantId, 'SELECT version FROM visits WHERE id = $1', [empty.visit])
    )[0]!.version;
    const free = await freshGuest();
    await own(
      a.tenantId,
      'UPDATE visits SET closed_at = greatest(now(), last_activity_at) WHERE id = $1',
      [free.visit],
    );
    ctx.freePoint = free.point;
    ctx.spare = (await op(staff, as.owner, "create_station($1, 'Yedek')", [g.branch])).id;
  });

  /** One call in a transaction that is always rolled back; `who` null: no staff context. */
  async function attempt(who: Login | null, [call, params]: [string, unknown[]]) {
    await staff.query('BEGIN');
    try {
      if (who) await staff.query('SELECT * FROM identity.enter_staff($1, NULL)', [who.token]);
      const { rows } = await staff.query(`SELECT ${call} AS r`, params);
      return { value: rows[0].r as unknown };
    } catch (error) {
      const { code, constraint } = error as Json;
      return { error: { code, ...(constraint ? { constraint } : {}) } };
    } finally {
      await staff.query('ROLLBACK');
    }
  }
  const ROLLBACK = new Error('rollback');
  async function asGuestRolledBack(tenant: string, [call, params]: [string, unknown[]]) {
    let value: unknown;
    try {
      await withTenant(runtime, tenant, async () => {
        value = (await runtime.query(`SELECT ${call} AS r`, params)).rows[0].r;
        throw ROLLBACK;
      });
    } catch (error) {
      if (error !== ROLLBACK) {
        const { code, constraint } = error as Json;
        return { error: { code, ...(constraint ? { constraint } : {}) } };
      }
    }
    return { value };
  }
  const executable = async (role: string) =>
    (
      await su.query<{ fn: string }>(
        `SELECT p.oid::regprocedure::text AS fn FROM pg_proc p
         JOIN pg_namespace n ON n.oid = p.pronamespace
         WHERE n.nspname = 'public' AND has_function_privilege($1, p.oid, 'EXECUTE') ORDER BY 1`,
        [role],
      )
    ).rows.map((r) => r.fn);

  it('lists every function the staff and guest roles may call (a new one needs an entry)', async () => {
    expect((await executable('qr_staff')).sort()).toEqual(
      [...EARLIER.qr_staff, ...Object.keys(STAFF_FUNCTIONS)].sort(),
    );
    expect((await executable('qr_runtime')).sort()).toEqual(
      [...EARLIER.qr_runtime, ...Object.keys(GUEST_FUNCTIONS)].sort(),
    );
    const worker = await executable('qr_worker');
    for (const fn of [...Object.keys(STAFF_FUNCTIONS), ...Object.keys(GUEST_FUNCTIONS)])
      expect({ fn, worker: worker.includes(fn) }).toEqual({ fn, worker: false });
    const runtimeFns = await executable('qr_runtime');
    for (const fn of Object.keys(STAFF_FUNCTIONS))
      expect({ fn, runtime: runtimeFns.includes(fn) }).toEqual({ fn, runtime: false });
  });

  it('staff functions: work for a permitted role, refuse the rest, find nothing of another tenant', async () => {
    const outcomes: Record<string, unknown> = {};
    for (const [fn, { action, call }] of Object.entries(STAFF_FUNCTIONS)) {
      const args = call(ctx);
      const ok = await attempt(as.owner, args);
      outcomes[fn + ' owner'] = ok.error ?? (ok.value === null ? 'null' : 'ok');
      outcomes[fn + ' no session'] = (await attempt(null, args)).error;
      const lacking = (['STAFF', 'MANAGER'] as const).filter((role) => !can(role, action));
      for (const role of lacking)
        outcomes[`${fn} ${role}`] = (
          await attempt(role === 'STAFF' ? as.staff : as.manager, args)
        ).error;
      const other = await attempt(as.otherOwner, args);
      outcomes[fn + ' other tenant'] = other.error ?? other.value;
    }
    const expected: Record<string, unknown> = {};
    for (const [fn, { action }] of Object.entries(STAFF_FUNCTIONS)) {
      expected[fn + ' owner'] = 'ok';
      expected[fn + ' no session'] = { code: '42501' };
      for (const role of (['STAFF', 'MANAGER'] as const).filter((r) => !can(r, action)))
        expected[`${fn} ${role}`] = { code: '42501' };
      expected[fn + ' other tenant'] = null;
    }
    expect(outcomes).toEqual(expected);
  });

  it('guest functions: work for the session, find nothing from another tenant, closed to staff', async () => {
    const outcomes: Record<string, unknown> = {};
    const staffFns = await executable('qr_staff');
    for (const [fn, call] of Object.entries(GUEST_FUNCTIONS)) {
      const args = call(ctx);
      const ok = await asGuestRolledBack(a.tenantId, args);
      outcomes[fn + ' own'] = ok.error ?? (ok.value === null ? 'null' : 'ok');
      const other = await asGuestRolledBack(b.tenantId, args);
      outcomes[fn + ' other tenant'] = other.error ?? other.value;
      outcomes[fn + ' staff'] = staffFns.includes(fn);
    }
    const expected: Record<string, unknown> = {};
    for (const fn of Object.keys(GUEST_FUNCTIONS)) {
      expected[fn + ' own'] = 'ok';
      expected[fn + ' other tenant'] = null;
      expected[fn + ' staff'] = false;
    }
    expect(outcomes).toEqual(expected);
  });
});
