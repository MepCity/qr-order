import { hmacHex } from '@qr/payments/service';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runCleanup } from '../../src/cleanup.js';
import pg from 'pg';
import { leaks } from './payments-logscan.js';
import {
  complete,
  cycle,
  delivered,
  detail,
  events,
  findings,
  guestPayment,
  opened,
  pastGuard,
  rows,
  sessionOf,
} from './payments-probe.js';
import { stack, type Stack } from './payments-stack.js';

/**
 * What arrives at the notification endpoint is untrusted: forged, replayed from another payment,
 * account or tenant, repeated, concurrent. None of it changes the ledger by itself; only what
 * the provider confirms when asked is recorded.
 */
let s: Stack;
beforeAll(async () => {
  s = await stack();
}, 120_000);
afterAll(async () => {
  await s?.close();
}, 60_000);

const hook = (account: string, body: string, signature?: string) =>
  fetch(`${s.apiOrigin}/v1/hooks/payments/${account}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(signature ? { 'x-sim-signature': signature } : {}),
    },
    body,
  });

describe('untrusted notifications', { timeout: 60_000 }, () => {
  it('a forged notification changes nothing, is marked INVALID and counted', async () => {
    const service = s.service({ invalidEventsThreshold: 1 });
    const p = await s.pay(s.a, 1, { name: 'MARKER-BUYER-5531' });
    const session = await opened(s, p, service);
    await complete(s, session, 'FORGED_SIGNATURE');
    await delivered(s, session);
    await cycle(service);
    expect((await guestPayment(s, p))?.state).toBe('PENDING');
    const stored = (await events(s, s.a.account)).at(-1);
    expect(stored).toMatchObject({
      state: 'INVALID',
      invalid_reason: 'BAD_SIGNATURE',
      payment_id: null,
    });
    expect(
      s.logs.some((l) => l.includes('"event":"event_invalid"') && l.includes('"count":1')),
    ).toBe(true);
    expect((await findings(s, s.a)).some((f) => f.kind === 'INVALID_EVENTS')).toBe(true);
  });

  it("a genuine notification replayed to another tenant's account changes nothing", async () => {
    const service = s.service();
    const p = await s.pay(s.a);
    const session = await opened(s, p, service);
    await complete(s, session, 'SUCCESS');
    const [genuine] = await delivered(s, session);
    if (!genuine) throw new Error('no notification');
    const before = (await events(s, s.b.account)).length;
    expect((await hook(s.b.account, genuine.body, genuine.signature)).status).toBe(200);
    await cycle(service);
    const replayed = (await events(s, s.b.account)).slice(before);
    expect(replayed.map((e) => [e.state, e.invalid_reason])).toEqual([
      ['INVALID', 'BAD_SIGNATURE'],
    ]);
    // The genuine copy at its own account was processed; tenant b has no new payment state.
    expect((await detail(s, s.a, p.payment)).state).toBe('CAPTURED');
  });

  it('a notification of one payment cannot settle another (same account)', async () => {
    const service = s.service();
    const paid = await s.pay(s.a);
    const other = await s.pay(s.a);
    const session = await opened(s, paid, service);
    const otherSession = await sessionOf(s, other);
    await complete(s, session, 'SUCCESS');
    const [genuine] = await delivered(s, session);
    if (!genuine) throw new Error('no notification');
    await cycle(service);
    // The same bytes again: stored once (digest), acknowledged anyway.
    expect((await hook(s.a.account, genuine.body, genuine.signature)).status).toBe(200);
    // The body edited to name the other payment: the signature no longer matches.
    const edited = genuine.body.replace(session, otherSession);
    expect((await hook(s.a.account, edited, genuine.signature)).status).toBe(200);
    await cycle(service);
    expect((await guestPayment(s, other))?.state).toBe('PENDING');
    expect((await events(s, s.a.account)).at(-1)).toMatchObject({
      state: 'INVALID',
      invalid_reason: 'BAD_SIGNATURE',
    });
  });

  it('an unknown account is 404 and stores nothing; garbage is stored, then INVALID', async () => {
    const service = s.service();
    expect((await hook('00000000-0000-4000-8000-000000000000', '{}')).status).toBe(404);
    expect((await hook('not-an-account', '{}')).status).toBe(404);
    const before = (await events(s, s.b.account)).length;
    expect((await hook(s.b.account, '\u0000not json', 'abc')).status).toBe(200);
    await cycle(service);
    expect((await events(s, s.b.account)).slice(before).map((e) => e.state)).toEqual(['INVALID']);
  });

  it('duplicate and concurrent notifications, two services at once: one event, one capture', async () => {
    const [one, two] = [s.service(), s.service()];
    const p = await s.pay(s.b);
    const session = await opened(s, p, one);
    await complete(s, session, 'NOTIFY_NEVER');
    // The provider's notification, as the simulator would have signed it, sent ten times at once.
    const body = JSON.stringify({
      reference: session,
      orderCode: (await detail(s, s.b, p.payment)).orderCode,
      state: 'CAPTURED',
      amountMinor: 5000,
      currency: 'TRY',
      capturedAt: new Date().toISOString(),
      merchantId: s.b.merchant.merchantId,
      eventId: 'evt-concurrent',
      occurredAt: new Date().toISOString(),
    });
    const signature = hmacHex(s.b.merchant.secret, body);
    const before = (await events(s, s.b.account)).length;
    const answers = await Promise.all(
      Array.from({ length: 10 }, () => hook(s.b.account, body, signature)),
    );
    expect(answers.map((r) => r.status)).toEqual(Array<number>(10).fill(200));
    expect((await events(s, s.b.account)).length).toBe(before + 1);
    await Promise.all([cycle(one), cycle(two)]);
    const seen = await detail(s, s.b, p.payment);
    expect(seen.state).toBe('CAPTURED');
    expect((await events(s, s.b.account)).at(-1)).toMatchObject({
      state: 'PROCESSED',
      payment_id: p.payment,
    });
    const settled = await rows(
      s,
      'SELECT count(*)::int AS n FROM round_settlements WHERE payment_id = $1',
      [p.payment],
    );
    expect(settled[0]?.n).toBe(1);
  });

  it('a purged notification body is marked INVALID (BODY_PURGED) and changes nothing', async () => {
    const service = s.service();
    const before = (await events(s, s.b.account)).length;
    expect((await hook(s.b.account, '{"old":true}', 'f00')).status).toBe(200);
    const [event] = (await events(s, s.b.account)).slice(before);
    await pastGuard(
      s,
      "UPDATE ledger.payment_events SET received_at = now() - interval '31 days' WHERE id = $1",
      [event?.id],
    );
    const worker = new pg.Client({ connectionString: s.db.url('worker') });
    await worker.connect();
    try {
      expect((await runCleanup(worker)).purgedPaymentData).toBeGreaterThanOrEqual(1);
    } finally {
      await worker.end();
    }
    await cycle(service);
    expect((await events(s, s.b.account)).find((e) => e.id === event?.id)).toMatchObject({
      state: 'INVALID',
      invalid_reason: 'BODY_PURGED',
    });
  });

  it('the hooks role can do nothing but name an account and store a notification', async () => {
    const hooks = new pg.Client({ connectionString: s.db.url('hooks') });
    await hooks.connect();
    try {
      for (const sql of [
        'SELECT * FROM ledger.payments LIMIT 1',
        'SELECT * FROM ledger.payment_events LIMIT 1',
        'SELECT * FROM ledger.payment_accounts LIMIT 1',
        'SELECT * FROM ledger.claim_events(1, 5)',
        'SELECT * FROM ledger.claim_payments(1, 5)',
        "SELECT ledger.mark_event(gen_random_uuid(), 'PROCESSED')",
        "SELECT ledger.record_outcome(gen_random_uuid(), 'FAILED')",
        'SELECT * FROM rounds LIMIT 1',
        'SELECT ledger.purge_payment_data(1)',
        "SELECT ledger.set_platform_switch('payments.simulatorEnabled', false)",
      ])
        await expect(hooks.query(sql), sql).rejects.toMatchObject({ code: '42501' });
      expect(
        (await hooks.query('SELECT ledger.hook_account($1) AS p', [s.a.account])).rows[0]?.p,
      ).toBe('SIMULATOR');
    } finally {
      await hooks.end();
    }
  });

  it('logged no credential, signature, body or buyer data anywhere', () => {
    expect(leaks(s, { buyer: 'MARKER-BUYER-5531' })).toEqual([]);
  });
});
