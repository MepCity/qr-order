import { randomUUID } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  PAYMENT_ERRORS,
  PAYMENT_SETTINGS_DEFAULTS,
  PAYMENT_STATES,
  PAYMENT_TRANSITIONS,
  REFUND_STATES,
  REFUND_TRANSITIONS,
  resolvePaymentSettings,
  type SettingsDocument,
  type SettingsLayer,
} from '@qr/domain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MIGRATIONS_DIR } from '../../src/index.js';
import { asGuest, op, place, type Guest, type Json } from './operations-support.js';
import {
  BURGER,
  TEA,
  acceptedRound,
  capture,
  claimOf,
  close,
  freshGuest,
  inTenant,
  money,
  more,
  open,
  own,
  paymentRow,
  prepaidRound,
  roundRow,
  roundVersion,
  service,
  sql,
  start,
  violations,
  world,
  type World,
} from './payments-support.js';
import { failure } from './staff-support.js';

/**
 * Online payments (0011/0012_payments, docs/tahsilat.md): the state machines, holds and the
 * distribution of a capture, prepaid rounds, refunds, the busy rule, business days and the
 * settings, through the functions each role calls. The tests play the payments service.
 */

let w: World;
beforeAll(async () => {
  w = await world();
}, 60_000);
afterAll(async () => {
  try {
    // Whatever the tests above did, the books still balance.
    if (w) expect(await violations(w)).toEqual([]);
  } finally {
    await close(w);
  }
});

const guest = () => freshGuest(w);

/** Serves every ticket of the guest's visit, so that only payments can keep it busy. */
async function serveAll(g: Guest) {
  const tickets = await sql(w, 'SELECT id FROM tickets WHERE visit_id = $1', [g.visit]);
  for (const { id } of tickets)
    for (;;) {
      const t = (await sql(w, 'SELECT state, version FROM tickets WHERE id = $1', [id]))[0]!;
      if (t.state === 'SERVED' || t.state === 'CANCELLED') break;
      await op(w.staff, w.as.owner, 'advance_ticket($1, $2)', [id, t.version]);
    }
}
const staffCall = (call: string, params: unknown[] = [], who = w.as.owner) =>
  op(w.staff, who, call, params);

describe('the database states and transitions match @qr/domain', () => {
  it('raises or declares every error name the API maps (PAYMENT_ERRORS)', async () => {
    const files = (await readdir(MIGRATIONS_DIR)).filter((f) => f.endsWith('.sql'));
    const text = (
      await Promise.all(files.map((f) => readFile(join(MIGRATIONS_DIR, f), 'utf8')))
    ).join('\n');
    const missing = Object.keys(PAYMENT_ERRORS).filter(
      (name) => !new RegExp(`(CONSTRAINT\\s*=?\\s*'?|fail\\('|UNIQUE INDEX )${name}\\b`).test(text),
    );
    expect(missing).toEqual([]);
  });

  it('for payments and refunds, every pair', async () => {
    const pairs = await sql<{ f: string; t: string; ok: boolean }>(
      w,
      `SELECT f, t, ledger.payment_transition_allowed(f, t) AS ok
       FROM unnest($1::text[]) AS f, unnest($1::text[]) AS t`,
      [PAYMENT_STATES],
    );
    for (const { f, t, ok } of pairs)
      expect({ f, t, ok }).toEqual({
        f,
        t,
        ok: (PAYMENT_TRANSITIONS as Record<string, readonly string[]>)[f]!.includes(t),
      });
    const refunds = await sql<{ f: string; t: string; ok: boolean }>(
      w,
      `SELECT f, t, ledger.refund_transition_allowed(f, t) AS ok
       FROM unnest($1::text[]) AS f, unnest($1::text[]) AS t`,
      [REFUND_STATES],
    );
    for (const { f, t, ok } of refunds)
      expect({ f, t, ok }).toEqual({
        f,
        t,
        ok: (REFUND_TRANSITIONS as Record<string, readonly string[]>)[f]!.includes(t),
      });
    const checks = await sql<{ name: string; def: string }>(
      w,
      `SELECT conname AS name, pg_get_constraintdef(oid) AS def FROM pg_constraint
       WHERE conname IN ('payments_state', 'refunds_state')`,
    );
    const def = (name: string) => checks.find((r) => r.name === name)?.def ?? '';
    expect(def('payments_state').match(/'[A-Z_]+'/g)).toEqual(PAYMENT_STATES.map((s) => `'${s}'`));
    expect(def('refunds_state').match(/'[A-Z_]+'/g)).toEqual(REFUND_STATES.map((s) => `'${s}'`));
  });

  it('for the payment settings of a service point', async () => {
    // Every combination of three levels, each unset, on or off, with amounts at some levels.
    const g = await guest();
    const point = await sql(w, 'SELECT branch_id, area_id FROM service_points WHERE id = $1', [
      g.point,
    ]);
    const { branch_id: branch, area_id: area } = point[0]!;
    const values = [undefined, true, false] as const;
    const save = async (level: string, scope: string, doc: SettingsDocument | null) => {
      await own(w, w.a.tenantId, 'DELETE FROM settings WHERE scope_type = $1 AND scope_id = $2', [
        level,
        scope,
      ]);
      if (doc)
        await own(
          w,
          w.a.tenantId,
          `INSERT INTO settings (tenant_id, scope_type, scope_id, document)
           VALUES ($1, $2, $3, $4)`,
          [w.a.tenantId, level, scope, doc],
        );
    };
    const tenantDoc = (
      await sql(w, "SELECT document FROM settings WHERE scope_type = 'TENANT' AND tenant_id = $1", [
        w.a.tenantId,
      ])
    )[0]!.document as SettingsDocument;
    try {
      let n = 0;
      for (const t of values)
        for (const b of values)
          for (const p of values) {
            n++;
            const docs: [string, string, SettingsDocument | null][] = [
              [
                'TENANT',
                w.a.tenantId,
                {
                  payment: {
                    methods: ['PAY_LATER', 'ROOM_CHARGE', 'ONLINE'],
                    ...(t === undefined ? {} : { online: t }),
                    ...(n % 2 ? { minAmountMinor: 500 } : {}),
                  },
                },
              ],
              [
                'BRANCH',
                branch,
                b === undefined && n % 3
                  ? null
                  : {
                      payment: {
                        ...(b === undefined ? {} : { online: b }),
                        ...(n % 3 === 0 ? { timeoutMinutes: 7 } : {}),
                      },
                    },
              ],
              ['AREA', area, n % 4 === 0 ? { payment: { minAmountMinor: 900 } } : null],
              [
                'POINT',
                g.point,
                p === undefined
                  ? null
                  : { payment: { online: p, ...(n % 5 === 0 ? { timeoutMinutes: 29 } : {}) } },
              ],
            ];
            for (const [level, scope, doc] of docs) await save(level, scope, doc);
            const layers: SettingsLayer[] = docs
              .filter((d): d is [string, string, SettingsDocument] => d[2] !== null)
              .map(([level, scopeId, document]) => ({
                level: level as SettingsLayer['level'],
                scopeId,
                document,
              }));
            const r = await inTenant(
              w,
              w.a.tenantId,
              '(SELECT to_jsonb(x) FROM ledger_point_payment($1, $2) AS x)',
              [w.a.tenantId, g.point],
            );
            expect({
              online: r.online,
              minAmountMinor: Number(r.min_amount_minor),
              timeoutMinutes: r.timeout_minutes,
            }).toEqual(resolvePaymentSettings(layers));
          }
    } finally {
      await save('BRANCH', branch, null);
      await save('AREA', area, null);
      await save('POINT', g.point, null);
      await save('TENANT', w.a.tenantId, tenantDoc);
    }
    expect(resolvePaymentSettings([])).toEqual(PAYMENT_SETTINGS_DEFAULTS);
  });
});

