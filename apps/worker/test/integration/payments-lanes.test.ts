import { randomBytes, randomUUID } from 'node:crypto';
import { credentialFingerprint, parsePublicKey, seal } from '@qr/payments';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EXIT } from '../../src/cli-main.js';
import type { CrashPoint } from '../../src/payments/context.js';
import { paymentsCommand, type ListenClient } from '../../src/payments/main.js';
import { leaks } from './payments-logscan.js';
import {
  complete,
  cycle,
  delivered,
  detail,
  endBackoff,
  events,
  findings,
  guestPayment,
  opened,
  refund,
  refundState,
  rows,
  sessionOf,
  voidRound,
  waitFor,
} from './payments-probe.js';
import { freePort, stack, type Paid, type Stack } from './payments-stack.js';
import {
  guest,
  guestCall,
  prepaidRound,
  staffCall,
  tenant,
  type Tenant,
} from './payments-support.js';

/**
 * Lanes, leases and accounts the service cannot use (decisions 59–61): a junk flood on one
 * account does not delay another's genuine notification; an account without an adapter or a
 * readable credential ends its items once, with one finding; a claim lasts for the calls made
 * under it, and a call it would not cover is not made; a request that never left is given back,
 * never UNKNOWN; an UNKNOWN refund without a lookup waits for staff; reconciliation and LISTEN
 * failures never hold the loop; buyer data go sealed → database → service → provider, and are
 * removed afterwards.
 */
let s: Stack;
beforeAll(async () => {
  s = await stack();
}, 120_000);
afterAll(async () => {
  await s?.close();
}, 60_000);

