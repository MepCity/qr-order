import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Json } from './operations-support.js';
import {
  TEA,
  acceptedRound,
  capture,
  close,
  freshGuest,
  open,
  service,
  sql,
  start,
  violations,
  world,
  type World,
} from './payments-support.js';
import { failure } from './staff-support.js';

/**
 * The late re-ask of sessions we cannot close (0014, docs/tahsilat.md "G4a"): recheck_at is set
 * only for an unpaid end of a payment with a provider reference, by an adapter that says how long
 * its sessions outlive their end; the payment is handed out (RECHECK) only once that time has
 * passed; every outcome clears it (a capture by any path, a definite answer, 24 hours of no
 * answer with one finding); an unknown answer keeps it and waits the usual back-off.
 */

let w: World;
beforeAll(async () => {
  w = await world();
}, 60_000);
afterAll(async () => {
  try {
    if (w) expect(await violations(w)).toEqual([]);
  } finally {
    await close(w);
  }
});

const OUTLIVES = 60_000;

/** A payment of tenant a; `opened`: its session opened (PENDING, with a provider reference). */
async function payment(opened = true): Promise<string> {
  const g = await freshGuest(w);
  await acceptedRound(w, g, [TEA]);
  const p = await start(w, g, 'TABLE');
  if (opened) await open(w, p.id as string, 'ref-' + randomUUID());
  return p.id as string;
}

const outcome = (id: string, what: string, recheck: number | null = OUTLIVES) =>
  service<Json>(
    w,
    'ledger.record_outcome($1, $2, NULL, NULL, NULL, NULL, NULL, NULL, $3::integer)',
    [id, what, recheck],
  );

const row = async (id: string) =>
  (
    await sql(
      w,
      `SELECT state, recheck_at IS NOT NULL AS rechecks, deferrals, version,
         round(extract(epoch FROM recheck_at - now()))::int AS in_seconds,
         round(extract(epoch FROM not_before - now()))::int AS waits
       FROM ledger.payments WHERE id = $1`,
      [id],
    )
  )[0]!;

/** The session's lifetime passed `hours` (and a second) ago. */
const due = (id: string, hours = 0) =>
  w.su.query(
    `UPDATE ledger.payments SET recheck_at = now() - make_interval(hours => $2, secs => 1),
       not_before = NULL WHERE id = $1`,
    [id, hours],
  );

const claimed = async (id: string) =>
  ((await w.payments.query('SELECT * FROM ledger.claim_payments(100, 5)')).rows as Json[]).find(
    (c) => c.payment_id === id,
  );

const end = (id: string, answer: string, claim: unknown) =>
  service<string | null>(w, 'ledger.end_recheck($1, $2, $3)', [id, answer, claim]);