describe('starting a payment', () => {
  it('holds what the scope may be paid, oldest round first, and answers the same request again', async () => {
    const g = await guest();
    const first = await acceptedRound(w, g, [TEA]);
    const second = await acceptedRound(w, g, [BURGER]);
    const key = randomUUID();
    const p = await start(w, g, 'OWN', { key, amount: 10000 });
    expect(p).toMatchObject({ state: 'CREATED', scope: 'OWN', amountMinor: 10000, redirect: null });
    expect(p.returnCode).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const holds = await sql(
      w,
      'SELECT round_id, amount_minor, position FROM ledger.payment_holds WHERE payment_id = $1 ORDER BY position',
      [p.id],
    );
    expect(holds.map((h) => [h.round_id, Number(h.amount_minor)])).toEqual([
      [first, 5000],
      [second, 5000],
    ]);
    expect(await start(w, g, 'OWN', { key, amount: 10000 })).toEqual(p);
    expect(await failure(start(w, g, 'OWN', { key, amount: 9000 }))).toEqual({
      code: '23514',
      constraint: 'payments_request_key_reused',
    });
    // The rest of the scope is still available to another payment, no more.
    expect(await failure(start(w, g, 'OWN', { amount: 15001 }))).toEqual({
      code: '23514',
      constraint: 'payments_amount_range',
    });
    const rest = await start(w, g, 'OWN');
    expect(rest.amountMinor).toBe(15000);
    expect(await failure(start(w, g, 'OWN'))).toEqual({
      code: '23514',
      constraint: 'payments_nothing_due',
    });
    expect(await money(w, second)).toMatchObject({ payable: 20000, held: 20000 });
  });

  it('refuses bad requests, a closed scope and amounts outside the rules', async () => {
    const g = await guest();
    const round = await acceptedRound(w, g, [TEA]);
    const bad = (scope: string, extra: Partial<{ round: string; amount: number }> = {}) =>
      failure(start(w, g, scope, extra));
    expect(await bad('ALL')).toEqual({ code: '22023', constraint: 'payments_scope' });
    expect(await bad('ROUND')).toEqual({ code: '22023', constraint: 'payments_scope' });
    expect(await bad('OWN', { round })).toEqual({ code: '22023', constraint: 'payments_scope' });
    expect(
      await failure(asGuest(w.runtime, g, "ledger.guest_start_payment($1, NULL, 'OWN')", [g.hash])),
    ).toEqual({ code: '22023', constraint: 'payments_request_key_required' });
    expect(
      await failure(
        asGuest(w.runtime, g, "ledger.guest_start_payment($1, $2, 'OWN', NULL, NULL, '\\x01')", [
          g.hash,
          randomUUID(),
        ]),
      ),
    ).toEqual({ code: '22023', constraint: 'payments_buyer_data' });
    // Below the minimum (100) unless it pays everything; zero and negative never.
    for (const amount of [0, -1, 99, 5001])
      expect(await bad('OWN', { amount })).toEqual({
        code: '23514',
        constraint: 'payments_amount_range',
      });
    // Another guest's round, an unknown round: nothing (404).
    const other = await guest();
    expect(await start(w, other, 'ROUND', { round })).toBeNull();
    expect(await start(w, g, 'ROUND', { round: randomUUID() })).toBeNull();
    // A pending round is not payable yet.
    const pending = await place(w.runtime, g, { lines: [TEA] });
    expect(await bad('ROUND', { round: pending })).toEqual({
      code: '23514',
      constraint: 'payments_nothing_due',
    });
    // An unknown session: nothing.
    expect(await start(w, { ...g, hash: 'f'.repeat(64) }, 'OWN')).toBeNull();
  });

  it('pays the whole table, or only the session’s own rounds', async () => {
    const g = await guest();
    const friend: Guest = await (async () => {
      const f = await freshGuest(w);
      // The friend joins g's visit.
      await own(w, w.a.tenantId, 'UPDATE guests SET visit_id = $1 WHERE id = $2', [g.visit, f.id]);
      await own(w, w.a.tenantId, 'DELETE FROM visits WHERE id = $1', [f.visit]).catch(() => []);
      return { ...f, visit: g.visit, point: g.point };
    })();
    const mine = await acceptedRound(w, g, [TEA]);
    const theirs = await acceptedRound(w, friend, [BURGER]);
    const bill = await asGuest<Json>(w.runtime, g, 'ledger.guest_bill($1)', [g.hash]);
    expect(bill).toMatchObject({
      online: true,
      minAmountMinor: 100,
      ownPayableMinor: 5000,
      othersPayableMinor: 20000,
      tablePayableMinor: 25000,
      heldMinor: 0,
    });
    expect(bill.own.map((r: Json) => r.roundId)).toEqual([mine]);
    const ownPay = await start(w, friend, 'OWN');
    expect(ownPay.amountMinor).toBe(20000);
    const table = await start(w, g, 'TABLE');
    expect(table.amountMinor).toBe(5000);
    expect((await money(w, theirs)).held).toBe(20000);
  });

  it('is refused where online payment is off or no account is active, and within the limits', async () => {
    const g = await guest();
    await acceptedRound(w, g, [BURGER, BURGER]);
    await own(
      w,
      w.a.tenantId,
      `INSERT INTO settings (tenant_id, scope_type, scope_id, document)
       VALUES ($1, 'POINT', $2, '{"payment": {"online": false}}')`,
      [w.a.tenantId, g.point],
    );
    expect(await failure(start(w, g, 'TABLE'))).toEqual({
      code: '23514',
      constraint: 'payments_online_disabled',
    });
    await own(
      w,
      w.a.tenantId,
      "DELETE FROM settings WHERE scope_type = 'POINT' AND scope_id = $1",
      [g.point],
    );
    // Five under way at once, no sixth.
    for (let i = 0; i < 5; i++) await start(w, g, 'TABLE', { amount: 1000 });
    expect(await failure(start(w, g, 'TABLE', { amount: 1000 }))).toEqual({
      code: '23514',
      constraint: 'payments_limit',
    });
    // Ten started within ten minutes, no eleventh, even after the first ones ended.
    const open5 = await sql(w, 'SELECT id FROM ledger.payments WHERE visit_id = $1', [g.visit]);
    for (const { id } of open5)
      await asGuest(w.runtime, g, 'ledger.guest_cancel_payment($1, $2)', [g.hash, id]);
    for (let i = 0; i < 5; i++) await start(w, g, 'TABLE', { amount: 1000 });
    const again = await sql(
      w,
      "SELECT id FROM ledger.payments WHERE visit_id = $1 AND state = 'CREATED'",
      [g.visit],
    );
    for (const { id } of again)
      await asGuest(w.runtime, g, 'ledger.guest_cancel_payment($1, $2)', [g.hash, id]);
    expect(await failure(start(w, g, 'TABLE', { amount: 1000 }))).toEqual({
      code: '23514',
      constraint: 'payments_limit',
    });
  });
});

