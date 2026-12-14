import { randomUUID } from 'node:crypto';
import { OPERATION_LIMITS } from '@qr/domain';
import { describe, expect, it } from 'vitest';
import { adminCall, useAdminApi, withPaymentsRole } from './admin-support.js';
import { setupPaymentsTenant, type PaymentsTenant } from './payments-api-support.js';
import { client, owned } from './support.js';

/**
 * What the staff payment routes refuse (G2b review, finding 2): preconditions, bodies and queries,
 * and concurrent repeats of one request. Who may call each route at all (every role, no session,
 * no tenant, another tenant): admin-security-matrix.test.ts, generated from admin-route-matrix.ts.
 */
describe('payments API — staff refusals', () => {
  const { api, su } = useAdminApi();
  const g = client(api);

  /** A captured payment whose round's item was voided afterwards: a refund is owed. */
  const owed = async (t: PaymentsTenant) => {
    const guest = await g.guest(t.fx.token);
    const order = await g.submit(t.fx.token, guest, await g.cartFor(t.fx.token, 'PAY_LATER'));
    expect(order.status).toBe(201);
    const pay = await g.request(t.fx.token, 'payments', 'POST', guest, {
      scope: 'ROUND',
      roundId: order.data.id,
    });
    expect(pay.status).toBe(201);
    await withPaymentsRole((db) =>
      db.query("SELECT ledger.record_outcome($1::uuid, 'CAPTURED', $2::bigint, 'TRY', $3)", [
        pay.data.id,
        String(order.data.totalMinor),
        'ref-' + randomUUID(),
      ]),
    );
    const ticket = await owned(api, t.fx.tenant, 'SELECT id FROM tickets WHERE round_id = $1', [
      order.data.id,
    ]);
    const voided = await adminCall(api, 'POST', `tickets/${ticket.rows[0].id}/items/1/void`, {
      cookie: t.managerCookie,
      headers: { 'If-Match': '"1"' },
      body: { reason: 'Guest sent it back' },
    });
    expect(voided.status).toBe(200);
    const detail = await adminCall(api, 'GET', `payments/${pay.data.id}`, {
      cookie: t.managerCookie,
    });
    return {
      paymentId: pay.data.id as string,
      paymentVersion: detail.data.version as number,
      roundId: order.data.id as string,
      roundVersion: await roundVersion(t, order.data.id),
      amountMinor: order.data.totalMinor as number,
    };
  };
  const roundVersion = async (t: PaymentsTenant, round: string) =>
    (await owned(api, t.fx.tenant, 'SELECT version FROM rounds WHERE id = $1', [round])).rows[0]
      .version as number;
  const refunds = async (t: PaymentsTenant) =>
    (
      await su.query<{ id: string; resolved: boolean }>(
        `SELECT id, resolved_by IS NOT NULL AS resolved FROM ledger.refunds
          WHERE tenant_id = $1 ORDER BY id`,
        [t.fx.tenant],
      )
    ).rows;
  const paymentVersion = async (id: string) =>
    (await su.query<{ version: number }>('SELECT version FROM ledger.payments WHERE id = $1', [id]))
      .rows[0]!.version;

  it('requires If-Match on refunds, manual refunds and resolutions: 428 without, 412 stale', async () => {
    const t = await setupPaymentsTenant(api, su);
    const o = await owed(t);
    const refund = { amountMinor: 1000, reason: 'Cold' };
    const manual = { method: 'CASH', amountMinor: 1000, reason: 'Cold' };
    const writes: [string, string, unknown, number][] = [
      ['refund', `payments/${o.paymentId}/refunds`, refund, o.paymentVersion],
      ['manual refund', `rounds/${o.roundId}/manual-refund`, manual, o.roundVersion],
    ];
    for (const [name, path, body, version] of writes) {
      const missing = await adminCall(api, 'POST', path, {
        cookie: t.managerCookie,
        headers: { 'Idempotency-Key': randomUUID() },
        body,
      });
      expect({ name, status: missing.status, body: missing.data }).toEqual({
        name,
        status: 428,
        body: { statusCode: 428, message: 'PRECONDITION_REQUIRED' },
      });
      const stale = await adminCall(api, 'POST', path, {
        cookie: t.managerCookie,
        headers: { 'If-Match': `"${version + 5}"`, 'Idempotency-Key': randomUUID() },
        body,
      });
      expect({ name, status: stale.status, body: stale.data }).toEqual({
        name,
        status: 412,
        body: { statusCode: 412, message: 'VERSION_MISMATCH' },
      });
    }
    // Idempotency-Key is mandatory on both: 400 without it (or malformed), nothing written.
    for (const [name, path, body, version] of writes)
      for (const key of [undefined, 'not-a-uuid']) {
        const r = await adminCall(api, 'POST', path, {
          cookie: t.managerCookie,
          headers: {
            'If-Match': `"${version}"`,
            ...(key === undefined ? {} : { 'Idempotency-Key': key }),
          },
          body,
        });
        expect({ name, key, status: r.status, body: r.data }).toEqual({
          name,
          key,
          status: 400,
          body: expect.objectContaining({
            message: 'INVALID_REQUEST',
            details: {
              fields: [
                {
                  field: 'Idempotency-Key',
                  reason: key === undefined ? 'required' : 'must be a UUID',
                },
              ],
            },
          }),
        });
      }
    expect(await refunds(t)).toEqual([]);
    expect(await paymentVersion(o.paymentId)).toBe(o.paymentVersion);
    expect(await roundVersion(t, o.roundId)).toBe(o.roundVersion);
    // Resolution of a refund (still REQUESTED): the version is checked before its state.
    const made = await adminCall(api, 'POST', `payments/${o.paymentId}/refunds`, {
      cookie: t.managerCookie,
      headers: { 'If-Match': `"${o.paymentVersion}"`, 'Idempotency-Key': randomUUID() },
      body: refund,
    });
    expect(made.status).toBe(201);
    const resolve = { outcome: 'SUCCEEDED', reason: 'Seen on the provider panel' };
    const noMatch = await adminCall(api, 'POST', `refunds/${made.data.id}/resolve`, {
      cookie: t.managerCookie,
      body: resolve,
    });
    expect(noMatch.status).toBe(428);
    const staleResolve = await adminCall(api, 'POST', `refunds/${made.data.id}/resolve`, {
      cookie: t.managerCookie,
      headers: { 'If-Match': `"${made.data.version + 1}"` },
      body: resolve,
    });
    expect(staleResolve.status).toBe(412);
    // (Its state is left out: the payments role of a parallel test file may claim it.)
    expect(await refunds(t)).toEqual([{ id: made.data.id, resolved: false }]);
  });

  it('validates refund, manual refund and resolution bodies before anything is written', async () => {
    const t = await setupPaymentsTenant(api, su);
    const o = await owed(t);
    const tooLong = 'x'.repeat(OPERATION_LIMITS.reasonMaxLength + 1);
    const amounts = [0, -100, 10.5, Number.MAX_SAFE_INTEGER + 1, '1000', null];
    const cases: [string, string, number, unknown][] = [
      ...amounts.map((amountMinor): [string, string, number, unknown] => [
        `refund amount ${String(amountMinor)}`,
        `payments/${o.paymentId}/refunds`,
        o.paymentVersion,
        { amountMinor, reason: 'Cold' },
      ]),
      ...amounts.map((amountMinor): [string, string, number, unknown] => [
        `manual amount ${String(amountMinor)}`,
        `rounds/${o.roundId}/manual-refund`,
        o.roundVersion,
        { method: 'CASH', amountMinor, reason: 'Cold' },
      ]),
      ...['', '   ', tooLong].map((reason): [string, string, number, unknown] => [
        `refund reason ${reason.length}`,
        `payments/${o.paymentId}/refunds`,
        o.paymentVersion,
        { amountMinor: 1000, reason },
      ]),
      [
        'refund without reason',
        `payments/${o.paymentId}/refunds`,
        o.paymentVersion,
        { amountMinor: 1000 },
      ],
      [
        'refund extra field',
        `payments/${o.paymentId}/refunds`,
        o.paymentVersion,
        { amountMinor: 1000, reason: 'x', currency: 'TRY' },
      ],
      [
        'manual method ONLINE',
        `rounds/${o.roundId}/manual-refund`,
        o.roundVersion,
        { method: 'ONLINE', amountMinor: 1000, reason: 'Cold' },
      ],
      [
        'manual reference too long',
        `rounds/${o.roundId}/manual-refund`,
        o.roundVersion,
        { method: 'CASH', amountMinor: 1000, reason: 'Cold', reference: 'r'.repeat(65) },
      ],
      [
        'manual reason too long',
        `rounds/${o.roundId}/manual-refund`,
        o.roundVersion,
        { method: 'CASH', amountMinor: 1000, reason: tooLong },
      ],
    ];
    for (const [name, path, version, body] of cases) {
      const r = await adminCall(api, 'POST', path, {
        cookie: t.managerCookie,
        headers: { 'If-Match': `"${version}"`, 'Idempotency-Key': randomUUID() },
        body,
      });
      expect({ name, status: r.status }).toEqual({ name, status: 400 });
    }
    // Above what is owed: the database refuses it (422), still nothing written.
    const above = await adminCall(api, 'POST', `payments/${o.paymentId}/refunds`, {
      cookie: t.managerCookie,
      headers: { 'If-Match': `"${o.paymentVersion}"`, 'Idempotency-Key': randomUUID() },
      body: { amountMinor: o.amountMinor + 1, reason: 'Too much' },
    });
    expect(above.status).toBe(422);
    expect(above.data).toEqual({ statusCode: 422, message: 'AMOUNT_OUT_OF_RANGE' });
    expect(await refunds(t)).toEqual([]);
    const resolveCases: [string, unknown][] = [
      ['unknown outcome', { outcome: 'MAYBE', reason: 'x' }],
      ['UNKNOWN outcome', { outcome: 'UNKNOWN', reason: 'x' }],
      ['empty reason', { outcome: 'FAILED', reason: '' }],
      ['long reason', { outcome: 'FAILED', reason: tooLong }],
      ['no reason', { outcome: 'FAILED' }],
    ];
    for (const [name, body] of resolveCases) {
      const r = await adminCall(api, 'POST', `refunds/${randomUUID()}/resolve`, {
        cookie: t.managerCookie,
        headers: { 'If-Match': '"1"' },
        body,
      });
      expect({ name, status: r.status }).toEqual({ name, status: 400 });
    }
  });

  it('validates list queries: limit, day, cursor, state, locale', async () => {
    const t = await setupPaymentsTenant(api, su);
    const branch = `branches/${t.fx.branchId}`;
    const bad = [
      `${branch}/payments?limit=0`,
      `${branch}/payments?limit=101`,
      `${branch}/payments?limit=1.5`,
      `${branch}/payments?day=2026-02-30`,
      `${branch}/payments?day=14.12.2026`,
      `${branch}/payments?cursor=bad`,
      `${branch}/payments?cursor=${Buffer.from('{"v":1}').toString('base64url')}`,
      `${branch}/payments?state=DONE`,
      `${branch}/payments?state=captured`,
      `${branch}/payments?state=CAPTURED,`,
      `${branch}/payments?other=1`,
      `${branch}/refunds?limit=101`,
      `${branch}/refunds?cursor=bad`,
      `${branch}/refunds?state=CAPTURED`,
      `findings?limit=101`,
      `findings?cursor=bad`,
      `findings?paymentId=nope`,
      `findings?branchId=nope`,
      `findings?day=2026-02-30`,
      // The account section takes no other filter, and only `account`.
      `findings?level=branch`,
      `findings?level=account&branchId=${t.fx.branchId}`,
      `findings?level=account&day=2026-12-14`,
      `findings?level=account&paymentId=${randomUUID()}`,
      `${branch}/payments?visitId=nope`,
      // Since G3 a day-report without a day is today's (payments-screens.test.ts), not a 400.
      `${branch}/day-report?day=`,
      `${branch}/day-report?day=2026-13-01`,
      `${branch}/day-report?day=2026-12-14&locale=de`,
    ];
    for (const path of bad) {
      const r = await adminCall(api, 'GET', path, { cookie: t.managerCookie });
      expect({ path, status: r.status }).toEqual({ path, status: 400 });
    }
  });

  it('filters payments by state, with a cursor that stays inside the filter', async () => {
    const t = await setupPaymentsTenant(api, su, { minAmountMinor: 100 });
    const guest = await g.guest(t.fx.token);
    const order = await g.submit(t.fx.token, guest, await g.cartFor(t.fx.token, 'PAY_LATER'));
    expect(order.status).toBe(201);
    const made: string[] = [];
    for (let i = 0; i < 4; i++) {
      const p = await g.request(t.fx.token, 'payments', 'POST', guest, {
        scope: 'OWN',
        amountMinor: 1000,
      });
      expect(p.status).toBe(201);
      made.push(p.data.id);
    }
    // Two captured (the first and the third), two still CREATED.
    for (const id of [made[0]!, made[2]!])
      await withPaymentsRole((db) =>
        db.query("SELECT ledger.record_outcome($1::uuid, 'CAPTURED', 1000, 'TRY', $2)", [
          id,
          'ref-' + randomUUID(),
        ]),
      );
    const list = (query: string) =>
      adminCall(api, 'GET', `branches/${t.fx.branchId}/payments?${query}`, {
        cookie: t.managerCookie,
      });
    const first = await list('state=CAPTURED&limit=1');
    expect(first.status).toBe(200);
    expect(first.data.items.map((p: { id: string }) => p.id)).toEqual([made[2]]);
    const second = await list(
      `state=CAPTURED&limit=1&cursor=${encodeURIComponent(first.data.nextCursor)}`,
    );
    expect(second.data.items.map((p: { id: string }) => p.id)).toEqual([made[0]]);
    expect(second.data.nextCursor).toBeNull();
    const open = await list('state=CREATED&state=PENDING');
    expect(open.data.items.map((p: { id: string }) => p.id)).toEqual([made[3], made[1]]);
    const both = await list('state=CREATED,CAPTURED');
    expect(both.data.items).toHaveLength(4);
  });

  it('answers concurrent repeats of one refund request once: replay or IN_PROGRESS', async () => {
    const t = await setupPaymentsTenant(api, su);
    const o = await owed(t);
    for (const [path, version, body] of [
      [`payments/${o.paymentId}/refunds`, o.paymentVersion, { amountMinor: 1000, reason: 'Cold' }],
      [
        `rounds/${o.roundId}/manual-refund`,
        o.roundVersion,
        { method: 'CASH', amountMinor: 500, reason: 'Cold' },
      ],
    ] as const) {
      const key = randomUUID();
      const call = () =>
        adminCall(api, 'POST', path, {
          cookie: t.managerCookie,
          headers: { 'If-Match': `"${version}"`, 'Idempotency-Key': key },
          body,
        });
      const results = await Promise.all([call(), call(), call()]);
      const created = results.filter((r) => r.status === 201);
      const busy = results.filter((r) => r.status === 409);
      expect(created.length + busy.length).toBe(3);
      expect(created.length).toBeGreaterThanOrEqual(1);
      expect(new Set(created.map((r) => r.data.id)).size).toBe(1);
      for (const r of busy) {
        expect(r.data).toEqual({ statusCode: 409, message: 'IN_PROGRESS' });
        expect(r.headers.get('retry-after')).toBe('1');
      }
      // Afterwards the same request is the same answer (ledger.refund_detail by the recorded id).
      const replay = await call();
      expect(replay.status).toBe(201);
      expect(replay.data).toMatchObject({
        id: created[0]!.data.id,
        amountMinor: created[0]!.data.amountMinor,
        source: created[0]!.data.source,
        method: created[0]!.data.method,
      });
    }
    expect(await refunds(t)).toHaveLength(2);
  });
});