const hook = (account: string, body: string, signature = 'junk') =>
  fetch(`${s.apiOrigin}/v1/hooks/payments/${account}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-sim-signature': signature },
    body,
  });

const newTenant = async (name: string, requireBuyer = false) =>
  tenant({ owner: s.owner, staff: s.staff }, name, await s.merchant({ requireBuyer }), s.keys);

const count = (event: string, id?: string) =>
  s.logs.filter((l) => l.includes(`"event":"${event}"`) && (!id || l.includes(id))).length;

const calls = (call: string) => s.calls.filter((c) => c === call).length;

/** Refund rows of the simulator for our refund id (what reached the provider). */
const atProvider = (refundId: string) =>
  [...s.sim.state.refunds.values()].filter((r) => r.refundId === refundId).length;

const behaviour = (t: Tenant, delays: { delayMs?: number; listDelayMs?: number }) =>
  s.control(`/control/merchants/${t.merchant.merchantId}/behaviour`, delays, 'PUT');

/** A captured payment of `t` with its round voided, and a refund of part of it. */
async function refundable(t: Tenant, scenario: 'SUCCESS' | 'REFUND_UNKNOWN_THEN_SUCCEEDS') {
  const service = s.service();
  const p = await s.pay(t);
  const session = await opened(s, p, service);
  await complete(s, session, scenario);
  await delivered(s, session);
  await cycle(service);
  await voidRound(s, t, p.round);
  return { p, refundId: (await refund(s, t, p.payment, 2000)).id as string };
}

const payment = async (id: string) =>
  (
    await rows<{
      state: string;
      attempts: number;
      deferrals: number;
      waits: boolean;
      buyer: boolean;
    }>(
      s,
      `SELECT state, attempts, deferrals, not_before > now() AS waits,
         buyer_sealed IS NOT NULL AS buyer FROM ledger.payments WHERE id = $1`,
      [id],
    )
  )[0];

describe('lanes and accounts', { timeout: 90_000 }, () => {
  it("a junk flood on one account does not delay another tenant's genuine notification", async () => {
    const c = await newTenant('pc');
    const p = await s.pay(s.a);
    const session = await opened(s, p, s.service());
    for (let i = 0; i < 60; i++) expect((await hook(c.account, `{"junk":${i}}`)).status).toBe(200);
    await complete(s, session, 'SUCCESS');
    await delivered(s, session);
    // One claim round per step: four lanes, four events; the genuine one is among them.
    await cycle(s.service({ maxRounds: 1, concurrency: 4 }));
    expect((await detail(s, s.a, p.payment)).state).toBe('CAPTURED');
    const junk = await events(s, c.account);
    expect(junk.filter((e) => e.state === 'RECEIVED').length).toBeGreaterThan(50);
  });

  it('an account whose credential cannot be opened: events INVALID, payments FAILED, one finding', async () => {
    const d = await newTenant('pd');
    const p = await s.pay(d);
    expect((await hook(d.account, '{"any":1}')).status).toBe(200);
    // The sealed credential no longer opens (its version is part of what it was sealed under).
    await s.su.query('BEGIN');
    await s.su.query("SET LOCAL session_replication_role = 'replica'");
    await s.su.query(
      'UPDATE ledger.payment_accounts SET credential_version = credential_version + 1 WHERE id = $1',
      [d.account],
    );
    await s.su.query('COMMIT');
    const starts = calls('POST /api/sessions');
    const service = s.service();
    for (let i = 0; i < 3; i++) {
      await cycle(service);
      await endBackoff(s);
    }
    expect((await guestPayment(s, p))?.state).toBe('FAILED');
    expect((await events(s, d.account)).map((e) => [e.state, e.invalid_reason])).toEqual([
      ['INVALID', 'CREDENTIAL'],
    ]);
    const unusable = (await findings(s, d)).filter((f) => f.kind === 'ACCOUNT_UNUSABLE');
    expect(unusable).toHaveLength(1);
    expect(unusable[0]?.details).toMatchObject({ reason: 'CREDENTIAL_UNREADABLE' });
    expect(count('payments_account_unusable', d.account)).toBe(1);
    expect(calls('POST /api/sessions')).toBe(starts);
  });

  it('a provider without an adapter: no hook profile (404), its items end once (decision 59)', async () => {
    await s.owner.query("SELECT ledger.set_platform_switch('payments.iyzicoEnabled', true)");
    try {
      const e = await newTenant('pe');
      const credential = Buffer.from('{"apiKey":"MARKER-IYZICO-KEY-3391"}');
      const publicKey = parsePublicKey(s.keys.publicKey);
      const account = await staffCall<{ id: string }>(
        s.staff,
        e.staffToken,
        'ledger.set_payment_account($1, $2, $3, $4, $5, $6, $7)',
        [
          'IYZICO',
          'TEST',
          seal(publicKey, credential, {
            purpose: 'credential',
            tenantId: e.id,
            provider: 'IYZICO',
            mode: 'TEST',
            credentialVersion: 1,
          }),
          publicKey.version,
          credentialFingerprint(e.id, 'IYZICO', 'TEST', credential),
          1,
          [],
        ],
      );
      expect((await hook(account.id, '{"any":1}')).status).toBe(404);
      // Stored all the same (as an older endpoint might have): the service ends it.
      const hooks = new pg.Client({ connectionString: s.db.url('hooks') });
      await hooks.connect();
      try {
        const body = Buffer.from('{"x":1}');
        expect(
          (
            await hooks.query('SELECT ledger.hook_record($1, $2, $3, $4) AS r', [
              account.id,
              randomBytes(32),
              seal(publicKey, body, { purpose: 'event', accountId: account.id }),
              publicKey.version,
            ])
          ).rows[0]?.r,
        ).toBe('STORED');
      } finally {
        await hooks.end();
      }
      const p = await s.pay({ ...e, account: account.id });
      const service = s.service();
      for (let i = 0; i < 3; i++) {
        await cycle(service);
        await endBackoff(s);
      }
      expect((await guestPayment(s, p))?.state).toBe('FAILED');
      expect((await events(s, account.id)).map((x) => [x.state, x.invalid_reason])).toEqual([
        ['INVALID', 'NO_ADAPTER'],
      ]);
      const unusable = (await findings(s, e)).filter((f) => f.kind === 'ACCOUNT_UNUSABLE');
      expect(unusable.map((f) => (f.details as { reason: string }).reason)).toEqual(['NO_ADAPTER']);
      expect(count('payments_account_unusable', account.id)).toBe(1);
    } finally {
      await s.owner.query("SELECT ledger.set_platform_switch('payments.iyzicoEnabled', false)");
    }
  });

  it('two instances and a slow provider: one start per payment, one refund call per refund', async () => {
    const t = await newTenant('pf');
    // Two captured payments, then a refund of each (none sent before the instances run).
    const captured: Paid[] = [];
    for (let i = 0; i < 2; i++) {
      const p = await s.pay(t);
      const session = await opened(s, p, s.service());
      await complete(s, session, 'SUCCESS');
      await delivered(s, session);
      await cycle(s.service());
      captured.push(p);
    }
    const owed: { refundId: string }[] = [];
    for (const p of captured) {
      await voidRound(s, t, p.round);
      owed.push({ refundId: (await refund(s, t, p.payment, 2000)).id as string });
    }
    const paid: Paid[] = [];
    for (let i = 0; i < 8; i++) paid.push(await s.pay(t));
    const starts = calls('POST /api/sessions');
    const sent = calls('POST /api/refunds');
    await behaviour(t, { delayMs: 700 });
    try {
      const one = s.service({ concurrency: 1, leaseSeconds: 5 });
      const two = s.service({ concurrency: 1, leaseSeconds: 5 });
      // One works through its claims while the other claims whatever is free, again and again.
      let finished = false;
      const first = cycle(one).finally(() => (finished = true));
      while (!finished) {
        await cycle(two);
        await new Promise((done) => setTimeout(done, 20));
      }
      await first;
    } finally {
      await behaviour(t, {});
    }
    for (const p of paid) {
      expect((await guestPayment(s, p))?.state).toBe('PENDING');
      expect(s.sim.state.sessions.get(await sessionOf(s, p))?.starts).toBe(1);
    }
    expect(calls('POST /api/sessions') - starts).toBe(8);
    for (const { refundId } of owed) {
      expect(await refundState(s, refundId)).toBe('SUCCEEDED');
      expect(atProvider(refundId)).toBe(1);
    }
    expect(calls('POST /api/refunds') - sent).toBe(2);
  });

  it('a claim that ran out while queued makes no call: the payment waits, the refund goes back', async () => {
    const t = await newTenant('pg');
    const { refundId } = await refundable(t, 'SUCCESS');
    const p = await s.pay(t);
    let offset = 0;
    const late = new Set<string>([p.payment, refundId]);
    const service = s.service({
      concurrency: 1,
      monotonic: () => performance.now() + offset,
      // The item waited in a queue for longer than its lease (as if every lane had been busy).
      crash: (at: CrashPoint, id: string) => {
        if ((at === 'payment:claimed' || at === 'refund:claimed') && late.delete(id))
          offset += 60_000;
      },
    });
    const starts = calls('POST /api/sessions');
    const sent = calls('POST /api/refunds');
    await cycle(service);
    expect(calls('POST /api/sessions')).toBe(starts);
    expect(calls('POST /api/refunds')).toBe(sent);
    expect(await payment(p.payment)).toMatchObject({ state: 'CREATED', deferrals: 1, waits: true });
    expect(await refundState(s, refundId)).toBe('REQUESTED');
    expect(atProvider(refundId)).toBe(0);
    expect(count('refund_released', refundId)).toBe(1);
    // After the back-off both go ahead, once each.
    await endBackoff(s);
    await cycle(s.service());
    expect((await guestPayment(s, p))?.state).toBe('PENDING');
    expect(await refundState(s, refundId)).toBe('SUCCEEDED');
    expect(atProvider(refundId)).toBe(1);
  });

  it('a request that never left is given back; one that may have arrived is UNKNOWN', async () => {
    const t = await newTenant('ph');
    const { refundId } = await refundable(t, 'SUCCESS');
    const p = await s.pay(t);
    // Nothing listens there: the connection is refused, nothing reached a provider.
    const closed = s.service({ origin: `http://127.0.0.1:${await freePort()}` });
    await cycle(closed);
    expect(await refundState(s, refundId)).toBe('REQUESTED');
    expect(await payment(p.payment)).toMatchObject({ state: 'CREATED', deferrals: 1, waits: true });
    expect(atProvider(refundId)).toBe(0);
    // The provider takes the request and does not answer in time: it may have arrived.
    await s.control(
      `/control/merchants/${t.merchant.merchantId}/fault`,
      { fault: 'TIMEOUT' },
      'PUT',
    );
    try {
      await endBackoff(s);
      const slow = s.service({ timeoutMs: 300 });
      await cycle(slow);
      expect(await refundState(s, refundId)).toBe('UNKNOWN');
    } finally {
      await s.control(`/control/merchants/${t.merchant.merchantId}/fault`, { fault: null }, 'PUT');
    }
    const sent = calls('POST /api/refunds');
    await endBackoff(s);
    await cycle(s.service());
    // Asked about (by our refund id), never sent again.
    expect(calls('POST /api/refunds')).toBe(sent);
    expect(s.calls).toContain('GET /api/refunds/' + refundId);
    expect((await guestPayment(s, p))?.state).toBe('PENDING');
  });

  it('without a refund lookup an UNKNOWN refund waits for staff: one finding, then resolve_refund', async () => {
    const t = await newTenant('pi');
    const { refundId } = await refundable(t, 'REFUND_UNKNOWN_THEN_SUCCEEDS');
    const service = s.service({ refundLookup: false });
    await cycle(service);
    expect(await refundState(s, refundId)).toBe('UNKNOWN');
    for (let i = 0; i < 3; i++) {
      await endBackoff(s);
      await cycle(service);
    }
    expect(await refundState(s, refundId)).toBe('UNKNOWN');
    expect(s.calls).not.toContain('GET /api/refunds/' + refundId);
    expect(atProvider(refundId)).toBe(1);
    const unresolved = (await findings(s, t)).filter(
      (f) => f.kind === 'REFUND_UNRESOLVED' && f.refundId === refundId,
    );
    expect(unresolved).toHaveLength(1);
    expect(count('refund_unresolved', refundId)).toBe(1);
    const version = (
      await rows<{ version: number }>(s, 'SELECT version FROM ledger.refunds WHERE id = $1', [
        refundId,
      ])
    )[0]?.version;
    const resolved = await staffCall<Record<string, unknown>>(
      s.staff,
      t.staffToken,
      'ledger.resolve_refund($1, $2, $3, $4)',
      [refundId, version, 'SUCCEEDED', 'Sağlayıcı panelinde iade görüldü'],
    );
    expect(resolved).toMatchObject({ state: 'SUCCEEDED', resolutionReason: expect.any(String) });
    expect(resolved.resolvedBy).toBeTruthy();
  });

  it('buyer data: sealed for the payment, opened only by the service, removed once used', async () => {
    const t = await newTenant('pj', true);
    // Without the fields the account requires, the guest cannot start.
    await expect(s.pay(t)).rejects.toMatchObject({ constraint: 'payments_buyer_required' });
    const buyer = { name: 'MARKER-NAME-8812', email: 'marker-8812@example.com' };
    const good = await s.pay(t, 1, buyer);
    expect(await payment(good.payment)).toMatchObject({ buyer: true });
    // Sealed for another payment's request key: it does not open here.
    const g = await guest(s.owner, t);
    const round = await prepaidRound(s.runtime, g, 1);
    const publicKey = parsePublicKey(s.keys.publicKey);
    const replayed = await guestCall<{ id: string }>(
      s.runtime,
      g,
      "ledger.guest_start_payment($1, $2, 'ROUND', $3, NULL, $4, $5)",
      [
        g.hash,
        randomUUID(),
        round,
        seal(publicKey, Buffer.from(JSON.stringify(buyer)), {
          purpose: 'buyer',
          tenantId: t.id,
          requestKey: randomUUID(),
        }),
        publicKey.version,
      ],
    );
    // Missing a field the provider requires.
    const partial = await s.pay(t, 1, { name: 'MARKER-NAME-8812' });
    await cycle(s.service());
    expect((await guestPayment(s, good))?.state).toBe('PENDING');
    const session = s.sim.state.sessions.get(await sessionOf(s, good));
    expect(session?.buyerGiven).toBe(true);
    expect(await payment(good.payment)).toMatchObject({ buyer: false });
    for (const id of [replayed?.id ?? '', partial.payment]) {
      expect(await payment(id)).toMatchObject({ state: 'FAILED', buyer: false });
      expect(count('payment_buyer_unreadable', id)).toBe(1);
    }
    expect(leaks(s, { name: buyer.name, email: buyer.email })).toEqual([]);
  });

  it('a slow reconciliation list never delays a payment', async () => {
    await behaviour(s.b, { listDelayMs: 2_500 });
    await s.su.query(
      `INSERT INTO ledger.reconciliation_state (tenant_id, account_id, reconciled_through)
       VALUES ($1, $2, current_date - 3)
       ON CONFLICT (account_id) DO UPDATE SET reconciled_through = current_date - 3`,
      [s.b.id, s.b.account],
    );
    const lines: string[] = [];
    let stop = () => {};
    const stopped = new Promise<void>((done) => (stop = done));
    const running = paymentsCommand({
      env: commandEnv({ QR_PAYMENTS_SWEEP_MS: '600000' }),
      out: (line) => lines.push(line),
      err: (line) => lines.push(line),
      stop: stopped,
    });
    try {
      await waitFor('started', () => Promise.resolve(lines.some((l) => l.includes('started'))));
      await new Promise((done) => setTimeout(done, 300));
      const p = await s.pay(s.a);
      const asked = Date.now();
      await waitFor('opened', async () => (await guestPayment(s, p))?.state === 'PENDING');
      expect(Date.now() - asked).toBeLessThan(1_500);
      const openedAt = lines.length;
      // The reconciliation lane was still waiting for the list meanwhile.
      await waitFor(
        'reconcile',
        () => Promise.resolve(lines.some((l) => l.includes('reconcile_provider_unknown'))),
        15_000,
      );
      expect(
        lines.findIndex((l) => l.includes('reconcile_provider_unknown')),
      ).toBeGreaterThanOrEqual(openedAt);
    } finally {
      stop();
      expect(await running).toBe(EXIT.ok);
      await behaviour(s.b, {});
      s.logs.push(...lines);
    }
  });

  it('LISTEN lost or refused: the connection is opened again, and wakes the loop', async () => {
    const lines: string[] = [];
    let made = 0;
    const broken = (failConnect: boolean): ListenClient => {
      const handlers: { error?: (error: Error) => void } = {};
      return {
        on: (event: string, listener: (error: Error) => void) => {
          if (event === 'error') handlers.error = listener;
          return undefined;
        },
        connect: () =>
          failConnect ? Promise.reject(new Error('refused')) : Promise.resolve(undefined),
        query: () => {
          // Connected, then the connection drops.
          setTimeout(() => handlers.error?.(new Error('lost')), 100);
          return Promise.resolve(undefined);
        },
        end: () => Promise.resolve(),
      };
    };
    let stop = () => {};
    const stopped = new Promise<void>((done) => (stop = done));
    const running = paymentsCommand({
      env: commandEnv({ QR_PAYMENTS_SWEEP_MS: '600000' }),
      out: (line) => lines.push(line),
      err: (line) => lines.push(line),
      stop: stopped,
      listenClient: () => {
        made++;
        if (made === 1) return broken(true);
        if (made === 2) return broken(false);
        return new pg.Client({ connectionString: s.db.url('payments') });
      },
    });
    try {
      await waitFor('listening again', () => Promise.resolve(made >= 3), 10_000);
      await new Promise((done) => setTimeout(done, 300));
      const p = await s.pay(s.b);
      await waitFor('opened', async () => (await guestPayment(s, p))?.state === 'PENDING', 5_000);
      expect(lines.filter((l) => l.includes('payments_listen_failed')).length).toBe(2);
    } finally {
      stop();
      expect(await running).toBe(EXIT.ok);
      s.logs.push(...lines);
    }
  });

  it('logged no credential, signature, body or buyer data anywhere', () => {
    expect(
      leaks(s, {
        name: 'MARKER-NAME-8812',
        email: 'marker-8812@example.com',
        iyzico: 'MARKER-IYZICO-KEY-3391',
      }),
    ).toEqual([]);
  });
});

function commandEnv(extra: Record<string, string> = {}) {
  return {
    QR_MODE: 'local',
    QR_PAYMENTS_DATABASE: s.db.url('payments'),
    QR_PAYMENTS_PRIVATE_KEYS: s.keys.privateKey,
    QR_PAYMENTS_RETURN_BASE: 'http://127.0.0.1:9',
    QR_PAYMENTS_HOOK_BASE: s.apiOrigin,
    QR_SIMULATOR_ORIGIN: s.sim.origin,
    QR_PAYMENTS_LEASE_SECONDS: '10',
    QR_PAYMENTS_HTTP_TIMEOUT_MS: '2000',
    ...extra,
  };
}