describe('the payments service', () => {
  it('opens a session, then records a verified capture once, whoever asks twice', async () => {
    const g = await guest();
    const round = await acceptedRound(w, g);
    const p = await start(w, g, 'TABLE');
    const claimed = (await w.payments.query('SELECT * FROM ledger.claim_payments(100)')).rows.find(
      (r) => r.payment_id === p.id,
    );
    expect(claimed).toMatchObject({ action: 'OPEN', provider: 'SIMULATOR', account_mode: 'TEST' });
    expect(Buffer.isBuffer(claimed!.credential)).toBe(true);
    // Leased: a second claim does not hand it out again.
    const second = await w.payments.query('SELECT * FROM ledger.claim_payments(100)');
    expect(second.rows.map((r) => r.payment_id)).not.toContain(p.id);
    // Decision 61: only the holder of the claim records the session; another is STALE.
    expect(await open(w, p.id, 'sim-1')).toMatchObject({ result: 'STALE', state: 'CREATED' });
    expect(await open(w, p.id, 'sim-1', randomUUID())).toMatchObject({ result: 'STALE' });
    expect(await open(w, p.id, 'sim-1', claimed!.claim_token)).toMatchObject({
      result: 'OPENED',
      state: 'PENDING',
    });
    expect(await open(w, p.id, 'sim-1')).toMatchObject({ result: 'UNCHANGED' });
    // A session opened elsewhere meanwhile (another holder's): nothing changes, a finding.
    expect(await open(w, p.id, 'sim-2', claimed!.claim_token)).toMatchObject({
      result: 'OPENED_ELSEWHERE',
      state: 'PENDING',
    });
    expect((await paymentRow(w, p.id)).provider_ref).toBe('sim-1');
    expect(
      await sql(
        w,
        "SELECT provider_ref FROM ledger.reconciliation_findings WHERE payment_id = $1 AND kind = 'REFERENCE_CONFLICT'",
        [p.id],
      ),
    ).toEqual([{ provider_ref: 'sim-2' }]);
    const seen = await asGuest<Json>(w.runtime, g, 'ledger.guest_payment($1, $2)', [g.hash, p.id]);
    expect(seen).toMatchObject({ state: 'PENDING', redirect: { url: expect.any(String) } });
    const byCode = await asGuest<Json>(w.runtime, g, 'ledger.guest_payment_by_return($1, $2)', [
      g.hash,
      p.returnCode,
    ]);
    expect(byCode.id).toBe(p.id);
    expect(await capture(w, p.id, 25000)).toMatchObject({ result: 'CAPTURED', state: 'CAPTURED' });
    expect(await capture(w, p.id, 25000)).toMatchObject({ result: 'UNCHANGED' });
    expect(await service(w, "ledger.record_outcome($1, 'FAILED')", [p.id])).toMatchObject({
      result: 'UNCHANGED',
      state: 'CAPTURED',
    });
    expect(await money(w, round)).toEqual({
      due: 0,
      payable: 0,
      held: 0,
      settled: 25000,
      refunded: 0,
    });
    const share = await sql(w, 'SELECT * FROM round_settlements WHERE payment_id = $1', [p.id]);
    expect(share).toHaveLength(1);
    expect(share[0]).toMatchObject({ source: 'PROVIDER', method: 'ONLINE', recorded_by: null });
    const outbox = await sql(
      w,
      "SELECT payload FROM outbox WHERE event_type = 'PAYMENT_CAPTURED' AND dedupe_key = $1",
      ['PAYMENT_CAPTURED:' + p.id],
    );
    expect(outbox).toHaveLength(1);
    expect(outbox[0]!.payload).toMatchObject({ amountMinor: 25000, unallocatedMinor: 0 });
    // The guest no longer sees the redirect.
    expect(
      await asGuest<Json>(w.runtime, g, 'ledger.guest_payment($1, $2)', [g.hash, p.id]),
    ).toMatchObject({ state: 'CAPTURED', redirect: null });
  });

  // Decision 55: what the provider verifiably captured is what the payment collected, whatever
  // was asked. (Before, a different amount or currency left the payment PENDING with a finding:
  // money the provider held was then in no book at all.)
  describe('a capture of another amount or currency (decision 55)', () => {
    const findings = async (payment: string) =>
      (
        await sql(
          w,
          'SELECT kind, details FROM ledger.reconciliation_findings WHERE payment_id = $1 ORDER BY created_at',
          [payment],
        )
      ).map((f) => [f.kind, f.details]);
    const unallocatedRefunds = async (payment: string) =>
      (
        await sql(
          w,
          "SELECT amount_minor::int AS a, currency FROM ledger.refunds WHERE payment_id = $1 AND reason_code = 'UNALLOCATED'",
          [payment],
        )
      ).map((f) => [f.a, f.currency]);

    it('more than asked: the payment’s scope gets what it may be paid, the rest is refunded', async () => {
      const g = await guest();
      const round = await acceptedRound(w, g, [TEA]);
      const p = await start(w, g, 'TABLE');
      await open(w, p.id);
      expect(await capture(w, p.id, 6000)).toMatchObject({
        result: 'CAPTURED',
        state: 'CAPTURED',
        capturedMinor: 6000,
        capturedCurrency: 'TRY',
        unallocatedMinor: 1000,
        mismatch: 'AMOUNT',
      });
      expect(await capture(w, p.id, 6000)).toMatchObject({ result: 'UNCHANGED' });
      expect(await money(w, round)).toMatchObject({ due: 0, settled: 5000 });
      expect(await paymentRow(w, p.id)).toMatchObject({
        amount_minor: '5000',
        captured_minor: '6000',
      });
      expect(await unallocatedRefunds(p.id)).toEqual([[1000, 'TRY']]);
      expect(await findings(p.id)).toEqual([
        [
          'AMOUNT_MISMATCH',
          { ourAmountMinor: 5000, theirAmountMinor: 6000, currency: 'TRY', theirCurrency: 'TRY' },
        ],
      ]);
    });

    it('less than asked, after the meal: what arrived pays the scope, oldest round first', async () => {
      const g = await guest();
      const older = await acceptedRound(w, g, [TEA]);
      const newer = await acceptedRound(w, g, [BURGER]);
      const p = await start(w, g, 'TABLE');
      expect(await capture(w, p.id, 7000)).toMatchObject({
        result: 'CAPTURED',
        capturedMinor: 7000,
        unallocatedMinor: 0,
        mismatch: 'AMOUNT',
      });
      expect(await money(w, older)).toMatchObject({ due: 0, settled: 5000, held: 0 });
      expect(await money(w, newer)).toMatchObject({ due: 18000, settled: 2000, held: 0 });
      expect(await unallocatedRefunds(p.id)).toEqual([]);
      expect((await findings(p.id)).map(([kind]) => kind)).toEqual(['AMOUNT_MISMATCH']);
    });

    it('another currency: nothing is paid, everything is refunded in that currency', async () => {
      const g = await guest();
      const round = await acceptedRound(w, g, [TEA]);
      const p = await start(w, g, 'TABLE');
      expect(await capture(w, p.id, 5000, { currency: 'EUR' })).toMatchObject({
        result: 'CAPTURED',
        capturedCurrency: 'EUR',
        unallocatedMinor: 5000,
        mismatch: 'CURRENCY',
      });
      expect(await money(w, round)).toMatchObject({ due: 5000, settled: 0, held: 0 });
      expect(await unallocatedRefunds(p.id)).toEqual([[5000, 'EUR']]);
      expect(await findings(p.id)).toEqual([
        [
          'CURRENCY_MISMATCH',
          { ourAmountMinor: 5000, theirAmountMinor: 5000, currency: 'TRY', theirCurrency: 'EUR' },
        ],
      ]);
      // The day-end report keeps the EUR capture and its pending refund under EUR, never TRY.
      const report = await staffCall('ledger.day_report($1, $2::date)', [
        g.branch,
        (await paymentRow(w, p.id)).captured_day,
      ]);
      const eurCapture = report.captures.find((c: Json) => c.currency === 'EUR');
      expect(eurCapture).toBeDefined();
      expect(eurCapture.otherCurrencyCount).toBeGreaterThanOrEqual(1);
      const eurPending = report.pendingRefunds.find(
        (r: Json) => r.currency === 'EUR' && r.state === 'REQUESTED',
      );
      expect(eurPending).toBeDefined();
      expect(eurPending.amountMinor).toBeGreaterThanOrEqual(5000);
    });

    it('a capture names its amount and currency', async () => {
      const g = await guest();
      await acceptedRound(w, g, [TEA]);
      const p = await start(w, g, 'TABLE');
      for (const [amount, currency] of [
        [null, 'TRY'],
        [0, 'TRY'],
        [5000, null],
        [5000, 'try'],
      ])
        expect(
          await failure(
            service(w, "ledger.record_outcome($1, 'CAPTURED', $2, $3)", [p.id, amount, currency]),
          ),
        ).toEqual({ code: '22023', constraint: 'payments_outcome' });
    });
  });

  it('ends a payment unpaid only from CREATED or PENDING, and releases its holds', async () => {
    const g = await guest();
    const round = await acceptedRound(w, g, [TEA]);
    const failed = await start(w, g, 'TABLE');
    expect(await service(w, "ledger.record_outcome($1, 'FAILED')", [failed.id])).toMatchObject({
      result: 'FAILED',
    });
    expect((await money(w, round)).held).toBe(0);
    expect(await service(w, "ledger.record_outcome($1, 'EXPIRED')", [failed.id])).toMatchObject({
      result: 'UNCHANGED',
      state: 'FAILED',
    });
    expect(await failure(service(w, "ledger.record_outcome($1, 'PENDING')", [failed.id]))).toEqual({
      code: '22023',
      constraint: 'payments_outcome',
    });
    // Even the superuser, who passes every row policy, cannot move a payment backwards or change
    // its amount: the guard trigger stands.
    expect(
      await failure(
        w.su.query("UPDATE ledger.payments SET state = 'PENDING' WHERE id = $1", [failed.id]),
      ),
    ).toEqual({ code: '23514', constraint: 'payments_transition' });
    expect(
      await failure(
        w.su.query('UPDATE ledger.payments SET amount_minor = 1 WHERE id = $1', [failed.id]),
      ),
    ).toEqual({ code: '23514', constraint: 'payments_immutable' });
    expect(
      await failure(w.su.query('DELETE FROM ledger.payments WHERE id = $1', [failed.id])),
    ).toEqual({ code: '42501' });
    expect(
      await failure(
        w.su.query('UPDATE ledger.payment_holds SET released_at = NULL WHERE payment_id = $1', [
          failed.id,
        ]),
      ),
    ).toEqual({ code: '23514', constraint: 'payment_holds_immutable' });
    // Every transition, legal or not, straight on the table.
    for (const from of PAYMENT_STATES)
      for (const to of PAYMENT_STATES) {
        if (from === to) continue;
        const legal = (PAYMENT_TRANSITIONS as Record<string, readonly string[]>)[from]!.includes(
          to,
        );
        await w.su.query('BEGIN');
        try {
          // Force the starting state past the guard with replication role, then try the move.
          await w.su.query("SET LOCAL session_replication_role = 'replica'");
          await w.su.query(
            `UPDATE ledger.payments SET state = $2, ended_at = CASE WHEN $2 IN ('CREATED', 'PENDING') THEN NULL ELSE now() END,
               opened_at = now(), redirect = '{}', captured_at = CASE WHEN $2 = 'CAPTURED' THEN now() END,
               captured_day = CASE WHEN $2 = 'CAPTURED' THEN current_date END,
               captured_minor = CASE WHEN $2 = 'CAPTURED' THEN 5000 END,
               captured_currency = CASE WHEN $2 = 'CAPTURED' THEN 'TRY' END
             WHERE id = $1`,
            [failed.id, from],
          );
          await w.su.query("SET LOCAL session_replication_role = 'origin'");
          const moved = await failure(
            w.su.query(
              `UPDATE ledger.payments SET state = $2, ended_at = CASE WHEN $2 IN ('CREATED', 'PENDING') THEN NULL ELSE now() END,
                 captured_at = CASE WHEN $2 = 'CAPTURED' THEN now() END,
                 captured_day = CASE WHEN $2 = 'CAPTURED' THEN current_date END,
                 captured_minor = CASE WHEN $2 = 'CAPTURED' THEN 5000 END,
                 captured_currency = CASE WHEN $2 = 'CAPTURED' THEN 'TRY' END
               WHERE id = $1`,
              [failed.id, to],
            ),
          );
          expect({ from, to, moved }).toEqual({
            from,
            to,
            moved: legal ? null : { code: '23514', constraint: 'payments_transition' },
          });
        } finally {
          await w.su.query('ROLLBACK');
        }
      }
  });

  it('turns a CREATED payment never opened past its expiry into EXPIRE, and asks about the rest', async () => {
    const g = await guest();
    await acceptedRound(w, g, [TEA]);
    const never = await start(w, g, 'TABLE', { amount: 1000 });
    const tried = await start(w, g, 'TABLE', { amount: 1000 });
    const pending = await start(w, g, 'TABLE', { amount: 1000 });
    // tried: the service claimed it once (a session may exist); pending: opened.
    await w.su.query('UPDATE ledger.payments SET attempts = 1 WHERE id = $1', [tried.id]);
    await open(w, pending.id);
    await w.su.query("SET session_replication_role = 'replica'");
    try {
      await w.su.query(
        "UPDATE ledger.payments SET expires_at = now() - interval '1 minute', created_at = now() - interval '20 minutes' WHERE id = ANY ($1)",
        [[never.id, tried.id, pending.id]],
      );
    } finally {
      await w.su.query("SET session_replication_role = 'origin'");
    }
    const claims = (await w.payments.query('SELECT * FROM ledger.claim_payments(100)')).rows;
    const action = (id: string) => claims.find((c) => c.payment_id === id)?.action;
    expect([action(never.id), action(tried.id), action(pending.id)]).toEqual([
      'EXPIRE',
      'ASK',
      'ASK',
    ]);
  });
});

