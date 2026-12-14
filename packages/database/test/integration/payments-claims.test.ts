import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asGuest, op, type Json } from './operations-support.js';
import {
  TEA,
  acceptedRound,
  capture,
  claimOf,
  close,
  freshGuest,
  open,
  paymentRow,
  service,
  sql,
  start,
  violations,
  world,
  type World,
} from './payments-support.js';
import { failure } from './staff-support.js';

/**
 * The claims of the payments service after the independent review of G2a (docs/kararlar.md
 * 59–61, docs/tahsilat.md "Sahiplik, geri çekilme ve sıra"): every write names its claim, an item
 * the service could not finish waits a back-off, an unsent refund goes back unsent, an UNKNOWN
 * refund without a lookup is settled by staff, claims are fair across accounts, one account's
 * notification backlog is capped, an INVALID event loses its body at once, the guest's return
 * page asks for an immediate check, and reconciliation keeps its own progress per account.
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

const guest = () => freshGuest(w);
const staffCall = (call: string, params: unknown[] = [], who = w.as.owner) =>
  op(w.staff, who, call, params);

async function asReplica(sqlText: string, params: unknown[]) {
  await w.su.query("SET session_replication_role = 'replica'");
  try {
    await w.su.query(sqlText, params);
  } finally {
    await w.su.query("SET session_replication_role = 'origin'");
  }
}

const claim = async (what: 'payments' | 'refunds' | 'events', batch = 100) =>
  (await w.payments.query(`SELECT * FROM ledger.claim_${what}($1, 5)`, [batch])).rows as Json[];

/** A captured payment with 1000 unallocated: its automatic refund. */
async function unallocated() {
  const g = await guest();
  await acceptedRound(w, g, [TEA]);
  const p = await start(w, g, 'TABLE');
  await capture(w, p.id, 6000);
  const refund = (
    await sql(
      w,
      "SELECT id FROM ledger.refunds WHERE payment_id = $1 AND reason_code = 'UNALLOCATED'",
      [p.id],
    )
  )[0]!.id as string;
  return { p, refund };
}

const digestOf = (body: Buffer) => createHash('sha256').update(body).digest();
const store = async (account: string, body = randomBytes(24)) =>
  (
    await w.hooks.query<{ r: string | null }>('SELECT ledger.hook_record($1, $2, $3, 1) AS r', [
      account,
      digestOf(body),
      body,
    ])
  ).rows[0]!.r;

