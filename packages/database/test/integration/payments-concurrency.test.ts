import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withTenant } from '../../src/index.js';
import { place, type Guest, type Json } from './operations-support.js';
import {
  BURGER,
  TEA,
  acceptedRound,
  capture,
  close,
  freshGuest,
  money,
  more,
  open,
  paymentRow,
  prepaidRound,
  sql,
  start,
  violations,
  world,
  type World,
} from './payments-support.js';
import { inStaff, type Login } from './staff-support.js';

/**
 * Payments under real concurrency (docs/tahsilat.md "Kilit sırası", "Değişmezler"): many
 * connections at once never hold more of a round than it may be paid, record an outcome or a
 * refund twice, or deadlock; and a long randomized run of every operation, interleaved over
 * several connections, leaves the books balanced. Both are reproducible from their seed:
 * QR_PAYMENTS_SEEDS (a comma list) or QR_PAYMENTS_SEED overrides the fixed one, every seed is part
 * of a test's name, and a failure reports the seed and the interleaving that was realised.
 */

const SEEDS = (process.env.QR_PAYMENTS_SEEDS ?? process.env.QR_PAYMENTS_SEED ?? '20261214')
  .split(',')
  .map((x) => Number(x.trim()))
  .filter((x) => Number.isInteger(x));
const ACTORS = 6;
const STEPS = 45;

let w: World;
let runtimes: pg.Client[], staffs: pg.Client[], services: pg.Client[], sus: pg.Client[];
beforeAll(async () => {
  w = await world();
  runtimes = await more(w, w.db.runtime, ACTORS * 2);
  staffs = await more(w, w.db.staff, ACTORS);
  services = await more(w, w.db.payments, ACTORS);
  sus = await more(w, w.db.superuser, ACTORS);
}, 60_000);
afterAll(async () => {
  await close(w);
});

/** Codes a step may legitimately meet when its target changed meanwhile. */
const EXPECTED = new Set([
  'payments_amount_range',
  'payments_nothing_due',
  'payments_limit',
  'payments_transition',
  'payments_version',
  'payments_request_key_reused',
  'refunds_amount',
  'refunds_one_open',
  'refunds_not_captured',
  'refunds_nothing_owed',
  'refunds_transition',
  'round_settlements_amount',
  'round_settlements_nothing_due',
  'round_settlements_payment_in_progress',
  'rounds_payment_in_progress',
  'rounds_transition',
  'rounds_version',
  'rounds_open_visit',
  'tickets_transition',
  'tickets_version',
  'ticket_items_voided',
  'visits_closed',
  'visits_busy',
  'visits_version',
]);

/** Settles a list of attempts, returning [successes, unexpected errors]. */
async function settle<T>(attempts: Promise<T>[]) {
  const results = await Promise.allSettled(attempts);
  const ok = results.filter((r) => r.status === 'fulfilled').map((r) => r.value);
  const errors = results
    .filter((r): r is PromiseRejectedResult => r.status === 'rejected')
    .map((r) => r.reason as { code?: string; constraint?: string; message?: string });
  return { ok, errors };
}
const unexpected = (errors: { code?: string; constraint?: string; message?: string }[]) =>
  errors.filter((e) => !e.constraint || !EXPECTED.has(e.constraint));

const staffOp = (client: pg.Client, who: Login, call: string, params: unknown[]) =>
  inStaff(client, who.token, () => client.query(`SELECT ${call} AS r`, params)).then(
    (r) => r.rows[0].r as Json,
  );
const guestOp = (client: pg.Client, g: Guest, call: string, params: unknown[]) =>
  withTenant(client, g.tenant, () => client.query(`SELECT ${call} AS r`, params)).then(
    (r) => r.rows[0].r as Json,
  );