describe('the distribution of a capture', () => {
  it('pays each held round at most what it may still be paid: a void meanwhile leaves money unallocated, refunded', async () => {
    const g = await guest();
    const round = await acceptedRound(w, g, [TEA, BURGER]);
    const p = await start(w, g, 'TABLE');
    await open(w, p.id);
    // The burger is voided while the guest pays.
    const ticket = (
      await sql(
        w,
        "SELECT t.id, t.version FROM tickets t JOIN stations s ON s.id = t.station_id WHERE t.round_id = $1 AND s.name <> 'Bar'",
        [round],
      )
    )[0]!;
    await staffCall("void_ticket_item($1, 1, $2, 'yanlış')", [ticket.id, ticket.version]);
    expect((await money(w, round)).payable).toBe(5000);
    const result = await capture(w, p.id, 25000);
    expect(result).toMatchObject({ result: 'CAPTURED', unallocatedMinor: 20000 });
    expect(await money(w, round)).toMatchObject({ due: 0, settled: 5000 });
    const refunds = await sql(w, 'SELECT * FROM ledger.refunds WHERE payment_id = $1', [p.id]);
    expect(refunds).toHaveLength(1);
    expect(refunds[0]).toMatchObject({
      reason_code: 'UNALLOCATED',
      state: 'REQUESTED',
      requested_by: null,
    });
    expect(Number(refunds[0]!.amount_minor)).toBe(20000);
  });

  it('after a forced manual settlement: the online share finds nothing and is refunded', async () => {
    const g = await guest();
    const round = await acceptedRound(w, g, [TEA]);
    const p = await start(w, g, 'TABLE');
    const v = await roundVersion(w, round);
    expect(
      await failure(staffCall("record_manual_settlement($1, $2, 'CASH', 5000)", [round, v])),
    ).toEqual({ code: '23514', constraint: 'round_settlements_payment_in_progress' });
    await staffCall("record_manual_settlement($1, $2, 'CASH', 5000, NULL, true)", [round, v]);
    expect(await capture(w, p.id, 5000)).toMatchObject({ unallocatedMinor: 5000 });
    expect(await money(w, round)).toMatchObject({ due: 0, settled: 5000 });
  });

  it('when the round is cancelled mid-payment, the whole capture is refunded', async () => {
    const g = await guest();
    const round = await acceptedRound(w, g, [TEA]);
    const p = await start(w, g, 'TABLE');
    await staffCall("cancel_round($1, $2, 'misafir vazgeçti')", [
      round,
      await roundVersion(w, round),
    ]);
    expect(await capture(w, p.id, 5000)).toMatchObject({ unallocatedMinor: 5000 });
    expect(await money(w, round)).toMatchObject({ settled: 0 });
  });

  it('a late capture pays only its original scope, never a round that came later', async () => {
    const g = await guest();
    const first = await acceptedRound(w, g, [TEA]);
    const p = await start(w, g, 'OWN');
    expect(await service(w, "ledger.record_outcome($1, 'EXPIRED')", [p.id])).toMatchObject({
      result: 'EXPIRED',
    });
    // A new round arrives; another guest pays half of the first meanwhile.
    const later = await acceptedRound(w, g, [BURGER]);
    const half = await start(w, g, 'ROUND', { round: first, amount: 2000 });
    await capture(w, half.id, 2000);
    const result = await capture(w, p.id, 5000);
    expect(result).toMatchObject({ result: 'CAPTURED', unallocatedMinor: 2000 });
    expect((await paymentRow(w, p.id)).late).toBe(true);
    expect(await money(w, first)).toMatchObject({ due: 0 });
    expect(await money(w, later)).toMatchObject({ due: 20000, settled: 0 });
  });
});

