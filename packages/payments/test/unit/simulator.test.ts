import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { requiredBuyerFields } from '../../src/index.js';
import { SimulatorAdapter, type BoundProvider, type StartInput } from '../../src/service.js';
import { SimulatorRefused, startSimulator, type SimulatorScenario } from '../../src/simulator.js';
import { lab, orderCode, waitFor, type Lab } from './simulator-support.js';

let l: Lab;
beforeAll(async () => {
  l = await lab();
});
afterAll(async () => {
  await l?.close();
});

const input = (overrides: Partial<StartInput> = {}): StartInput => ({
  orderCode: orderCode(),
  amountMinor: 25_000,
  currency: 'TRY',
  returnUrl: 'http://127.0.0.1:9/odeme/abc',
  notifyUrl: l.hookUrl,
  sessionExpiresAt: new Date(Date.now() + 10 * 60_000),
  buyer: {},
  ...overrides,
});

/** Opens a session and completes it with `scenario`; returns the provider and session. */
async function paid(scenario: SimulatorScenario, extra: Record<string, unknown> = {}) {
  const m = await l.merchant();
  const start = input();
  const opened = await m.provider.start(start);
  if (opened.kind !== 'opened') throw new Error('not opened: ' + opened.kind);
  const before = l.received.length;
  const done = await l.control('POST', `/control/sessions/${opened.reference}/complete`, {
    scenario,
    ...extra,
  });
  expect(done.status).toBe(200);
  return {
    m,
    start,
    reference: opened.reference,
    before,
    ref: { orderCode: start.orderCode, reference: opened.reference },
  };
}

const mine = (reference: string) =>
  l.received.filter((e) => e.body.toString().includes(`"reference":"${reference}"`));