describe('claims and their holders (decision 61)', () => {
  it('a deferred payment waits its back-off, doubled each time; the guest’s cancel clears it', async () => {
    const g = await guest();
    await acceptedRound(w, g, [TEA]);
    const p = await start(w, g, 'TABLE');
    const first = (await claim('payments')).find((c) => c.payment_id === p.id)!;
    expect(first).toMatchObject({ action: 'OPEN', lease_ms: 5000 });
    expect(await service(w, "ledger.defer_claim('PAYMENT', $1, $2)", [p.id, randomUUID()])).toBe(
      'STALE',
    );
    expect(
      await service(w, "ledger.defer_claim('PAYMENT', $1, $2)", [p.id, first.claim_token]),
    ).toBe('DEFERRED');
    const waits = async () =>
      (
        await sql(
          w,
          'SELECT round(extract(epoch FROM not_before - now()))::int AS s, deferrals, claim_token FROM ledger.payments WHERE id = $1',
          [p.id],
        )
      )[0]!;
    expect(await waits()).toMatchObject({ s: 10, deferrals: 1, claim_token: null });
    expect((await claim('payments')).map((c) => c.payment_id)).not.toContain(p.id);
    await asReplica(
      "UPDATE ledger.payments SET not_before = now() - interval '1 second' WHERE id = $1",
      [p.id],
    );
    const second = (await claim('payments')).find((c) => c.payment_id === p.id)!;
    // Tried once already: asked about, never opened twice.
    expect(second).toMatchObject({ action: 'ASK' });
    await service(w, "ledger.defer_claim('PAYMENT', $1, $2)", [p.id, second.claim_token]);
    expect(await waits()).toMatchObject({ s: 20, deferrals: 2 });
    // The cap: ten minutes.
    await asReplica('UPDATE ledger.payments SET deferrals = 12 WHERE id = $1', [p.id]);
    expect(await sql(w, 'SELECT extract(epoch FROM ledger.backoff(12))::int AS s')).toEqual([
      { s: 600 },
    ]);
  });

  it('a PENDING payment deferred: the guest’s cancel or check clears the back-off', async () => {
    const g = await guest();
    await acceptedRound(w, g, [TEA]);
    const p = await start(w, g, 'TABLE');
    const held = (await claim('payments')).find((c) => c.payment_id === p.id)!;
    await open(w, p.id, 'chk-' + p.id.slice(0, 8), held.claim_token);
    // Not due: PENDING within its expiry is not asked about.
    expect((await claim('payments')).map((c) => c.payment_id)).not.toContain(p.id);
    const check = () =>
      asGuest<Json>(w.runtime, g, 'ledger.guest_check_payment($1, $2)', [g.hash, p.returnCode]);
    expect(await check()).toMatchObject({ id: p.id, state: 'PENDING' });
    const at = (await paymentRow(w, p.id)).check_requested_at;
    expect(at).not.toBeNull();
    // At most once per 30 seconds.
    await check();
    expect((await paymentRow(w, p.id)).check_requested_at).toEqual(at);
    const asked = (await claim('payments')).find((c) => c.payment_id === p.id)!;
    expect(asked).toMatchObject({ action: 'ASK' });
    // No answer: deferred, and the check request is spent.
    await service(w, "ledger.defer_claim('PAYMENT', $1, $2)", [p.id, asked.claim_token]);
    expect(await paymentRow(w, p.id)).toMatchObject({ check_requested_at: null, deferrals: 1 });
    expect((await claim('payments')).map((c) => c.payment_id)).not.toContain(p.id);
    // The guest gives up: the cancel is handled at once, back-off or not.
    await asGuest(w.runtime, g, 'ledger.guest_cancel_payment($1, $2)', [g.hash, p.id]);
    expect((await claim('payments')).find((c) => c.payment_id === p.id)).toMatchObject({
      action: 'CANCEL',
    });
    // Another guest's return code: nothing.
    const other = await guest();
    expect(
      await asGuest(w.runtime, other, 'ledger.guest_check_payment($1, $2)', [
        other.hash,
        p.returnCode,
      ]),
    ).toBeNull();
  });

  it('a refund never sent goes back REQUESTED with a back-off; a lapsed holder cannot', async () => {
    const { refund } = await unallocated();
    const held = (await claim('refunds')).find((c) => c.refund_id === refund)!;
    expect(held).toMatchObject({ action: 'SEND', state: 'SENDING' });
    expect(await service(w, 'ledger.release_refund($1, $2)', [refund, randomUUID()])).toBe('STALE');
    expect(await service(w, 'ledger.release_refund($1, $2)', [refund, held.claim_token])).toBe(
      'RELEASED',
    );
    const row = (await sql(w, 'SELECT * FROM ledger.refunds WHERE id = $1', [refund]))[0]!;
    expect(row).toMatchObject({
      state: 'REQUESTED',
      sent_at: null,
      claim_token: null,
      deferrals: 1,
    });
    expect((await claim('refunds')).map((c) => c.refund_id)).not.toContain(refund);
    await asReplica(
      "UPDATE ledger.refunds SET not_before = now() - interval '1 second' WHERE id = $1",
      [refund],
    );
    const again = (await claim('refunds')).find((c) => c.refund_id === refund)!;
    expect(again).toMatchObject({ action: 'SEND' });
    // The lease runs out while the send may be under way: UNKNOWN, never released, never re-sent.
    await asReplica(
      "UPDATE ledger.refunds SET claimed_until = now() - interval '1 second' WHERE id = $1",
      [refund],
    );
    expect((await claim('refunds')).find((c) => c.refund_id === refund)).toMatchObject({
      action: 'ASK',
      state: 'UNKNOWN',
    });
    expect(await service(w, 'ledger.release_refund($1, $2)', [refund, again.claim_token])).toBe(
      'STALE',
    );
    // The new holder cannot release an UNKNOWN refund either.
    expect(
      await service(w, 'ledger.release_refund($1, $2)', [
        refund,
        await claimOf(w, 'refunds', refund),
      ]),
    ).toBe('UNCHANGED');
  });

  it('an outcome recorded by a lapsed holder is STALE and changes nothing', async () => {
    const g = await guest();
    await acceptedRound(w, g, [TEA]);
    const p = await start(w, g, 'TABLE');
    const first = (await claim('payments')).find((c) => c.payment_id === p.id)!;
    await asReplica(
      "UPDATE ledger.payments SET claimed_until = now() - interval '1 second' WHERE id = $1",
      [p.id],
    );
    const second = (await claim('payments')).find((c) => c.payment_id === p.id)!;
    expect(second.claim_token).not.toBe(first.claim_token);
    expect(await open(w, p.id, 'late-1', first.claim_token)).toMatchObject({
      result: 'STALE',
      state: 'CREATED',
    });
    expect(
      await service(w, "ledger.record_outcome($1, 'FAILED', claim => $2)", [
        p.id,
        first.claim_token,
      ]),
    ).toMatchObject({ result: 'STALE', state: 'CREATED' });
    expect(await capture(w, p.id, 5000, { claim: second.claim_token })).toMatchObject({
      result: 'CAPTURED',
    });
  });
});