describe('recheck_at (0014)', () => {
  it('is set only for an unpaid end with a reference, by an adapter whose sessions outlive it', async () => {
    const failed = await payment();
    expect(await outcome(failed, 'FAILED')).toMatchObject({ result: 'FAILED' });
    expect(await row(failed)).toMatchObject({ state: 'FAILED', rechecks: true });
    expect((await row(failed)).in_seconds).toBeGreaterThanOrEqual(59);
    const expired = await payment();
    expect(await outcome(expired, 'EXPIRED')).toMatchObject({ result: 'EXPIRED' });
    expect(await row(expired)).toMatchObject({ rechecks: true });
    // Never opened: no reference, nothing the provider could still take.
    const unopened = await payment(false);
    expect(await outcome(unopened, 'FAILED')).toMatchObject({ result: 'FAILED' });
    expect(await row(unopened)).toMatchObject({ state: 'FAILED', rechecks: false });
    // An adapter whose sessions do not outlive their end (the simulator): NULL.
    const plain = await payment();
    expect(await outcome(plain, 'FAILED', null)).toMatchObject({ result: 'FAILED' });
    expect(await row(plain)).toMatchObject({ rechecks: false });
    // A repeated call finds the outcome in place (UNCHANGED) and sets nothing.
    expect(await outcome(plain, 'FAILED')).toMatchObject({ result: 'UNCHANGED' });
    expect(await row(plain)).toMatchObject({ rechecks: false });
    // A capture never asks again.
    const paid = await payment();
    await service(
      w,
      "ledger.record_outcome($1, 'CAPTURED', 5000, 'TRY', NULL, NULL, NULL, NULL, $2::integer)",
      [paid, OUTLIVES],
    );
    expect(await row(paid)).toMatchObject({ state: 'CAPTURED', rechecks: false });
    // The bound: at most a day; and only the payments service.
    expect(await failure(outcome(await payment(), 'FAILED', 86_400_001))).toEqual({
      code: '22023',
      constraint: 'payments_outcome',
    });
    expect(
      await failure(
        w.owner.query(
          'SELECT ledger.record_outcome($1, $2, NULL, NULL, NULL, NULL, NULL, NULL, 1)',
          [failed, 'FAILED'],
        ),
      ),
    ).toMatchObject({ code: '42501' });
    // The rule itself: only an unpaid payment with a reference.
    expect(
      await failure(
        w.su.query('UPDATE ledger.payments SET recheck_at = now() WHERE id = $1', [unopened]),
      ),
    ).toEqual({ code: '23514', constraint: 'payments_recheck' });
  });

  it('is handed out only once it has passed, and cleared by a definite answer', async () => {
    const id = await payment();
    await outcome(id, 'FAILED');
    expect(await claimed(id)).toBeUndefined();
    await due(id);
    const first = (await claimed(id))!;
    expect(first).toMatchObject({ action: 'RECHECK', state: 'FAILED', lease_ms: 5000 });
    expect(first.provider_ref).toMatch(/^ref-/);
    // Held: not handed out twice; a stale holder changes nothing.
    expect(await claimed(id)).toBeUndefined();
    expect(await end(id, 'SETTLED', randomUUID())).toBe('STALE');
    expect(await row(id)).toMatchObject({ rechecks: true });
    // No definite answer: the back-off, recheck_at kept.
    const before = await row(id);
    expect(await end(id, 'UNKNOWN', first.claim_token)).toBe('DEFERRED');
    expect(await row(id)).toMatchObject({
      state: 'FAILED',
      rechecks: true,
      deferrals: (before.deferrals as number) + 1,
      waits: 10,
      version: before.version,
    });
    expect(await claimed(id)).toBeUndefined();
    await due(id);
    const second = (await claimed(id))!;
    expect(second).toMatchObject({ action: 'RECHECK' });
    expect(await end(id, 'SETTLED', second.claim_token)).toBe('CLEARED');
    expect(await row(id)).toMatchObject({ state: 'FAILED', rechecks: false });
    expect(await end(id, 'SETTLED', second.claim_token)).toBe('STALE');
    expect(await claimed(id)).toBeUndefined();
    expect(await failure(end(id, 'MAYBE', second.claim_token))).toMatchObject({ code: '22023' });
  });

  it('after 24 hours without an answer: one finding, and cleared', async () => {
    const id = await payment();
    await outcome(id, 'EXPIRED');
    await due(id, 24);
    const held = (await claimed(id))!;
    expect(await end(id, 'UNKNOWN', held.claim_token)).toBe('UNRESOLVED');
    expect(await row(id)).toMatchObject({ state: 'EXPIRED', rechecks: false });
    const found = await sql(
      w,
      "SELECT kind, details FROM ledger.reconciliation_findings WHERE payment_id = $1 AND kind = 'PROVIDER_RECHECK_UNRESOLVED'",
      [id],
    );
    expect(found).toEqual([
      { kind: 'PROVIDER_RECHECK_UNRESOLVED', details: { ourState: 'EXPIRED' } },
    ]);
  });

  it('is cleared by a capture by any path (the late capture of record_outcome)', async () => {
    const id = await payment();
    await outcome(id, 'FAILED');
    expect(await row(id)).toMatchObject({ rechecks: true });
    // A capture recorded by the event step, say, without the payment's claim.
    expect(await capture(w, id, 5000)).toMatchObject({ result: 'CAPTURED' });
    expect(await row(id)).toMatchObject({ state: 'CAPTURED', rechecks: false });
    // Through the re-ask itself: claimed, then captured under that claim.
    const again = await payment();
    await outcome(again, 'FAILED');
    await due(again);
    const held = (await claimed(again))!;
    expect(await capture(w, again, 5000, { claim: held.claim_token as string })).toMatchObject({
      result: 'CAPTURED',
    });
    expect(await row(again)).toMatchObject({ state: 'CAPTURED', rechecks: false });
    expect(await end(again, 'SETTLED', held.claim_token)).toBe('STALE');
  });

  it('waits while its provider is switched off, reported as BLOCKED', async () => {
    const id = await payment();
    await outcome(id, 'FAILED');
    await due(id);
    await w.owner.query("SELECT ledger.set_platform_switch('payments.simulatorEnabled', false)");
    try {
      const rows = (await w.payments.query('SELECT * FROM ledger.claim_payments(100, 5)'))
        .rows as Json[];
      expect(rows.find((r) => r.payment_id === id)).toBeUndefined();
      expect(rows.some((r) => r.action === 'BLOCKED' && r.account_id === w.accounts.a)).toBe(true);
    } finally {
      await w.owner.query("SELECT ledger.set_platform_switch('payments.simulatorEnabled', true)");
    }
    expect(await claimed(id)).toMatchObject({ action: 'RECHECK' });
  });
});
