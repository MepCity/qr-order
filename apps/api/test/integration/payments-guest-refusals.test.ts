import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { useAdminApi, withPaymentsRole } from './admin-support.js';
import {
  payReturn,
  paymentCount,
  paymentState,
  setupPaymentsTenant,
} from './payments-api-support.js';
import { client } from './support.js';

/**
 * What the guest payment routes refuse (G2b review, finding 1): every refusal with its status and
 * code, and nothing changed by it.
 */
describe('payments API — guest refusals', () => {
  const { api, su } = useAdminApi();
  const g = client(api);

  /** A tenant whose guest at masa1 has one accepted PAY_LATER round and a payment started. */
  const started = async (opts: { minAmountMinor?: number } = {}) => {
    const t = await setupPaymentsTenant(api, su, opts);
    const guest = await g.guest(t.fx.token);
    const order = await g.submit(t.fx.token, guest, await g.cartFor(t.fx.token, 'PAY_LATER'));
    expect(order.status).toBe(201);
    const pay = await g.request(t.fx.token, 'payments', 'POST', guest, {
      scope: 'OWN',
      amountMinor: 10000,
    });
    expect(pay.status).toBe(201);
    return { ...t, guest, order: order.data, pay: pay.data };
  };

  it('hides a payment from another visit and another tenant: 404, nothing changed', async () => {
    const a = await started();
    const b = await setupPaymentsTenant(api, su);
    const otherVisit = await g.guest(a.fx.tokens.masa2!);
    const otherTenant = await g.guest(b.fx.token);
    const before = await paymentState(su, a.pay.id);
    for (const [who, qrToken, guest] of [
      ['other visit', a.fx.tokens.masa2!, otherVisit],
      ['other tenant', b.fx.token, otherTenant],
    ] as const) {
      const read = await g.request(qrToken, `payments/${a.pay.id}`, 'GET', guest);
      expect({ who, status: read.status, body: read.data }).toEqual({
        who,
        status: 404,
        body: { statusCode: 404, message: 'NOT_FOUND' },
      });
      const cancel = await g.request(qrToken, `payments/${a.pay.id}/cancel`, 'POST', guest);
      expect({ who, status: cancel.status, body: cancel.data }).toEqual({
        who,
        status: 404,
        body: { statusCode: 404, message: 'NOT_FOUND' },
      });
      const back = await payReturn(api, a.pay.returnCode, { guest, qrToken });
      expect({ who, status: back.status, body: back.data }).toEqual({
        who,
        status: 404,
        body: { statusCode: 404, message: 'NOT_FOUND' },
      });
      // The QR token of one tenant with the session of another: the session is not found there.
      const crossed = await payReturn(api, a.pay.returnCode, { guest, qrToken: a.fx.token });
      expect({ who, status: crossed.status }).toEqual({ who, status: 401 });
    }
    // The provider's POST carries no session and changes nothing: always the 303 to the storefront.
    const post = await fetch(`${api.origin}/v1/pay/${a.pay.returnCode}`, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + otherTenant, 'X-QR-Token': b.fx.token },
      redirect: 'manual',
    });
    expect(post.status).toBe(303);
    expect(await paymentState(su, a.pay.id)).toEqual(before);
  });

  it('answers the minimal state without a session, the same 404 for unknown and old codes', async () => {
    const a = await started();
    const minimal = await payReturn(api, a.pay.returnCode);
    expect(minimal.status).toBe(200);
    expect(Object.keys(minimal.data).sort()).toEqual(
      ['amountMinor', 'currency', 'expiresAt', 'state', 'version'].sort(),
    );
    expect(minimal.headers.get('cache-control')).toBe('no-store');
    const again = await payReturn(api, a.pay.returnCode, undefined, {
      'If-None-Match': minimal.headers.get('etag') ?? '',
    });
    expect(again.status).toBe(304);
    // An old payment (created more than 24 hours ago) and an unknown code: the same answer.
    const old = await g.request(a.fx.token, 'payments', 'POST', a.guest, {
      scope: 'OWN',
      amountMinor: 5000,
    });
    expect(old.status).toBe(201);
    await su.query('BEGIN');
    try {
      await su.query("SET LOCAL session_replication_role = 'replica'");
      await su.query(
        "UPDATE ledger.payments SET created_at = now() - interval '25 hours' WHERE id = $1",
        [old.data.id],
      );
      await su.query('COMMIT');
    } catch (error) {
      await su.query('ROLLBACK');
      throw error;
    }
    const unknown = Buffer.from(randomUUID() + randomUUID())
      .toString('base64url')
      .slice(0, 43);
    const answers = [];
    for (const code of [old.data.returnCode, unknown]) {
      const r = await payReturn(api, code);
      answers.push({ status: r.status, body: r.data });
    }
    expect(answers).toEqual([
      { status: 404, body: { statusCode: 404, message: 'NOT_FOUND' } },
      { status: 404, body: { statusCode: 404, message: 'NOT_FOUND' } },
    ]);
  });

  it('keeps the redirect only while PENDING, and refuses to cancel a finished payment', async () => {
    const a = await started();
    expect(a.pay.redirect).toBeNull();
    const providerRef = 'sim-' + randomUUID();
    await withPaymentsRole((db) =>
      db.query('SELECT ledger.mark_session_opened($1::uuid, $2, $3::jsonb, NULL)', [
        a.pay.id,
        providerRef,
        JSON.stringify({ url: 'https://sim.invalid/pay/' + a.pay.id }),
      ]),
    );
    const pending = await g.request(a.fx.token, `payments/${a.pay.id}`, 'GET', a.guest);
    expect(pending.data).toMatchObject({
      state: 'PENDING',
      redirect: { url: 'https://sim.invalid/pay/' + a.pay.id },
    });
    await withPaymentsRole((db) =>
      db.query("SELECT ledger.record_outcome($1::uuid, 'CAPTURED', 10000, 'TRY', $2)", [
        a.pay.id,
        providerRef,
      ]),
    );
    const captured = await g.request(a.fx.token, `payments/${a.pay.id}`, 'GET', a.guest);
    expect(captured.data).toMatchObject({ state: 'CAPTURED', redirect: null });
    const before = await paymentState(su, a.pay.id);
    const cancel = await g.request(a.fx.token, `payments/${a.pay.id}/cancel`, 'POST', a.guest);
    expect(cancel.status).toBe(409);
    expect(cancel.data).toEqual({ statusCode: 409, message: 'INVALID_TRANSITION' });
    expect(await paymentState(su, a.pay.id)).toEqual(before);
    // A cancelled payment shows no redirect either.
    const second = await g.request(a.fx.token, 'payments', 'POST', a.guest, {
      scope: 'OWN',
      amountMinor: 5000,
    });
    const cancelled = await g.request(
      a.fx.token,
      `payments/${second.data.id}/cancel`,
      'POST',
      a.guest,
    );
    expect(cancelled.data).toMatchObject({ state: 'CANCELLED', redirect: null });
  });

  it('refuses another amount for a prepaid round: it is paid in full', async () => {
    const t = await setupPaymentsTenant(api, su);
    const guest = await g.guest(t.fx.token);
    const order = await g.submit(t.fx.token, guest, await g.cartFor(t.fx.token, 'ONLINE'));
    expect(order.status).toBe(201);
    const count = await paymentCount(su, t.fx.tenant);
    const partial = await g.request(t.fx.token, 'payments', 'POST', guest, {
      scope: 'ROUND',
      roundId: order.data.id,
      amountMinor: order.data.totalMinor - 100,
    });
    expect(partial.status).toBe(422);
    expect(partial.data).toEqual({ statusCode: 422, message: 'AMOUNT_OUT_OF_RANGE' });
    expect(await paymentCount(su, t.fx.tenant)).toBe(count);
    const full = await g.request(t.fx.token, 'payments', 'POST', guest, {
      scope: 'ROUND',
      roundId: order.data.id,
    });
    expect(full.status).toBe(201);
    expect(full.data).toMatchObject({ amountMinor: order.data.totalMinor, scope: 'ROUND' });
  });

  it('limits payments under way per visit: 429 PAYMENT_LIMIT with Retry-After', async () => {
    const a = await started({ minAmountMinor: 100 });
    for (let i = 0; i < 4; i++) {
      const more = await g.request(a.fx.token, 'payments', 'POST', a.guest, {
        scope: 'OWN',
        amountMinor: 1000,
      });
      expect(more.status).toBe(201);
    }
    const count = await paymentCount(su, a.fx.tenant);
    const limited = await g.request(a.fx.token, 'payments', 'POST', a.guest, {
      scope: 'OWN',
      amountMinor: 1000,
    });
    expect(limited.status).toBe(429);
    expect(limited.data).toEqual({ statusCode: 429, message: 'PAYMENT_LIMIT' });
    expect(limited.headers.get('retry-after')).toBe('60');
    expect(await paymentCount(su, a.fx.tenant)).toBe(count);
  });

  it('refuses when nothing is due or online payment is off (setting, no account)', async () => {
    const due = await setupPaymentsTenant(api, su);
    const idle = await g.guest(due.fx.token);
    const nothing = await g.request(due.fx.token, 'payments', 'POST', idle, { scope: 'OWN' });
    expect(nothing.status).toBe(409);
    expect(nothing.data).toEqual({ statusCode: 409, message: 'NOTHING_DUE' });
    // The provider's platform switch off: payments-e2e-staff.test.ts (its own database).
    for (const opts of [{ online: false }, { account: false }]) {
      const t = await setupPaymentsTenant(api, su, opts);
      const guest = await g.guest(t.fx.token);
      const order = await g.submit(t.fx.token, guest, await g.cartFor(t.fx.token, 'PAY_LATER'));
      expect(order.status).toBe(201);
      const off = await g.request(t.fx.token, 'payments', 'POST', guest, { scope: 'OWN' });
      expect({ opts, status: off.status, body: off.data }).toEqual({
        opts,
        status: 409,
        body: { statusCode: 409, message: 'ONLINE_DISABLED' },
      });
      expect(await paymentCount(su, t.fx.tenant)).toBe(0);
    }
  });

  it('refuses malformed starts: key, scope, buyer data; a reused key with another body', async () => {
    const t = await setupPaymentsTenant(api, su, { buyerFields: ['name', 'email'] });
    const guest = await g.guest(t.fx.token);
    const order = await g.submit(t.fx.token, guest, await g.cartFor(t.fx.token, 'PAY_LATER'));
    expect(order.status).toBe(201);
    const buyer = { name: 'Ada', email: 'ada@example.com' };
    const post = (body: unknown, headers: Record<string, string> = {}) =>
      fetch(`${api.origin}/v1/q/${t.fx.token}/payments`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer ' + guest,
          ...headers,
        },
        body: JSON.stringify(body),
      }).then(async (r) => ({ status: r.status, body: await r.json() }));
    const key = () => ({ 'Idempotency-Key': randomUUID() });
    const cases: [string, unknown, Record<string, string>, number, string][] = [
      ['no key', { scope: 'OWN', buyer, buyerConsent: true }, {}, 400, 'INVALID_REQUEST'],
      [
        'bad key',
        { scope: 'OWN', buyer, buyerConsent: true },
        { 'Idempotency-Key': 'nope' },
        400,
        'INVALID_REQUEST',
      ],
      ['unknown scope', { scope: 'ALL', buyer, buyerConsent: true }, key(), 400, 'INVALID_REQUEST'],
      ['amount 0', { scope: 'OWN', amountMinor: 0 }, key(), 400, 'INVALID_REQUEST'],
      ['fractional amount', { scope: 'OWN', amountMinor: 10.5 }, key(), 400, 'INVALID_REQUEST'],
      [
        'missing required field',
        { scope: 'OWN', buyer: { name: 'Ada' }, buyerConsent: true },
        key(),
        422,
        'BUYER_DATA_REQUIRED',
      ],
      ['no consent', { scope: 'OWN', buyer }, key(), 422, 'BUYER_DATA_REQUIRED'],
      [
        'unexpected field',
        { scope: 'OWN', buyer: { ...buyer, phone: '+90555' }, buyerConsent: true },
        key(),
        400,
        'INVALID_REQUEST',
      ],
      [
        'unknown field',
        { scope: 'OWN', buyer: { ...buyer, nick: 'a' }, buyerConsent: true },
        key(),
        400,
        'INVALID_REQUEST',
      ],
      [
        'over-long name',
        { scope: 'OWN', buyer: { ...buyer, name: 'x'.repeat(101) }, buyerConsent: true },
        key(),
        400,
        'INVALID_REQUEST',
      ],
      [
        'over-long email',
        { scope: 'OWN', buyer: { ...buyer, email: 'a'.repeat(250) + '@x.co' }, buyerConsent: true },
        key(),
        400,
        'INVALID_REQUEST',
      ],
      [
        'sealed blob',
        { scope: 'OWN', buyerSealed: 'AAAA', buyerKeyVersion: 1 },
        key(),
        400,
        'INVALID_REQUEST',
      ],
      [
        'sealed blob, snake case',
        { scope: 'OWN', buyer_sealed: 'AAAA' },
        key(),
        400,
        'INVALID_REQUEST',
      ],
    ];
    for (const [name, body, headers, status, code] of cases) {
      const r = await post(body, headers);
      expect({ name, status: r.status, message: r.body.message }).toEqual({
        name,
        status,
        message: code,
      });
    }
    expect(await paymentCount(su, t.fx.tenant)).toBe(0);
    // One key, two bodies: the second is refused and the first payment stays as it was.
    const reused = randomUUID();
    const first = await post(
      { scope: 'OWN', amountMinor: 10000, buyer, buyerConsent: true },
      { 'Idempotency-Key': reused },
    );
    expect(first.status).toBe(201);
    const other = await post(
      { scope: 'OWN', amountMinor: 9000, buyer, buyerConsent: true },
      { 'Idempotency-Key': reused },
    );
    expect(other).toEqual({
      status: 409,
      body: { statusCode: 409, message: 'REQUEST_KEY_REUSED' },
    });
    expect(await paymentCount(su, t.fx.tenant)).toBe(1);
  });
});