describe('an UNKNOWN refund settled by staff (decision 60)', () => {
  it('by payments.refund only, with a reason, for an UNKNOWN refund, at its version', async () => {
    const { refund } = await unallocated();
    const held = (await claim('refunds')).find((c) => c.refund_id === refund)!;
    expect(
      await service(w, "ledger.complete_refund($1, 'UNKNOWN', NULL, $2)", [
        refund,
        held.claim_token,
      ]),
    ).toMatchObject({ state: 'UNKNOWN' });
    const version = (await sql(w, 'SELECT version FROM ledger.refunds WHERE id = $1', [refund]))[0]!
      .version as number;
    const resolve = (
      outcome: string,
      v = version,
      why = 'panelde iade görülmedi',
      who = w.as.owner,
    ) => staffCall('ledger.resolve_refund($1, $2, $3, $4)', [refund, v, outcome, why], who);
    expect(await failure(resolve('FAILED', version, 'x', w.as.staff))).toEqual({ code: '42501' });
    expect(await failure(resolve('FAILED', version, '  '))).toEqual({
      code: '22023',
      constraint: 'operations_reason_required',
    });
    expect(await failure(resolve('UNKNOWN'))).toEqual({
      code: '22023',
      constraint: 'refunds_outcome',
    });
    expect(await failure(resolve('FAILED', version - 1))).toEqual({
      code: '23514',
      constraint: 'refunds_version',
    });
    const done = await resolve('FAILED', version, 'panelde iade görülmedi', w.as.manager);
    expect(done).toMatchObject({ state: 'FAILED', retryId: expect.any(String) });
    expect(
      (
        await sql(w, 'SELECT resolved_by, resolution_reason FROM ledger.refunds WHERE id = $1', [
          refund,
        ])
      )[0],
    ).toEqual({ resolved_by: expect.any(String), resolution_reason: 'panelde iade görülmedi' });
    // Audited with its actor, the staff member.
    expect(
      await sql(
        w,
        `SELECT actor_kind, after->>'resolution_reason' AS why FROM identity.audit_log
         WHERE entity_id = $1 AND (after->>'state') = 'FAILED'`,
        [refund],
      ),
    ).toEqual([{ actor_kind: 'STAFF', why: 'panelde iade görülmedi' }]);
    // Only an UNKNOWN refund.
    const after = (await sql(w, 'SELECT version FROM ledger.refunds WHERE id = $1', [refund]))[0]!
      .version as number;
    expect(await failure(resolve('SUCCEEDED', after))).toEqual({
      code: '23514',
      constraint: 'refunds_not_unknown',
    });
    // Another tenant sees nothing.
    expect(
      await op(w.staff, w.as.otherOwner, 'ledger.resolve_refund($1, $2, $3, $4)', [
        refund,
        after,
        'FAILED',
        'x',
      ]),
    ).toBeNull();
  });
});