describe('prepaid rounds', () => {
  it('are released only by a full verified capture', async () => {
    const g = await guest();
    const round = await prepaidRound(w, g);
    expect(await failure(start(w, g, 'ROUND', { round, amount: 1000 }))).toEqual({
      code: '23514',
      constraint: 'payments_amount_range',
    });
    // OWN and TABLE do not cover a round waiting for payment.
    expect(await failure(start(w, g, 'TABLE'))).toEqual({
      code: '23514',
      constraint: 'payments_nothing_due',
    });
    const p = await start(w, g, 'ROUND', { round });
    expect((await paymentRow(w, p.id)).prepaid).toBe(true);
    await open(w, p.id);
    expect(await sql(w, 'SELECT 1 FROM tickets WHERE round_id = $1', [round])).toHaveLength(0);
    // The guest cannot withdraw it while it is being paid.
    expect(
      await failure(asGuest(w.runtime, g, 'guest_withdraw_round($1, $2)', [g.hash, round])),
    ).toEqual({ code: '23514', constraint: 'rounds_payment_in_progress' });
    await capture(w, p.id, 25000);
    const after = await roundRow(w, round);
    expect(after).toMatchObject({ state: 'ACCEPTED', accepted_by: null });
    expect((await sql(w, 'SELECT 1 FROM tickets WHERE round_id = $1', [round])).length).toBe(2);
  });

  // Decision 55 on a prepayment. (Before, a short capture left the round waiting with a finding.)
  it('a short capture or another currency settles nothing: the round is rejected, all refunded', async () => {
    for (const [amount, currency, kind] of [
      [24999, 'TRY', 'AMOUNT_MISMATCH'],
      [25000, 'EUR', 'CURRENCY_MISMATCH'],
    ] as const) {
      const g = await guest();
      const round = await prepaidRound(w, g);
      const p = await start(w, g, 'ROUND', { round });
      await open(w, p.id);
      expect(await capture(w, p.id, amount, { currency })).toMatchObject({
        result: 'CAPTURED',
        capturedMinor: amount,
        unallocatedMinor: amount,
      });
      expect(await roundRow(w, round)).toMatchObject({
        state: 'REJECTED',
        end_reason_code: 'PAYMENT_FAILED',
        ended_by: null,
      });
      expect(await money(w, round)).toMatchObject({ settled: 0, held: 0 });
      expect(await sql(w, 'SELECT 1 FROM tickets WHERE round_id = $1', [round])).toHaveLength(0);
      expect(
        await sql(
          w,
          "SELECT amount_minor::int AS a, currency FROM ledger.refunds WHERE payment_id = $1 AND reason_code = 'UNALLOCATED'",
          [p.id],
        ),
      ).toEqual([{ a: amount, currency }]);
      expect(
        (
          await sql(w, 'SELECT kind FROM ledger.reconciliation_findings WHERE payment_id = $1', [
            p.id,
          ])
        ).map((f) => f.kind),
      ).toEqual([kind]);
    }
    // More than asked: the round is paid and released, the rest refunded.
    const g = await guest();
    const round = await prepaidRound(w, g, [TEA]);
    const p = await start(w, g, 'ROUND', { round });
    expect(await capture(w, p.id, 5500)).toMatchObject({ unallocatedMinor: 500 });
    expect(await roundRow(w, round)).toMatchObject({ state: 'ACCEPTED' });
  });

  it('are rejected in the same transaction as their payment ends unpaid, with its reason', async () => {
    for (const [outcome, code] of [
      ['EXPIRED', 'PAYMENT_TIMEOUT'],
      ['FAILED', 'PAYMENT_FAILED'],
      ['CANCELLED', 'PAYMENT_CANCELLED'],
    ] as const) {
      const g = await guest();
      const round = await prepaidRound(w, g, [TEA]);
      const p = await start(w, g, 'ROUND', { round });
      if (outcome === 'CANCELLED')
        expect(
          await asGuest<Json>(w.runtime, g, 'ledger.guest_cancel_payment($1, $2)', [g.hash, p.id]),
        ).toMatchObject({ state: 'CANCELLED' });
      else await service(w, `ledger.record_outcome($1, '${outcome}')`, [p.id]);
      expect(await roundRow(w, round)).toMatchObject({
        state: 'REJECTED',
        end_reason_code: code,
        end_reason: null,
        ended_by: null,
      });
      // A late capture finds a rejected round: everything is refunded.
      expect(await capture(w, p.id, 5000)).toMatchObject({ unallocatedMinor: 5000 });
      expect((await roundRow(w, round)).state).toBe('REJECTED');
    }
  });

  it('stay waiting while another payment still holds them', async () => {
    const g = await guest();
    const round = await prepaidRound(w, g, [TEA]);
    const p = await start(w, g, 'ROUND', { round });
    // Nothing left to hold: a second full payment is refused.
    expect(await failure(start(w, g, 'ROUND', { round }))).toEqual({
      code: '23514',
      constraint: 'payments_nothing_due',
    });
    await asGuest(w.runtime, g, 'ledger.guest_cancel_payment($1, $2)', [g.hash, p.id]);
    expect((await roundRow(w, round)).state).toBe('REJECTED');
  });
});

describe('refunds', () => {
  async function paidAndVoided() {
    const g = await guest();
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
    await staffCall("void_ticket_item($1, 1, $2, 'soğuk')", [ticket.id, ticket.version]);
    return { g, round, p: await paymentRow(w, p.id) };
  }

  it('give back at most what the bill owes back, counting refunds still under way', async () => {
    const { round, p } = await paidAndVoided();
    expect(await money(w, round)).toMatchObject({ due: -20000 });
    const ask = (amount: number, version = p.version as number, who = w.as.manager) =>
      staffCall("ledger.request_refund($1, $2, $3, 'soğuk geldi')", [p.id, version, amount], who);
    expect(await failure(ask(1, p.version, w.as.staff))).toEqual({ code: '42501' });
    expect(await failure(ask(20001))).toEqual({ code: '23514', constraint: 'refunds_amount' });
    expect(await failure(ask(0))).toEqual({ code: '23514', constraint: 'refunds_amount' });
    expect(await failure(ask(100, p.version - 1))).toEqual({
      code: '23514',
      constraint: 'payments_version',
    });
    expect(
      await failure(
        staffCall("ledger.request_refund($1, $2, 100, '  ')", [p.id, p.version], w.as.manager),
      ),
    ).toEqual({ code: '22023', constraint: 'operations_reason_required' });
    const first = await ask(15000);
    expect(first).toMatchObject({
      state: 'REQUESTED',
      source: 'PROVIDER',
      reasonCode: 'STAFF',
      allocations: [{ roundId: round, amountMinor: 15000 }],
    });
    // Counted at once: the round owes back 5000 now.
    expect(await money(w, round)).toMatchObject({ due: -5000, refunded: 15000 });
    expect(await failure(ask(1000))).toEqual({ code: '23505', constraint: 'refunds_one_open' });
    // The service sends it and the answer is lost: UNKNOWN, still counted, never sent again.
    const claims = (await w.payments.query('SELECT * FROM ledger.claim_refunds(100, 5)')).rows;
    expect(claims.find((c) => c.refund_id === first.id)).toMatchObject({
      action: 'SEND',
      state: 'SENDING',
    });
    expect(
      await service(w, "ledger.complete_refund($1, 'UNKNOWN', NULL, $2)", [
        first.id,
        await claimOf(w, 'refunds', first.id),
      ]),
    ).toMatchObject({ state: 'UNKNOWN', result: 'UNKNOWN' });
    // Asked about after its back-off (decision 61), not at once.
    const early = (await w.payments.query('SELECT * FROM ledger.claim_refunds(100, 5)')).rows;
    expect(early.find((c) => c.refund_id === first.id)).toBeUndefined();
    await w.su.query(
      "UPDATE ledger.refunds SET not_before = now() - interval '1 second' WHERE id = $1",
      [first.id],
    );
    const asked = (await w.payments.query('SELECT * FROM ledger.claim_refunds(100, 5)')).rows;
    expect(asked.find((c) => c.refund_id === first.id)).toMatchObject({ action: 'ASK' });
    expect(
      await failure(
        w.su.query("UPDATE ledger.refunds SET state = 'SENDING' WHERE id = $1", [first.id]),
      ),
    ).toEqual({ code: '23514', constraint: 'refunds_transition' });
    expect(await money(w, round)).toMatchObject({ due: -5000 });
    // The provider says it failed: no longer counted; a new one may be asked for.
    expect(
      await service(w, "ledger.complete_refund($1, 'FAILED', NULL, $2)", [
        first.id,
        await claimOf(w, 'refunds', first.id),
      ]),
    ).toMatchObject({ state: 'FAILED' });
    expect(await money(w, round)).toMatchObject({ due: -20000, refunded: 0 });
    const second = await ask(20000);
    await w.payments.query('SELECT * FROM ledger.claim_refunds(100, 5)');
    expect(
      await service(w, "ledger.complete_refund($1, 'SUCCEEDED', 'sim-r', $2)", [
        second.id,
        await claimOf(w, 'refunds', second.id),
      ]),
    ).toMatchObject({ state: 'SUCCEEDED', result: 'SUCCEEDED' });
    expect(await service(w, "ledger.complete_refund($1, 'SUCCEEDED')", [second.id])).toMatchObject({
      result: 'UNCHANGED',
    });
    expect(await failure(service(w, "ledger.complete_refund($1, 'FAILED')", [second.id]))).toEqual({
      code: '23514',
      constraint: 'refunds_transition',
    });
    expect(await money(w, round)).toMatchObject({ due: 0 });
    expect(await failure(ask(1))).toEqual({ code: '23514', constraint: 'refunds_amount' });
    const outbox = await sql(w, 'SELECT 1 FROM outbox WHERE dedupe_key = $1', [
      'REFUND_SUCCEEDED:' + second.id,
    ]);
    expect(outbox).toHaveLength(1);
  });

  it('a stale SENDING becomes UNKNOWN when claimed again, never SEND', async () => {
    const { p } = await paidAndVoided();
    const r = await staffCall("ledger.request_refund($1, $2, 1000, 'x')", [p.id, p.version]);
    await w.payments.query('SELECT * FROM ledger.claim_refunds(100, 5)');
    await w.su.query(
      "UPDATE ledger.refunds SET claimed_until = now() - interval '1 second' WHERE id = $1",
      [r.id],
    );
    const stale = await claimOf(w, 'refunds', r.id);
    const again = (await w.payments.query('SELECT * FROM ledger.claim_refunds(100, 5)')).rows;
    expect(again.find((c) => c.refund_id === r.id)).toMatchObject({
      action: 'ASK',
      state: 'UNKNOWN',
    });
    // The first holder, late: it can neither give the refund back unsent nor record an answer.
    expect(await service(w, 'ledger.release_refund($1, $2)', [r.id, stale])).toBe('STALE');
    expect(
      await service(w, "ledger.complete_refund($1, 'SUCCEEDED', NULL, $2)", [r.id, stale]),
    ).toMatchObject({ result: 'STALE', state: 'UNKNOWN' });
  });

  it('of an uncaptured payment are refused; manual refunds cover a round’s debt only', async () => {
    const g = await guest();
    const round = await acceptedRound(w, g, [TEA]);
    const p = await start(w, g, 'TABLE');
    const row = await paymentRow(w, p.id);
    expect(
      await failure(staffCall("ledger.request_refund($1, $2, 100, 'x')", [p.id, row.version])),
    ).toEqual({ code: '23514', constraint: 'refunds_not_captured' });
    const v = await roundVersion(w, round);
    expect(
      await failure(staffCall("ledger.record_manual_refund($1, $2, 'CASH', 100, 'x')", [round, v])),
    ).toEqual({ code: '23514', constraint: 'refunds_nothing_owed' });
    expect(
      await failure(
        staffCall("ledger.record_manual_refund($1, $2, 'ONLINE', 100, 'x')", [round, v]),
      ),
    ).toEqual({ code: '22023', constraint: 'refunds_method' });
    const { round: voided } = await paidAndVoided();
    const vv = await roundVersion(w, voided);
    expect(
      await failure(
        staffCall("ledger.record_manual_refund($1, $2, 'CASH', 20001, 'x')", [voided, vv]),
      ),
    ).toEqual({ code: '23514', constraint: 'refunds_amount' });
    expect(
      await failure(
        staffCall("ledger.record_manual_refund($1, $2, 'CASH', 100, 'x')", [voided, vv - 1]),
      ),
    ).toEqual({ code: '23514', constraint: 'rounds_version' });
    const manual = await staffCall(
      "ledger.record_manual_refund($1, $2, 'CASH', 20000, 'nakit iade', 'Z-1')",
      [voided, vv],
      w.as.manager,
    );
    expect(manual).toMatchObject({ state: 'SUCCEEDED', source: 'MANUAL', reference: 'Z-1' });
    expect(await money(w, voided)).toMatchObject({ due: 0 });
    expect(await roundVersion(w, voided)).toBe(vv + 1);
    // refund_detail answers a replay with exactly what the create answered (payments.read), and
    // nothing for an unknown refund or for a role without payments.read.
    expect(await staffCall('ledger.refund_detail($1)', [manual.id], w.as.manager)).toEqual(manual);
    expect(await staffCall('ledger.refund_detail($1)', [randomUUID()])).toBeNull();
    expect(await failure(staffCall('ledger.refund_detail($1)', [manual.id], w.as.staff))).toEqual({
      code: '42501',
    });
  });
});