describe('simulator adapter', () => {
  it('opens a session on its own host, again the same for the same order code', async () => {
    const m = await l.merchant();
    const start = input();
    const first = await m.provider.start(start);
    const again = await m.provider.start(start);
    expect(first.kind).toBe('opened');
    expect(again).toEqual(first);
    if (first.kind !== 'opened' || first.redirect.kind !== 'url') throw new Error('no url');
    expect(first.redirect.url.startsWith(l.sim.origin + '/pay/')).toBe(true);
    expect(await m.provider.start({ ...start, amountMinor: 1 })).toEqual({
      kind: 'refused',
      code: 'ORDER_CODE_REUSED',
    });
    const page = await fetch(first.redirect.url);
    const html = await page.text();
    expect(html).toContain('Ödemeyi onayla');
    expect(html).toContain('Approve the payment');
    expect(html).not.toMatch(/card ?number|cvv|kart numarası/i);
    expect(page.headers.get('content-security-policy')).toContain("default-src 'none'");
  });

  it('SUCCESS: captured, notified once with a valid signature', async () => {
    const { m, ref, reference } = await paid('SUCCESS');
    const status = await m.provider.fetch(ref);
    expect(status).toMatchObject({
      kind: 'payment',
      state: 'CAPTURED',
      amountMinor: 25_000,
      currency: 'TRY',
    });
    const [event] = await waitFor(() => mine(reference).length === 1 && mine(reference));
    expect(m.provider.verify(event!)).toMatchObject({
      kind: 'valid',
      event: { reference, state: 'CAPTURED', amountMinor: 25_000, currency: 'TRY' },
    });
  });

  it('DECLINED and ABANDONED: failed, and pending until the session ends', async () => {
    const declined = await paid('DECLINED');
    expect(await declined.m.provider.fetch(declined.ref)).toMatchObject({ state: 'FAILED' });
    const abandoned = await paid('ABANDONED');
    expect(await abandoned.m.provider.fetch(abandoned.ref)).toMatchObject({ state: 'PENDING' });
    expect(mine(abandoned.reference)).toHaveLength(0);
    expect(await abandoned.m.provider.cancel(abandoned.ref)).toEqual({ kind: 'cancelled' });
    expect(await abandoned.m.provider.fetch(abandoned.ref)).toMatchObject({ state: 'CANCELLED' });
    const unknown = { orderCode: orderCode(), reference: null };
    expect(await abandoned.m.provider.fetch(unknown)).toEqual({ kind: 'not_found' });
  });

  it('expires an untouched session when its end passes (the simulator clock)', async () => {
    const m = await l.merchant();
    const start = input({ sessionExpiresAt: new Date(l.sim.state.now() + 60_000) });
    await m.provider.start(start);
    await l.control('POST', '/control/clock', { advanceMs: 61_000 });
    expect(await m.provider.fetch({ orderCode: start.orderCode, reference: null })).toMatchObject({
      state: 'EXPIRED',
    });
    expect(await m.provider.cancel({ orderCode: start.orderCode, reference: null })).toMatchObject({
      kind: 'not_cancellable',
      status: { state: 'EXPIRED' },
    });
  });

  it('NOTIFY_DELAYED, NOTIFY_TWICE, NOTIFY_NEVER', async () => {
    const delayed = await paid('NOTIFY_DELAYED', { delayMs: 300 });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(mine(delayed.reference)).toHaveLength(0);
    await waitFor(() => mine(delayed.reference).length === 1);
    const twice = await paid('NOTIFY_TWICE');
    const both = await waitFor(() => mine(twice.reference).length === 2 && mine(twice.reference));
    expect(both[0]!.body.equals(both[1]!.body)).toBe(true);
    expect(both[0]!.headers).toEqual(both[1]!.headers);
    const never = await paid('NOTIFY_NEVER');
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(mine(never.reference)).toHaveLength(0);
    expect(await never.m.provider.fetch(never.ref)).toMatchObject({ state: 'CAPTURED' });
  });

  it('FORGED_SIGNATURE: a capture claim nobody signed; the payment stays unpaid', async () => {
    const { m, ref, reference } = await paid('FORGED_SIGNATURE');
    const [event] = await waitFor(() => mine(reference).length === 1 && mine(reference));
    expect(event!.body.toString()).toContain('"state":"CAPTURED"');
    expect(m.provider.verify(event!)).toEqual({ kind: 'invalid', reason: 'BAD_SIGNATURE' });
    expect(await m.provider.fetch(ref)).toMatchObject({ state: 'PENDING' });
  });

  it("refuses another merchant's genuine notification", async () => {
    const one = await paid('SUCCESS');
    const other = await l.merchant();
    const [event] = await waitFor(() => mine(one.reference).length === 1 && mine(one.reference));
    expect(other.provider.verify(event!)).toEqual({ kind: 'invalid', reason: 'BAD_SIGNATURE' });
    expect(one.m.provider.verify({ headers: {}, body: event!.body })).toEqual({
      kind: 'invalid',
      reason: 'BAD_SIGNATURE',
    });
  });

  it('AMOUNT_MORE, AMOUNT_LESS, CURRENCY_MISMATCH: captured as the provider says', async () => {
    const more = await paid('AMOUNT_MORE');
    expect(await more.m.provider.fetch(more.ref)).toMatchObject({
      amountMinor: 25_100,
      currency: 'TRY',
    });
    const less = await paid('AMOUNT_LESS');
    expect(await less.m.provider.fetch(less.ref)).toMatchObject({ amountMinor: 24_900 });
    const currency = await paid('CURRENCY_MISMATCH');
    expect(await currency.m.provider.fetch(currency.ref)).toMatchObject({
      amountMinor: 25_000,
      currency: 'EUR',
    });
  });

  it('CAPTURE_AFTER_EXPIRY: a session that ended unpaid is captured after all', async () => {
    const m = await l.merchant();
    const start = input({ sessionExpiresAt: new Date(l.sim.state.now() + 60_000) });
    const opened = await m.provider.start(start);
    if (opened.kind !== 'opened') throw new Error('not opened');
    await l.control('POST', '/control/clock', { advanceMs: 61_000 });
    const ref = { orderCode: start.orderCode, reference: opened.reference };
    expect(await m.provider.fetch(ref)).toMatchObject({ state: 'EXPIRED' });
    const success = await l.control('POST', `/control/sessions/${opened.reference}/complete`, {
      scenario: 'SUCCESS',
    });
    expect(success.status).toBe(409);
    await l.control('POST', `/control/sessions/${opened.reference}/complete`, {
      scenario: 'CAPTURE_AFTER_EXPIRY',
    });
    expect(await m.provider.fetch(ref)).toMatchObject({ state: 'CAPTURED' });
  });

  const refund = (
    p: BoundProvider,
    ref: { orderCode: string; reference: string },
    refundId: string,
    amountMinor = 1000,
  ) => p.refund({ payment: ref, refundId, amountMinor, currency: 'TRY' });

  it('refunds: success, definite failure, and more than captured', async () => {
    const ok = await paid('SUCCESS');
    const id = randomUUID();
    const done = await refund(ok.m.provider, ok.ref, id);
    expect(done).toMatchObject({ kind: 'succeeded' });
    // The same refund id again is the same refund (never a second one).
    expect(await refund(ok.m.provider, ok.ref, id)).toEqual(done);
    expect(
      await ok.m.provider.fetchRefund({ refundId: id, reference: null, payment: ok.ref }),
    ).toMatchObject({
      kind: 'succeeded',
    });
    expect(await refund(ok.m.provider, ok.ref, randomUUID(), 25_000)).toMatchObject({
      kind: 'failed',
    });
    const fails = await paid('REFUND_FAILS');
    expect(await refund(fails.m.provider, fails.ref, randomUUID())).toMatchObject({
      kind: 'failed',
    });
  });

  it('REFUND_UNKNOWN_THEN_SUCCEEDS and …_THEN_NOT_FOUND: the answer is lost, asking tells', async () => {
    const lost = await paid('REFUND_UNKNOWN_THEN_SUCCEEDS');
    const id = randomUUID();
    expect(await refund(lost.m.provider, lost.ref, id)).toEqual({
      kind: 'unknown',
      reason: 'unavailable',
    });
    expect(
      await lost.m.provider.fetchRefund({ refundId: id, reference: null, payment: lost.ref }),
    ).toMatchObject({
      kind: 'succeeded',
    });
    const never = await paid('REFUND_UNKNOWN_THEN_NOT_FOUND');
    const other = randomUUID();
    expect(await refund(never.m.provider, never.ref, other)).toMatchObject({ kind: 'unknown' });
    expect(
      await never.m.provider.fetchRefund({ refundId: other, reference: null, payment: never.ref }),
    ).toEqual({
      kind: 'not_found',
    });
  });

  it('a merchant that requires the buyer: refused without name and e-mail, never logged', async () => {
    const m = await l.merchant({ requireBuyer: true });
    // The admin API (main entry) and the adapter read the same fields from the credential.
    expect(l.adapter.requiredBuyerFields(m.credential)).toEqual(['name', 'email']);
    expect(requiredBuyerFields('SIMULATOR', m.credential, 'TEST')).toEqual(['name', 'email']);
    expect(requiredBuyerFields('IYZICO', m.credential, 'TEST')).toBeNull();
    expect(
      l.adapter.requiredBuyerFields(
        Buffer.from(JSON.stringify({ merchantId: m.merchantId, secret: m.secret })),
      ),
    ).toEqual([]);
    expect(
      l.adapter.bind(
        Buffer.from(
          JSON.stringify({ merchantId: m.merchantId, secret: m.secret, buyerFields: ['password'] }),
        ),
        'x',
      ),
    ).toBeNull();
    // A credential that drops the requirement: the simulator still refuses (its merchant's rule).
    const lax = l.adapter.bind(
      Buffer.from(JSON.stringify({ merchantId: m.merchantId, secret: m.secret })),
      'lax',
    )!;
    expect(await lax.start(input({ buyer: { name: 'A', email: 'a@example.test' } }))).toEqual({
      kind: 'refused',
      code: 'BUYER_REQUIRED',
    });
    expect(await m.provider.start(input())).toEqual({ kind: 'refused', code: 'BUYER_REQUIRED' });
    expect(await m.provider.start(input({ buyer: { name: 'Ayşe' } }))).toEqual({
      kind: 'refused',
      code: 'BUYER_REQUIRED',
    });
    const opened = await m.provider.start(
      input({ buyer: { name: 'Ayşe Yılmaz', email: 'ayse-buyer@example.test', phone: '555' } }),
    );
    if (opened.kind !== 'opened') throw new Error('not opened: ' + opened.kind);
    const session = await l.control<{ buyerGiven: boolean }>(
      'GET',
      '/control/sessions/' + opened.reference,
    );
    expect(session.data.buyerGiven).toBe(true);
    expect(l.logs.join('\n')).not.toContain('ayse-buyer@example.test');
    expect(l.logs.join('\n')).not.toContain('Yılmaz');
  });

  it('a request that never left is not_sent; one that may have arrived is unknown', async () => {
    const m = await l.merchant();
    // An open breaker: nothing is sent.
    const breaking = new SimulatorAdapter({
      origin: l.sim.origin,
      http: { timeoutMs: 300, safeRetries: 0, breaker: { failureThreshold: 1, openMs: 60_000 } },
    }).bind(Buffer.from(JSON.stringify({ merchantId: m.merchantId, secret: m.secret })), 'b1')!;
    await l.control('PUT', `/control/merchants/${m.merchantId}/fault`, { fault: 'ERROR' });
    expect(await breaking.fetch({ orderCode: orderCode(), reference: null })).toMatchObject({
      kind: 'unknown',
    });
    const refund = {
      payment: { orderCode: orderCode(), reference: null },
      refundId: randomUUID(),
      amountMinor: 100,
      currency: 'TRY',
    };
    expect(await breaking.refund(refund)).toEqual({ kind: 'not_sent', reason: 'breaker_open' });
    expect(await breaking.start(input())).toEqual({ kind: 'not_sent', reason: 'breaker_open' });
    await l.control('PUT', `/control/merchants/${m.merchantId}/fault`, { fault: null });
    // A timeout: it may have arrived.
    await l.control('PUT', `/control/merchants/${m.merchantId}/behaviour`, { delayMs: 1_000 });
    expect(await m.provider.refund(refund)).toEqual({ kind: 'unknown', reason: 'timeout' });
    await l.control('PUT', `/control/merchants/${m.merchantId}/behaviour`, { delayMs: 0 });
    expect(m.provider.worstCaseMs('write')).toBe(400);
  });

  it('answers the control API only with the run’s token', async () => {
    for (const headers of [{}, { 'x-sim-control': 'x'.repeat(43) }]) {
      const response = await fetch(l.sim.origin + '/control/merchants', {
        method: 'POST',
        headers,
      });
      expect(response.status).toBe(403);
    }
    await expect(startSimulator({ mode: 'local', controlToken: 'short' })).rejects.toBeInstanceOf(
      SimulatorRefused,
    );
  });

  it('provider down: timeouts and 503 are unknown, never a failure', async () => {
    const m = await l.merchant();
    await l.control('PUT', `/control/merchants/${m.merchantId}/fault`, { fault: 'TIMEOUT' });
    const started = Date.now();
    expect(await m.provider.start(input())).toEqual({ kind: 'unknown', reason: 'timeout' });
    expect(Date.now() - started).toBeLessThan(1_500);
    await l.control('PUT', `/control/merchants/${m.merchantId}/fault`, { fault: 'ERROR' });
    expect(await m.provider.fetch({ orderCode: orderCode(), reference: null })).toEqual({
      kind: 'unknown',
      reason: 'unavailable',
    });
    await l.control('PUT', `/control/merchants/${m.merchantId}/fault`, { fault: null });
    expect((await m.provider.start(input())).kind).toBe('opened');
  });

  it('lists the transactions of a window', async () => {
    const { m, reference } = await paid('SUCCESS');
    const now = Date.now();
    const list = await m.provider.list({
      from: new Date(now - 3_600_000),
      to: new Date(now + 3_600_000),
    });
    expect(
      list.kind === 'list' && list.items.map((i) => i.kind === 'payment' && i.reference),
    ).toEqual([reference]);
  });

  it('refuses unsigned requests and credentials it did not issue', async () => {
    const response = await fetch(l.sim.origin + '/api/payments/X', { method: 'GET' });
    expect(response.status).toBe(401);
    expect(l.adapter.bind(Buffer.from('{"merchantId":"x","secret":"y"}'), 'a')).toBeNull();
    expect(l.adapter.bind(Buffer.from('not json'), 'a')).toBeNull();
    const forged = l.adapter.bind(
      Buffer.from(JSON.stringify({ merchantId: 'sim_AAAAAAAAAAAAAAAA', secret: 'x'.repeat(43) })),
      'b',
    );
    expect(await forged!.fetch({ orderCode: orderCode(), reference: null })).toMatchObject({
      kind: 'unknown',
    });
  });

  it('never logs secrets, signatures or bodies', () => {
    const text = l.logs.join('\n');
    for (const n of l.sim.notifier.sent) {
      expect(text).not.toContain(n.signature);
      expect(text).not.toContain(n.body);
    }
    for (const m of l.sim.state.merchants.values()) expect(text).not.toContain(m.secret);
    expect(text).not.toContain('/odeme/');
  });

  it('starts only in local mode, on a loopback origin', async () => {
    await expect(startSimulator({ mode: 'production' })).rejects.toBeInstanceOf(SimulatorRefused);
    await expect(startSimulator({ mode: undefined })).rejects.toBeInstanceOf(SimulatorRefused);
    await expect(
      startSimulator({ mode: 'local', publicOrigin: 'https://sim.example.com' }),
    ).rejects.toBeInstanceOf(SimulatorRefused);
  });
});