describe('concurrent writers', () => {
  it('never hold more of a round than it may be paid', async () => {
    const g = await freshGuest(w);
    const round = await acceptedRound(w, g, [TEA, BURGER]);
    const tries = runtimes
      .slice(0, 10)
      .map((runtime) => start(w, g, 'TABLE', { amount: 6000, runtime }));
    const { ok, errors } = await settle(tries);
    expect(unexpected(errors)).toEqual([]);
    expect(ok).toHaveLength(4);
    expect(errors.map((e) => e.constraint)).toEqual(Array(6).fill('payments_amount_range'));
    expect(await money(w, round)).toMatchObject({ payable: 25000, held: 24000 });
    // The same request key from ten connections: one payment.
    const g2 = await freshGuest(w);
    await acceptedRound(w, g2, [TEA]);
    const key = randomUUID();
    const same = await settle(
      runtimes.slice(0, 10).map((runtime) => start(w, g2, 'TABLE', { key, runtime })),
    );
    expect(unexpected(same.errors)).toEqual([]);
    expect(new Set(same.ok.map((p) => p.id)).size).toBe(1);
    expect(same.ok).toHaveLength(10);
  }, 30_000);

  it('record an outcome once, however many service connections report it', async () => {
    const g = await freshGuest(w);
    await acceptedRound(w, g, [TEA, BURGER]);
    const p = await start(w, g, 'TABLE');
    await open(w, p.id);
    const reports = services.map((client, i) =>
      i % 2
        ? capture(w, p.id, 25000, { client })
        : client
            .query("SELECT ledger.record_outcome($1, 'EXPIRED') AS r", [p.id])
            .then((r) => r.rows[0].r as Json),
    );
    const { ok, errors } = await settle(reports);
    expect(errors).toEqual([]);
    const results = ok.map((r) => r.result).sort();
    // Either the capture came first (then the rest are UNCHANGED), or EXPIRED did and the capture
    // turned it late; never two captures, never a capture lost.
    expect(results.filter((r) => r === 'CAPTURED')).toHaveLength(1);
    expect(
      await sql(w, 'SELECT count(*)::int AS n FROM round_settlements WHERE payment_id = $1', [
        p.id,
      ]),
    ).toEqual([{ n: 1 }]);
    expect((await paymentRow(w, p.id)).state).toBe('CAPTURED');
  }, 30_000);

  it('open one refund under way per payment', async () => {
    const g = await freshGuest(w);
    const round = await acceptedRound(w, g, [TEA, BURGER]);
    const p = await start(w, g, 'TABLE');
    await capture(w, p.id, 25000);
    const ticket = (
      await sql(
        w,
        "SELECT t.id, t.version FROM tickets t JOIN stations s ON s.id = t.station_id WHERE t.round_id = $1 AND s.name <> 'Bar'",
        [round],
      )
    )[0]!;
    await staffOp(staffs[0]!, w.as.owner, "void_ticket_item($1, 1, $2, 'x')", [
      ticket.id,
      ticket.version,
    ]);
    const version = (await paymentRow(w, p.id)).version as number;
    const { ok, errors } = await settle(
      staffs.map((client) =>
        staffOp(client, w.as.manager, "ledger.request_refund($1, $2, 3000, 'x')", [p.id, version]),
      ),
    );
    expect(unexpected(errors)).toEqual([]);
    expect(ok).toHaveLength(1);
    expect(await money(w, round)).toMatchObject({ due: -17000, refunded: 3000 });
  }, 30_000);

  it.each(SEEDS)(
    'on one visit, in eight different orders, never deadlock: capture, cancel, settle, void, refund, close (seed %i)',
    async (seed) => {
      const random = generator(seed);
      const seen = new Set<string>();
      for (let n = 0; n < 8; n++) {
        const g = await freshGuest(w);
        const round = await acceptedRound(w, g, [TEA, BURGER]);
        const prepaid = await prepaidRound(w, g, [TEA]);
        const a = await start(w, g, 'OWN', { amount: 10000 });
        const b = await start(w, g, 'ROUND', { round: prepaid });
        await open(w, a.id);
        const ticket = (
          await sql(w, 'SELECT id, version FROM tickets WHERE round_id = $1 ORDER BY id LIMIT 1', [
            round,
          ])
        )[0]!;
        const rv = (await sql(w, 'SELECT version FROM rounds WHERE id = $1', [round]))[0]!.version;
        const vv = (await sql(w, 'SELECT version FROM visits WHERE id = $1', [g.visit]))[0]!
          .version;
        const steps: [string, () => Promise<unknown>][] = [
          ['capture a', () => capture(w, a.id, 10000, { client: services[0]! })],
          ['capture b', () => capture(w, b.id, 5000, { client: services[1]! })],
          [
            'cancel b',
            () => guestOp(runtimes[0]!, g, 'ledger.guest_cancel_payment($1, $2)', [g.hash, b.id]),
          ],
          [
            'settle',
            () =>
              staffOp(
                staffs[0]!,
                w.as.owner,
                "record_manual_settlement($1, $2, 'CASH', 5000, NULL, true)",
                [round, rv],
              ),
          ],
          [
            'void',
            () =>
              staffOp(staffs[1]!, w.as.owner, "void_ticket_item($1, 1, $2, 'x')", [
                ticket.id,
                ticket.version,
              ]),
          ],
          [
            'close',
            () => staffOp(staffs[2]!, w.as.owner, "close_visit($1, $2, 'x', true)", [g.visit, vv]),
          ],
          [
            'start',
            () =>
              guestOp(runtimes[1]!, g, "ledger.guest_start_payment($1, $2, 'TABLE')", [
                g.hash,
                randomUUID(),
              ]),
          ],
          [
            'fail a',
            () => services[2]!.query("SELECT ledger.record_outcome($1, 'FAILED')", [a.id]),
          ],
        ];
        // A seeded permutation, different from the ones before: every step runs, in that order
        // of issue, each a turn of the event loop after the previous one.
        let order: number[];
        do {
          order = steps.map((_, i) => i);
          for (let i = order.length - 1; i > 0; i--) {
            const k = Math.floor(random() * (i + 1));
            [order[i], order[k]] = [order[k]!, order[i]!];
          }
        } while (seen.has(order.join()));
        seen.add(order.join());
        const done: string[] = [];
        const issued = order.map(async (i, position) => {
          await new Promise((resolve) => setTimeout(resolve, position));
          const [name, run] = steps[i]!;
          try {
            return await run();
          } finally {
            done.push(name);
          }
        });
        const { errors } = await settle(issued);
        const realised = `seed ${seed}, run ${n}: issued ${order
          .map((i) => steps[i]![0])
          .join(' > ')}; finished ${done.join(' > ')}`;
        expect(new Set(done).size, realised).toBe(steps.length);
        expect(
          errors.filter((e) => e.code === '40P01'),
          realised,
        ).toEqual([]);
        expect(unexpected(errors), realised).toEqual([]);
      }
      expect(seen.size).toBe(8);
      expect(await violations(w), `seed ${seed}`).toEqual([]);
    },
    120_000,
  );
});