describe('the busy rule and closed visits', () => {
  it('a payment under way keeps the visit busy, for at most its expiry plus five minutes', async () => {
    const g = await guest();
    await acceptedRound(w, g, [TEA]);
    const visit = await sql(w, 'SELECT version FROM visits WHERE id = $1', [g.visit]);
    const busy = () =>
      inTenant<boolean>(w, w.a.tenantId, 'visit_busy($1, $2)', [w.a.tenantId, g.visit]);
    // The round is accepted and its tickets are new: busy already. Serve them first, so that only
    // the payment counts.
    await serveAll(g);
    expect(await busy()).toBe(false);
    const p = await start(w, g, 'TABLE', { amount: 1000 });
    expect(await busy()).toBe(true);
    const closeVisit = (force: boolean) =>
      staffCall("close_visit($1, $2, 'kapanış', $3)", [g.visit, visit[0]!.version, force]);
    expect(await failure(closeVisit(false))).toEqual({ code: '23514', constraint: 'visits_busy' });
    expect(await failure(closeVisit(true))).toEqual({ code: '23514', constraint: 'visits_busy' });
    // The worker sees it busy too (it filters busy visits out).
    expect(
      (await w.worker.query('SELECT visit_busy($1, $2) AS b', [w.a.tenantId, g.visit])).rows[0].b,
    ).toBe(true);
    await w.su.query("SET session_replication_role = 'replica'");
    try {
      await w.su.query(
        "UPDATE ledger.payments SET expires_at = now() - interval '4 minutes', created_at = now() - interval '30 minutes' WHERE id = $1",
        [p.id],
      );
      expect(await busy()).toBe(true);
      await w.su.query(
        "UPDATE ledger.payments SET expires_at = now() - interval '5 minutes 1 second' WHERE id = $1",
        [p.id],
      );
    } finally {
      await w.su.query("SET session_replication_role = 'origin'");
    }
    expect(await busy()).toBe(false);
  });

  it('a capture after the visit closed is recorded after_close, by the day of the capture', async () => {
    const g = await guest();
    const round = await acceptedRound(w, g, [TEA]);
    const p = await start(w, g, 'TABLE');
    await service(w, "ledger.record_outcome($1, 'FAILED')", [p.id]);
    await serveAndClose(g);
    // The capture instant is never earlier than the payment (captured_at = greatest(created_at, least(provider time, now()))): the payments
    // are moved back to 04:00 local time first, the way the other tests control time.
    const backdate = async (id: string) => {
      await w.su.query("SET session_replication_role = 'replica'");
      try {
        await w.su.query(
          "UPDATE ledger.payments SET created_at = '2026-03-10T01:00:00Z', expires_at = '2026-03-10T01:15:00Z' WHERE id = $1",
          [id],
        );
      } finally {
        await w.su.query("SET session_replication_role = 'origin'");
      }
    };
    await backdate(p.id);
    // The provider captured it after all, at 04:59 local time: still yesterday's business day.
    const at = new Date('2026-03-10T01:59:00Z'); // 04:59 in Istanbul (UTC+3)
    const result = await capture(w, p.id, 5000, { at });
    expect(result).toMatchObject({ result: 'CAPTURED' });
    const row = (
      await sql(
        w,
        'SELECT after_close, late, captured_day::text AS day FROM ledger.payments WHERE id = $1',
        [p.id],
      )
    )[0]!;
    expect(row).toEqual({ after_close: true, late: true, day: '2026-03-09' });
    const share = (
      await sql(
        w,
        'SELECT after_close, business_day::text AS day FROM round_settlements WHERE payment_id = $1',
        [p.id],
      )
    )[0]!;
    expect(share).toEqual({ after_close: true, day: '2026-03-09' });
    expect(await money(w, round)).toMatchObject({ due: 0 });
    // One minute later is the next business day.
    const g2 = await guest();
    await acceptedRound(w, g2, [TEA]);
    const p2 = await start(w, g2, 'TABLE');
    await backdate(p2.id);
    await capture(w, p2.id, 5000, { at: new Date('2026-03-10T02:00:00Z') });
    expect(
      (
        await sql(w, 'SELECT captured_day::text AS day FROM ledger.payments WHERE id = $1', [p2.id])
      )[0],
    ).toEqual({ day: '2026-03-10' });
    // A provider time before the payment existed, or in the future, is clamped.
    const g3 = await guest();
    await acceptedRound(w, g3, [TEA]);
    const early = await start(w, g3, 'TABLE');
    await capture(w, early.id, 5000, { at: new Date('2020-01-01T00:00:00Z') });
    const g4 = await guest();
    await acceptedRound(w, g4, [TEA]);
    const future = await start(w, g4, 'TABLE');
    await capture(w, future.id, 5000, { at: new Date('2099-01-01T00:00:00Z') });
    const clamped = await sql(
      w,
      `SELECT id, captured_at = created_at AS at_created, captured_at <= now() AS not_future,
              captured_at >= created_at AS after_created
       FROM ledger.payments WHERE id = ANY ($1) ORDER BY created_at`,
      [[early.id, future.id]],
    );
    expect(clamped).toEqual([
      { id: early.id, at_created: true, not_future: true, after_created: true },
      { id: future.id, at_created: false, not_future: true, after_created: true },
    ]);
    // A guest cannot start one on a closed visit.
    expect(await start(w, g, 'TABLE')).toBeNull();
  });

  async function serveAndClose(g: Guest) {
    await serveAll(g);
    const v = (await sql(w, 'SELECT version FROM visits WHERE id = $1', [g.visit]))[0]!.version;
    await staffCall("close_visit($1, $2, 'gün sonu')", [g.visit, v]);
  }
});