describe('fair claims and capped backlogs (decision 59)', () => {
  it('a flood of one account’s notifications does not delay another account’s', async () => {
    for (let i = 0; i < 40; i++) await store(w.accounts.a);
    const genuine = randomBytes(24);
    expect(await store(w.accounts.b, genuine)).toBe('STORED');
    const claimed = await claim('events', 5);
    expect(claimed.some((c) => Buffer.compare(c.digest, digestOf(genuine)) === 0)).toBe(true);
    expect(new Set(claimed.map((c) => c.account_id))).toEqual(
      new Set([w.accounts.a, w.accounts.b]),
    );
    // Clean up: the flood marked INVALID by its holder, losing its bodies at once.
    for (const c of claimed)
      expect(
        await service(w, "ledger.mark_event($1, 'INVALID', 'SIGNATURE', claim => $2)", [
          c.event_id,
          c.claim_token,
        ]),
      ).toMatchObject({ result: 'INVALID' });
    expect(
      await sql(
        w,
        'SELECT count(*)::int AS n FROM ledger.payment_events WHERE id = ANY ($1) AND (body_sealed IS NOT NULL OR body_purged_at IS NULL)',
        [claimed.map((c) => c.event_id)],
      ),
    ).toEqual([{ n: 0 }]);
    await asReplica(
      "UPDATE ledger.payment_events SET state = 'INVALID', invalid_reason = 'TEST', processed_at = now() WHERE state = 'RECEIVED'",
      [],
    );
  });

  it('an account with 1000 notifications waiting takes no more: FULL, one finding a day', async () => {
    await asReplica(
      `INSERT INTO ledger.payment_events (tenant_id, account_id, digest, body_sealed,
         body_key_version)
       SELECT a.tenant_id, a.id, sha256(('flood-' || g)::bytea), '\\x00', 1
       FROM ledger.payment_accounts a, generate_series(1, 1000) g WHERE a.id = $1`,
      [w.accounts.b],
    );
    expect(await store(w.accounts.b)).toBe('FULL');
    expect(await store(w.accounts.b)).toBe('FULL');
    expect(await store(w.accounts.a)).toBe('STORED');
    expect(
      await sql(
        w,
        "SELECT count(*)::int AS n FROM ledger.reconciliation_findings WHERE account_id = $1 AND kind = 'HOOK_BACKLOG'",
        [w.accounts.b],
      ),
    ).toEqual([{ n: 1 }]);
    // A delivery already stored is still recognised.
    expect(
      (
        await w.hooks.query('SELECT ledger.hook_record($1, $2, $3, 1) AS r', [
          w.accounts.b,
          createHash('sha256').update('flood-1').digest(),
          Buffer.from([0]),
        ])
      ).rows[0].r,
    ).toBe('DUPLICATE');
    const accounts = (await staffCall(
      'ledger.list_payment_accounts()',
      [],
      w.as.otherOwner,
    )) as Json[];
    const account = accounts.find((a) => a.id === w.accounts.b);
    expect(account).toMatchObject({ receivedEvents: 1000, enabled: true });
    await asReplica(
      "UPDATE ledger.payment_events SET state = 'INVALID', invalid_reason = 'TEST', processed_at = now() WHERE state = 'RECEIVED'",
      [],
    );
  });
});

describe('reconciliation progress (MEDIUM 6)', () => {
  it('one UTC day per claim, after its end, leased, catching up at most seven days', async () => {
    const take = async () =>
      (await w.payments.query('SELECT * FROM ledger.claim_reconciliation(100, 5)')).rows as Json[];
    const mine = (rows: Json[]) => rows.find((r) => r.account_id === w.accounts.a);
    const yesterday = (await sql(w, "SELECT ((now() AT TIME ZONE 'UTC')::date - 1) AS d"))[0]!.d;
    // The first day of a new account is yesterday (due once the UTC day is 90 minutes old).
    const hour = new Date().getUTCHours() * 60 + new Date().getUTCMinutes();
    const first = mine(await take());
    if (hour >= 90) expect(first).toMatchObject({ day: yesterday });
    else expect(first).toBeUndefined();
    // Leased: nobody else gets it meanwhile.
    expect(mine(await take())).toBeUndefined();
    if (first) {
      expect(
        await service(w, 'ledger.mark_reconciled($1, $2, $3)', [
          w.accounts.a,
          randomUUID(),
          first.day,
        ]),
      ).toBe('STALE');
      expect(
        await service(w, 'ledger.mark_reconciled($1, $2, $3)', [
          w.accounts.a,
          first.claim_token,
          first.day,
        ]),
      ).toBe('RECONCILED');
      // Nothing more is due today.
      expect(mine(await take())).toBeUndefined();
    }
    // Far behind: it resumes a week ago, day by day.
    await w.su.query(
      `UPDATE ledger.reconciliation_state SET reconciled_through = (now() AT TIME ZONE 'UTC')::date - 30,
         claimed_until = NULL, claim_token = NULL WHERE account_id = $1`,
      [w.accounts.a],
    );
    const behind = mine(await take())!;
    const weekAgo = (await sql(w, "SELECT ((now() AT TIME ZONE 'UTC')::date - 7) AS d"))[0]!.d;
    expect(behind).toMatchObject({ day: weekAgo });
    await service(w, 'ledger.mark_reconciled($1, $2, $3)', [
      w.accounts.a,
      behind.claim_token,
      behind.day,
    ]);
    const next = mine(await take())!;
    expect(new Date(next.day).getTime() - new Date(weekAgo).getTime()).toBe(86_400_000);
  });
});