/** mulberry32: a small seeded generator, enough to replay a run. */
function generator(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe.each(SEEDS)('a randomized run of every operation (seed %i)', (SEED) => {
  it('keeps the invariants: shares plus unallocated make a capture, nothing over-held or over-refunded', async () => {
    // Three visits; the first has two guests (OWN differs from TABLE there).
    const guests: Guest[] = [];
    for (let i = 0; i < 3; i++) guests.push(await freshGuest(w));
    const friend = await freshGuest(w);
    await w.su.query('UPDATE guests SET visit_id = $1 WHERE id = $2', [
      guests[0]!.visit,
      friend.id,
    ]);
    guests.push({ ...friend, visit: guests[0]!.visit, point: guests[0]!.point });
    for (const g of guests) await acceptedRound(w, g, [TEA, BURGER]);
    // And a prepayment under way per guest (half of them opened at the provider): the run then
    // always has prepaid rounds to capture short, over or in another currency, cancel or let
    // pass their bound.
    for (const [i, g] of guests.entries()) {
      const round = await prepaidRound(w, g, [TEA]);
      const p = await start(w, g, 'ROUND', { round });
      if (i % 2) await open(w, p.id);
    }
    const byId = new Map(guests.map((g) => [g.id, g]));
    const visits = [...new Set(guests.map((g) => g.visit))];
    const counts: Record<string, number> = {};
    const refused: Record<string, number> = {};
    const problems: string[] = [];
    // The realised interleaving: every step in the order it finished, with what it did.
    const trace: string[] = [];
    const count = (name: string) => (counts[name] = (counts[name] ?? 0) + 1);
    const captures: number[] = [];

    const pick = <T>(random: () => number, list: readonly T[]): T | undefined =>
      list.length ? list[Math.floor(random() * list.length)] : undefined;

    async function step(actor: number, random: () => number): Promise<string> {
      const runtime = runtimes[actor]!;
      const staff = staffs[actor]!;
      const svc = services[actor]!;
      const su = sus[actor]!;
      const rows = async (text: string, params: unknown[] = []) =>
        (await su.query(text, params)).rows as Json[];
      const inA = async (text: string, params: unknown[] = []) =>
        (await withTenant(su, w.a.tenantId, () => su.query(text, params))).rows as Json[];
      const g = pick(random, guests)!;
      const r = random();
      const visitPayments = (states: string[]) =>
        rows('SELECT * FROM ledger.payments WHERE visit_id = ANY ($1) AND state = ANY ($2)', [
          visits,
          states,
        ]);
      if (r < 0.08) {
        count('place');
        if (random() < 0.5) await place(runtime, g, { method: 'ONLINE', lines: [TEA] });
        else {
          const round = await place(runtime, g, { lines: [pick(random, [TEA, BURGER])!] });
          if (!round) return 'place (visit closed)';
          const v = (await rows('SELECT version FROM rounds WHERE id = $1', [round]))[0]!.version;
          await staffOp(staff, w.as.owner, 'accept_round($1, $2)', [round, v]);
        }
        return 'place';
      } else if (r < 0.24) {
        count('start');
        const scope = pick(random, ['OWN', 'TABLE', 'ROUND'] as const)!;
        let round: string | null = null;
        if (scope === 'ROUND') {
          const mine = await rows(
            "SELECT id FROM rounds WHERE guest_id = $1 AND state IN ('AWAITING_PAYMENT', 'ACCEPTED', 'COMPLETED')",
            [g.id],
          );
          round = pick(random, mine)?.id ?? null;
          if (!round) return 'start (no round)';
        }
        const amount = random() < 0.5 ? null : 100 + Math.floor(random() * 15000);
        const p = await guestOp(runtime, g, 'ledger.guest_start_payment($1, $2, $3, $4, $5)', [
          g.hash,
          randomUUID(),
          scope,
          round,
          amount,
        ]);
        return `start ${scope} ${p?.id ?? 'null'}`;
      } else if (r < 0.31) {
        count('open');
        const p = pick(random, await visitPayments(['CREATED']));
        if (p) await open(w, p.id);
        return `open ${p?.id}`;
      } else if (r < 0.46) {
        // Captures of every kind: the amount asked, a cent short, more, another currency; late
        // ones (after FAILED, EXPIRED, CANCELLED) and after the visit closed included.
        count('capture');
        const candidates = await visitPayments([
          'CREATED',
          'PENDING',
          'FAILED',
          'EXPIRED',
          'CANCELLED',
        ]);
        // Half the time a prepayment, when there is one: mismatches matter most there.
        const prepaid = candidates.filter((x) => x.prepaid);
        const p = pick(random, prepaid.length && random() < 0.5 ? prepaid : candidates);
        if (!p) return 'capture (none)';
        // Each actor cycles through the kinds, so every run has all of them.
        const label = (['exact', 'short', 'exact', 'over', 'currency'] as const)[
          (captures[actor] = (captures[actor] ?? actor) + 1) % 5
        ]!;
        const asked = Number(p.amount_minor);
        const amount =
          label === 'short'
            ? Math.max(1, asked - 1 - Math.floor(random() * asked * 0.5))
            : label === 'over'
              ? asked + 1 + Math.floor(random() * 2000)
              : asked;
        const currency = label === 'currency' ? 'EUR' : 'TRY';
        if (label !== 'exact') count('capture ' + label);
        if (label !== 'exact' && p.prepaid) count('prepaid mismatch');
        const result = await capture(w, p.id, amount, { client: svc, currency });
        return `capture ${label} ${p.id} ${p.prepaid ? 'prepaid ' : ''}${result?.result}`;
      } else if (r < 0.52) {
        count('end');
        const p = pick(random, await visitPayments(['CREATED', 'PENDING']));
        if (p)
          await svc.query('SELECT ledger.record_outcome($1, $2)', [
            p.id,
            pick(random, ['FAILED', 'EXPIRED']),
          ]);
        return `end ${p?.id}`;
      } else if (r < 0.58) {
        // The guest gives up: CREATED ends at once, PENDING only asks.
        count('cancel');
        const p = pick(random, await visitPayments(['CREATED', 'PENDING']));
        const owner = p && byId.get(p.guest_id);
        if (p && owner)
          await guestOp(runtime, owner, 'ledger.guest_cancel_payment($1, $2)', [owner.hash, p.id]);
        return `cancel ${p?.state} ${p?.id}`;
      } else if (r < 0.61) {
        // The service answers cancel requests: the provider says unpaid, or that it was paid.
        count('answer cancel');
        const claimed = (await svc.query('SELECT * FROM ledger.claim_payments(5, 5)')).rows;
        const done: string[] = [];
        for (const c of claimed.filter((x) => x.action === 'CANCEL')) {
          if (random() < 0.7)
            await svc.query("SELECT ledger.record_outcome($1, 'CANCELLED')", [c.payment_id]);
          else await capture(w, c.payment_id, Number(c.amount_minor), { client: svc });
          done.push(c.payment_id);
        }
        return `answer cancel ${done.join(',')}`;
      } else if (r < 0.64) {
        // The bound passes for a payment the provider never answers; the service sweeps.
        count('bound');
        const p = pick(random, await visitPayments(['CREATED', 'PENDING']));
        if (p) {
          await su.query('BEGIN');
          try {
            await su.query("SET LOCAL session_replication_role = 'replica'");
            await su.query(
              `UPDATE ledger.payments SET created_at = now() - interval '40 minutes',
                 expires_at = now() - interval '20 minutes' WHERE id = $1`,
              [p.id],
            );
            if (p.scope_round_id)
              await su.query(
                "UPDATE rounds SET created_at = now() - interval '40 minutes' WHERE id = $1",
                [p.scope_round_id],
              );
            await su.query('COMMIT');
          } catch (error) {
            await su.query('ROLLBACK');
            throw error;
          }
        }
        const swept = (await svc.query('SELECT * FROM ledger.expire_prepaid_rounds(20)')).rows;
        return `bound ${p?.id} swept ${swept.map((x) => x.result).join(',')}`;
      } else if (r < 0.7) {
        count('settle');
        const round = pick(
          random,
          await rows(
            "SELECT id, version, state FROM rounds WHERE visit_id = ANY ($1) AND state IN ('AWAITING_PAYMENT', 'ACCEPTED', 'COMPLETED')",
            [visits],
          ),
        );
        if (!round) return 'settle (none)';
        const due = Number((await inA('SELECT round_payable($1) AS p', [round.id]))[0]!.p);
        const amount =
          round.state === 'AWAITING_PAYMENT' || random() < 0.5
            ? due
            : 1 + Math.floor(random() * Math.max(due, 1));
        await staffOp(
          staff,
          w.as.manager,
          "record_manual_settlement($1, $2, 'CASH', $3, NULL, $4)",
          [round.id, round.version, amount, random() < 0.5],
        );
        return `settle ${round.id} ${amount}`;
      } else if (r < 0.75) {
        count('void');
        const item = pick(
          random,
          await rows(
            `SELECT t.id, t.version, i.item_no FROM ticket_items i JOIN tickets t ON t.id = i.ticket_id
             WHERE t.visit_id = ANY ($1) AND i.status = 'ACTIVE' AND t.state IN ('NEW', 'IN_PROGRESS')`,
            [visits],
          ),
        );
        if (item)
          await staffOp(staff, w.as.owner, "void_ticket_item($1, $2, $3, 'x')", [
            item.id,
            item.item_no,
            item.version,
          ]);
        return `void ${item?.id}`;
      } else if (r < 0.77) {
        count('cancelRound');
        const round = pick(
          random,
          await rows(
            "SELECT id, version FROM rounds WHERE visit_id = ANY ($1) AND state = 'ACCEPTED'",
            [visits],
          ),
        );
        if (round)
          await staffOp(staff, w.as.owner, "cancel_round($1, $2, 'x')", [round.id, round.version]);
        return `cancelRound ${round?.id}`;
      } else if (r < 0.8) {
        // The guest withdraws a round still waiting (refused while a payment holds it).
        count('withdraw');
        const round = pick(
          random,
          await rows("SELECT id FROM rounds WHERE guest_id = $1 AND state LIKE 'AWAITING%'", [
            g.id,
          ]),
        );
        if (round) await guestOp(runtime, g, 'guest_withdraw_round($1, $2)', [g.hash, round.id]);
        return `withdraw ${round?.id}`;
      } else if (r < 0.815) {
        // Staff close a visit, now and then by force (which first ends its work).
        count('close');
        const v = pick(random, visits)!;
        const force = random() < 0.4;
        const version = (await rows('SELECT version FROM visits WHERE id = $1', [v]))[0]!.version;
        await staffOp(staff, w.as.owner, "close_visit($1, $2, 'x', $3)", [v, version, force]);
        return `close ${force ? 'force ' : ''}${v}`;
      } else if (r < 0.885) {
        count('refund');
        const p = pick(random, await visitPayments(['CAPTURED']));
        if (p)
          await staffOp(staff, w.as.manager, "ledger.request_refund($1, $2, $3, 'x')", [
            p.id,
            p.version,
            1 + Math.floor(random() * 8000),
          ]);
        return `refund ${p?.id}`;
      } else if (r < 0.96) {
        count('complete');
        const claimed = (await svc.query('SELECT * FROM ledger.claim_refunds(3, 5)')).rows;
        for (const c of claimed.filter((x) => x.action !== 'BLOCKED'))
          await svc.query('SELECT ledger.complete_refund($1, $2)', [
            c.refund_id,
            pick(random, ['SUCCEEDED', 'FAILED', 'UNKNOWN', 'NOT_FOUND']),
          ]);
        return `complete ${claimed.length}`;
      } else {
        count('manualRefund');
        const owed = await inA(
          'SELECT id, version, -round_due(id) AS owed FROM rounds WHERE visit_id = ANY ($1) AND round_due(id) < 0',
          [visits],
        );
        const round = pick(random, owed);
        if (round)
          await staffOp(
            staff,
            w.as.manager,
            "ledger.record_manual_refund($1, $2, 'CASH', $3, 'x')",
            [round.id, round.version, Math.max(1, Math.floor(Number(round.owed) * random()))],
          );
        return `manualRefund ${round?.id}`;
      }
    }

    async function actor(index: number) {
      const random = generator(SEED + index);
      for (let i = 0; i < STEPS; i++) {
        try {
          trace.push(`${index}.${i} ${await step(index, random)}`);
        } catch (error) {
          const e = error as { code?: string; constraint?: string; message?: string };
          trace.push(`${index}.${i} refused ${e.constraint ?? e.code}`);
          if (!e.constraint || !EXPECTED.has(e.constraint))
            problems.push(`actor ${index} step ${i}: ${e.code} ${e.constraint ?? ''} ${e.message}`);
          else refused[e.constraint] = (refused[e.constraint] ?? 0) + 1;
        }
      }
    }
    await Promise.all(Array.from({ length: ACTORS }, (_, i) => actor(i)));
    const found = await violations(w);
    const report = () =>
      `seed ${SEED}; counts ${JSON.stringify(counts)}; refused ${JSON.stringify(refused)}\n` +
      `interleaving (actor.step, in the order finished):\n${trace.join('\n')}`;
    if (process.env.QR_PAYMENTS_TRACE || problems.length || found.length)
      process.stdout.write(report() + '\n');
    expect(problems, report()).toEqual([]);
    expect(found, report()).toEqual([]);
    // The run did exercise the money paths.
    const captured = await sql(
      w,
      "SELECT count(*)::int AS n FROM ledger.payments WHERE state = 'CAPTURED' AND visit_id = ANY ($1)",
      [visits],
    );
    expect(captured[0]!.n, report()).toBeGreaterThan(5);
    expect(
      [
        'close',
        'withdraw',
        'bound',
        'cancel',
        'answer cancel',
        'capture short',
        'capture over',
        'capture currency',
        'prepaid mismatch',
      ].filter((kind) => !counts[kind]),
      report(),
    ).toEqual([]);
  }, 240_000);
});