describe('what staff read', () => {
  it('lists a branch’s payments newest first, page by page, with their holds and refunds', async () => {
    const g = await guest();
    await acceptedRound(w, g, [BURGER]);
    const made: string[] = [];
    for (let i = 0; i < 3; i++) made.push((await start(w, g, 'TABLE', { amount: 1000 })).id);
    const read =
      (who = w.as.manager) =>
      (call: string, params: unknown[]) =>
        staffCall(call, params, who);
    expect(await failure(read(w.as.staff)('ledger.list_payments($1)', [g.branch]))).toEqual({
      code: '42501',
    });
    const first = await read()('ledger.list_payments($1, NULL, NULL, NULL, 2)', [g.branch]);
    expect(first.items.map((p: Json) => p.id)).toEqual([made[2], made[1]]);
    expect(first.next).toMatchObject({ id: made[1] });
    const second = await read()('ledger.list_payments($1, NULL, $2, $3, 2)', [
      g.branch,
      first.next.createdAt,
      first.next.id,
    ]);
    expect(second.items[0].id).toBe(made[0]);
    for (const size of [0, 101])
      expect(
        await failure(read()('ledger.list_payments($1, NULL, NULL, NULL, $2)', [g.branch, size])),
      ).toEqual({ code: '22023', constraint: 'payments_page' });
    expect(
      await failure(read()('ledger.list_payments($1, NULL, now(), NULL)', [g.branch])),
    ).toEqual({ code: '22023', constraint: 'payments_page' });
    // The state filter keeps the order and the cursor; only known states, at least one.
    await capture(w, made[1]!, 1000);
    const created = await read()(
      "ledger.list_payments($1, NULL, NULL, NULL, 1, ARRAY['CREATED'])",
      [g.branch],
    );
    expect(created.items.map((p: Json) => p.id)).toEqual([made[2]]);
    const createdNext = await read()(
      "ledger.list_payments($1, NULL, $2, $3, 1, ARRAY['CREATED', 'PENDING'])",
      [g.branch, created.next.createdAt, created.next.id],
    );
    expect(createdNext.items.map((p: Json) => p.id)).toEqual([made[0]]);
    const captured = await read()(
      "ledger.list_payments($1, NULL, NULL, NULL, 100, ARRAY['CAPTURED'])",
      [g.branch],
    );
    expect(captured.items.map((p: Json) => p.id)).toContain(made[1]);
    expect(captured.items.every((p: Json) => p.state === 'CAPTURED')).toBe(true);
    for (const states of ["ARRAY['NOPE']", 'ARRAY[]::text[]', 'ARRAY[NULL]::text[]'])
      expect(
        await failure(
          read()(`ledger.list_payments($1, NULL, NULL, NULL, 10, ${states})`, [g.branch]),
        ),
      ).toEqual({ code: '22023', constraint: 'payments_page' });
    const detail = await read()('ledger.payment_detail($1)', [made[0]]);
    expect(detail).toMatchObject({
      state: 'CREATED',
      holds: [{ amountMinor: 1000, released: false }],
      refunds: [],
      shares: [],
      refundedMinor: 0,
      refundingMinor: 0,
    });
    // Never a secret: no buyer data, no credential, no return code in what staff see.
    expect(Object.keys(detail)).not.toEqual(
      expect.arrayContaining(['buyerSealed', 'returnCode', 'credential', 'redirect']),
    );
    expect(await read()('ledger.payment_detail($1)', [randomUUID()])).toBeNull();
  });

  it('shows the bill: what each round may be paid, what payments hold, every collection', async () => {
    const g = await guest();
    const round = await acceptedRound(w, g, [TEA, BURGER]);
    const p = await start(w, g, 'TABLE', { amount: 10000 });
    await capture(w, p.id, 10000);
    await start(w, g, 'TABLE', { amount: 5000 });
    await staffCall("record_manual_settlement($1, $2, 'CARD_TERMINAL', 3000, 'POS-1', true)", [
      round,
      await roundVersion(w, round),
    ]);
    const detail = await staffCall('visit_detail($1)', [g.visit]);
    expect(detail).toMatchObject({ payableMinor: 12000 });
    const mine = detail.rounds.find((r: Json) => r.id === round);
    expect(mine).toMatchObject({ payableMinor: 12000, heldMinor: 5000, dueMinor: 12000 });
    expect(
      mine.settlements.map((s: Json) => [s.source, s.method, s.amountMinor, s.reference]),
    ).toEqual([
      ['PROVIDER', 'ONLINE', 10000, null],
      ['MANUAL', 'CARD_TERMINAL', 3000, 'POS-1'],
    ]);
    expect(mine.settlement).toMatchObject({ source: 'PROVIDER', paymentId: p.id });
  });

  it('reports a business day: collections by source and method, refunds, what is under way', async () => {
    const g = await guest();
    await acceptedRound(w, g, [TEA, BURGER]);
    const p = await start(w, g, 'TABLE', { amount: 20000 });
    const day = (
      await sql(w, 'SELECT business_day::text AS d FROM ledger.payments WHERE id = $1', [p.id])
    )[0]!.d as string;
    await capture(w, p.id, 20000);
    await start(w, g, 'TABLE', { amount: 5000 });
    const report = await staffCall('ledger.day_report($1, $2::date)', [g.branch, day]);
    expect(report).toMatchObject({ branchId: g.branch, businessDay: day });
    const online = report.settlements.find(
      (s: Json) =>
        s.source === 'PROVIDER' && s.method === 'ONLINE' && s.currency === 'TRY' && !s.afterClose,
    );
    expect(online.amountMinor).toBeGreaterThanOrEqual(20000);
    const tryCap = report.captures.find((c: Json) => c.currency === 'TRY');
    expect(tryCap.amountMinor).toBeGreaterThanOrEqual(20000);
    const tryPending = report.pendingPayments.find((c: Json) => c.currency === 'TRY');
    expect(tryPending.count).toBeGreaterThanOrEqual(1);
    // Since G3 a missing day is the branch's business day now (the screens no longer derive it).
    expect(await staffCall('ledger.day_report($1, NULL)', [g.branch])).toMatchObject({
      businessDay: expect.any(String),
      currentBusinessDay: expect.any(String),
    });
    expect(
      await failure(staffCall('ledger.day_report($1, $2::date)', [g.branch, day], w.as.staff)),
    ).toEqual({
      code: '42501',
    });
  });
});

describe('provider notifications and reconciliation', () => {
  it('are stored by the hooks, verified once by the service and matched to their payment', async () => {
    const g = await guest();
    await acceptedRound(w, g, [TEA]);
    const p = await start(w, g, 'TABLE');
    await open(w, p.id, 'sim-evt-' + p.id.slice(0, 8));
    const row = await paymentRow(w, p.id);
    const body = Buffer.from('{"sealed":true}');
    const digest = (await sql(w, 'SELECT sha256($1::bytea) AS d', [body]))[0]!.d as Buffer;
    expect(
      (
        await w.hooks.query('SELECT ledger.hook_record($1, $2, $3, 1) AS r', [
          row.account_id,
          digest,
          body,
        ])
      ).rows[0].r,
    ).toBe('STORED');
    const claimed = (await w.payments.query('SELECT * FROM ledger.claim_events(100)')).rows.find(
      (e) => Buffer.compare(e.digest, digest) === 0,
    );
    expect(claimed).toMatchObject({ provider: 'SIMULATOR', body_key_version: 1 });
    expect(Buffer.compare(claimed!.body_sealed, body)).toBe(0);
    const mark = (outcome: string, claim: string | null = null) =>
      service(w, "ledger.mark_event($1, $2, NULL, $3, 5000, 'TRY', 'SUCCESS', now(), $4)", [
        claimed!.event_id,
        outcome,
        row.provider_ref,
        claim,
      ]);
    expect(await mark('PROCESSED')).toMatchObject({ result: 'STALE', state: 'RECEIVED' });
    expect(await mark('PROCESSED', claimed!.claim_token)).toMatchObject({
      result: 'PROCESSED',
      paymentId: p.id,
    });
    expect(await mark('PROCESSED')).toMatchObject({ result: 'UNCHANGED' });
    expect(await failure(mark('INVALID'))).toEqual({
      code: '23514',
      constraint: 'payment_events_transition',
    });
    // By order code too.
    expect(
      await service(w, '(SELECT payment_id FROM ledger.find_payment($1, $2))', [
        row.account_id,
        row.order_code,
      ]),
    ).toBe(p.id);
  });

  it('write findings once per difference, with allow-listed details only', async () => {
    const write = (dedupe: string, details: unknown) =>
      service(
        w,
        "ledger.record_finding($1, 'MISSING_LOCAL', $2, NULL, NULL, 'x-1', current_date, $3)",
        [w.accounts.a, dedupe, JSON.stringify(details)],
      );
    const key = 'missing:' + randomUUID();
    expect(await write(key, { theirAmountMinor: 100, theirState: 'SUCCESS' })).toBe(true);
    expect(await write(key, { theirAmountMinor: 100 })).toBe(false);
    for (const details of [{ email: 'a@b.c' }, { at: 'x'.repeat(65) }, { count: { n: 1 } }, ['x']])
      expect(await failure(write('k:' + randomUUID(), details))).toEqual({
        code: '22023',
        constraint: 'reconciliation_findings_details',
      });
    const listed = await staffCall('ledger.list_findings()', [], w.as.manager);
    expect(listed.items.some((f: Json) => f.details.theirState === 'SUCCESS')).toBe(true);
    expect(
      await failure(
        service(w, "ledger.reconcile_window($1, now() - interval '4 days', now())", [w.accounts.a]),
      ),
    ).toEqual({ code: '22023', constraint: 'payments_window' });
  });

  it('lose their raw bodies after 30 days and old credentials after 400, by the cleanup job', async () => {
    const digest = (await sql(w, "SELECT sha256('old body'::bytea) AS d"))[0]!.d as Buffer;
    await w.hooks.query('SELECT ledger.hook_record($1, $2, $3, 1)', [w.accounts.a, digest, digest]);
    // Back-dated as a superuser's repair would, with the triggers off.
    await w.su.query("SET session_replication_role = 'replica'");
    await w.su.query(
      "UPDATE ledger.payment_events SET received_at = now() - interval '31 days' WHERE digest = $1",
      [digest],
    );
    await w.su.query("SET session_replication_role = 'origin'");
    expect(
      (await w.worker.query('SELECT ledger.purge_payment_data(100) AS n')).rows[0].n,
    ).toBeGreaterThanOrEqual(1);
    expect(
      await sql(
        w,
        'SELECT body_sealed, body_purged_at IS NOT NULL AS purged FROM ledger.payment_events WHERE digest = $1',
        [digest],
      ),
    ).toEqual([{ body_sealed: null, purged: true }]);
    // The superuser cannot put the body back: removed is removed.
    expect(
      await failure(
        w.su.query(
          "UPDATE ledger.payment_events SET body_sealed = '\\x01', body_purged_at = NULL WHERE digest = $1",
          [digest],
        ),
      ),
    ).toEqual({ code: '23514', constraint: 'payment_events_immutable' });
    // An account disabled 401 days ago loses its credential; one disabled yesterday keeps it.
    await w.su.query("SET session_replication_role = 'replica'");
    const old = await w.su.query<{ id: string; disabled_at: Date }>(
      `INSERT INTO ledger.payment_accounts (tenant_id, provider, mode, credential, key_version,
         credential_version, fingerprint, disabled_at)
       VALUES ($1, 'SIMULATOR', 'TEST', '\\x01', 1, 1, 'fp-purge-old', now() - interval '401 days'),
              ($1, 'SIMULATOR', 'TEST', '\\x01', 1, 1, 'fp-purge-new', now() - interval '1 day')
       RETURNING id, fingerprint`,
      [w.b.tenantId],
    );
    await w.su.query("SET session_replication_role = 'origin'");
    await w.worker.query('SELECT ledger.purge_payment_data(100)');
    expect(
      await sql(
        w,
        `SELECT fingerprint, credential IS NULL AS purged, credential_purged_at IS NOT NULL AS dated
         FROM ledger.payment_accounts WHERE id = ANY ($1) ORDER BY fingerprint`,
        [old.rows.map((r) => r.id)],
      ),
    ).toEqual([
      { fingerprint: 'fp-purge-new', purged: false, dated: false },
      { fingerprint: 'fp-purge-old', purged: true, dated: true },
    ]);
  });
});

describe('the trail and the screens', () => {
  it('audit payment and refund state changes without secrets, by kind of actor', async () => {
    const g = await guest();
    const round = await prepaidRound(w, g, [TEA]);
    const p = await start(w, g, 'ROUND', { round });
    await service(w, "ledger.record_outcome($1, 'FAILED')", [p.id]);
    const trail = await sql(
      w,
      `SELECT entity, actor_kind, actor_id, after FROM identity.audit_log
       WHERE entity_id = $1 OR entity_id = $2 ORDER BY id`,
      [p.id, round],
    );
    const payment = trail.filter((t) => t.entity === 'payments');
    expect(payment.map((t) => [t.actor_kind, t.actor_id, t.after.state])).toEqual([
      ['SYSTEM', null, 'FAILED'],
    ]);
    const rejected = trail.filter((t) => t.entity === 'rounds' && t.after.state === 'REJECTED');
    expect(rejected.map((t) => [t.actor_kind, t.actor_id, t.after.end_reason_code])).toEqual([
      ['SYSTEM', null, 'PAYMENT_FAILED'],
    ]);
    // The account's credential never reaches the trail.
    const accounts = await sql(
      w,
      "SELECT after FROM identity.audit_log WHERE entity = 'payment_accounts' AND tenant_id = $1",
      [w.a.tenantId],
    );
    expect(accounts.length).toBeGreaterThan(0);
    for (const { after } of accounts) expect(after).not.toHaveProperty('credential');
  });

  it('tell the branch’s screens and the guest’s ETag when a payment changes', async () => {
    const g = await guest();
    await acceptedRound(w, g, [TEA]);
    const token = () => asGuest<string>(w.runtime, g, 'guest_rounds_token($1)', [g.hash]);
    const before = await token();
    const p = await start(w, g, 'TABLE');
    const started = await token();
    expect(started).not.toBe(before);
    await open(w, p.id);
    expect(await token()).not.toBe(started);
    const feed = await sql(
      w,
      'SELECT kind, entity_id FROM branch_feed WHERE entity_id = $1 ORDER BY seq',
      [p.id],
    );
    expect(feed).toEqual([
      { kind: 'PAYMENT', entity_id: p.id },
      { kind: 'PAYMENT', entity_id: p.id },
    ]);
  });

  it('wake the payments service at commit: PAYMENT, REFUND and EVENT', async () => {
    const listener = (await more(w, w.db.payments, 1))[0]!;
    const heard: string[] = [];
    listener.on('notification', (n) => {
      if (n.channel === 'qr_payments') heard.push(n.payload ?? '');
    });
    await listener.query('LISTEN qr_payments');
    const g = await guest();
    await acceptedRound(w, g, [TEA]);
    const p = await start(w, g, 'TABLE');
    await w.hooks.query('SELECT ledger.hook_record($1, $2, $3, 1)', [
      w.accounts.a,
      (await sql(w, 'SELECT sha256(gen_random_uuid()::text::bytea) AS d'))[0]!.d,
      Buffer.from('x'),
    ]);
    // An overpaid capture opens an automatic refund.
    await staffCall("record_manual_settlement($1, $2, 'CASH', 5000, NULL, true)", [
      (await sql(w, 'SELECT round_id FROM ledger.payment_holds WHERE payment_id = $1', [p.id]))[0]!
        .round_id,
      (
        await sql(
          w,
          'SELECT r.version FROM rounds r JOIN ledger.payment_holds h ON h.round_id = r.id WHERE h.payment_id = $1',
          [p.id],
        )
      )[0]!.version,
    ]);
    await capture(w, p.id, 5000);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(new Set(heard)).toEqual(new Set(['PAYMENT', 'EVENT', 'REFUND']));
  });
});
