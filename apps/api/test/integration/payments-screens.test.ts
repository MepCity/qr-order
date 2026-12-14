import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { adminCall, useAdminApi, withPaymentsRole } from './admin-support.js';
import { setupPaymentsTenant } from './payments-api-support.js';
import { client, owned } from './support.js';

/**
 * What the G3 screens read instead of recomputing it (docs/api.md, G3 additions): the guest's
 * available amounts and the `exact` start, the staff list's visit filter, feed position and
 * business day, the payment detail's refund bound and findings, the findings filters, the
 * day-end report without a day, the branch's business day and the effective payment settings.
 */
describe('payments API — what the screens read', () => {
  const { api, su } = useAdminApi();

  it('guest: available amounts per choice, and AMOUNT_CHANGED instead of another amount', async () => {
    const { fx } = await setupPaymentsTenant(api, su);
    const g = client(api);
    const one = await g.guest(fx.token);
    const two = await g.guest(fx.token);
    await g.submit(fx.token, one, await g.cartFor(fx.token, 'PAY_LATER'));
    await g.submit(fx.token, two, await g.cartFor(fx.token, 'PAY_LATER'));

    // Two pays its own share: one's table amount drops by what that payment holds.
    const own = await g.request(fx.token, 'payments', 'POST', two, {
      scope: 'OWN',
      amountMinor: 18000,
      exact: true,
    });
    expect(own.status).toBe(201);
    const bill = await g.request(fx.token, 'bill', 'GET', one);
    expect(bill.data).toMatchObject({
      ownAvailableMinor: 18000,
      tablePayableMinor: 36000,
      tableAvailableMinor: 18000,
      customMinMinor: 5000,
      customMaxMinor: 18000,
      heldMinor: 18000,
    });
    expect(bill.data.own[0]).toMatchObject({ refundedMinor: 0 });

    // The whole table as shown before the hold: refused, nothing written.
    const stale = await g.request(fx.token, 'payments', 'POST', one, {
      scope: 'TABLE',
      amountMinor: 36000,
      exact: true,
    });
    expect(stale.status).toBe(409);
    expect(stale.data).toEqual({ statusCode: 409, message: 'AMOUNT_CHANGED' });
    // `exact` names its amount.
    const bare = await g.request(fx.token, 'payments', 'POST', one, { scope: 'OWN', exact: true });
    expect(bare.status).toBe(400);
    // A part above what is available now: out of range.
    const tooMuch = await g.request(fx.token, 'payments', 'POST', one, {
      scope: 'TABLE',
      amountMinor: 18001,
    });
    expect(tooMuch.status).toBe(422);
    const ok = await g.request(fx.token, 'payments', 'POST', one, {
      scope: 'TABLE',
      amountMinor: bill.data.tableAvailableMinor,
      exact: true,
    });
    expect(ok.status).toBe(201);
    expect(ok.data.amountMinor).toBe(18000);
  });

  it('staff: visit filter, seq and business day, detail bound and findings, filters', async () => {
    const t = await setupPaymentsTenant(api, su);
    const other = await setupPaymentsTenant(api, su);
    const g = client(api);
    const guest = await g.guest(t.fx.token);
    const order = await g.submit(t.fx.token, guest, await g.cartFor(t.fx.token, 'PAY_LATER'));
    const pay = await g.request(t.fx.token, 'payments', 'POST', guest, {
      scope: 'OWN',
      amountMinor: 18000,
      exact: true,
    });
    expect(pay.status).toBe(201);
    const elsewhere = await g.guest(t.fx.tokens.masa2!);
    await g.submit(t.fx.tokens.masa2!, elsewhere, await g.cartFor(t.fx.tokens.masa2!, 'PAY_LATER'));
    const visit = (
      await owned(api, t.fx.tenant, 'SELECT visit_id FROM rounds WHERE id = $1', [order.data.id])
    ).rows[0].visit_id as string;
    const branch = t.fx.branchId;
    const get = (path: string, cookie = t.managerCookie) => adminCall(api, 'GET', path, { cookie });

    const list = await get(`branches/${branch}/payments?visitId=${visit}&limit=1`);
    expect(list.status).toBe(200);
    expect(list.data).toMatchObject({
      seq: expect.any(Number),
      currentBusinessDay: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
      day: null,
      nextCursor: null,
      items: [{ id: pay.data.id, visitId: visit, inProgress: true }],
    });
    const today = list.data.currentBusinessDay as string;
    expect((await get(`branches/${branch}/payments`)).data).toMatchObject({ day: today });
    expect((await get(`branches/${branch}/payments?visitId=nope`)).status).toBe(400);
    expect((await get(`branches/${branch}`)).data.currentBusinessDay).toBe(today);
    const report = await get(`branches/${branch}/day-report`);
    expect(report.data).toMatchObject({ businessDay: today, currentBusinessDay: today });

    // Capture, record a finding of the payment and others after it; the detail carries it.
    await withPaymentsRole(async (db) => {
      await db.query("SELECT ledger.record_outcome($1::uuid, 'CAPTURED', 18000, 'TRY', $2)", [
        pay.data.id,
        'ref_' + randomUUID().slice(0, 8),
      ]);
      const account = t.account!.id as string;
      await db.query(
        "SELECT ledger.record_finding($1, 'STATE_MISMATCH', $2, $3, NULL, NULL, current_date)",
        [account, 'mine:' + randomUUID(), pay.data.id],
      );
      for (let i = 0; i < 3; i++)
        await db.query("SELECT ledger.record_finding($1, 'HOOK_BACKLOG', $2)", [
          account,
          'noise:' + randomUUID(),
        ]);
    });
    const detail = await get(`payments/${pay.data.id}`);
    expect(detail.status).toBe(200);
    expect(detail.data).toMatchObject({
      inProgress: false,
      refundableMinor: 0,
      refundParts: [],
      refundBlocked: null,
      findings: [{ kind: 'STATE_MISMATCH', paymentId: pay.data.id, branchId: branch }],
    });
    expect(detail.data.pointLabel).toEqual(expect.objectContaining({}));
    expect((await get('findings?limit=1')).data.items[0].kind).toBe('HOOK_BACKLOG');
    const byPayment = await get(`findings?paymentId=${pay.data.id}`);
    expect(byPayment.data.items.map((f: { paymentId: string }) => f.paymentId)).toEqual([
      pay.data.id,
    ]);
    const findingDay = detail.data.findings[0].businessDay as string;
    const byBranch = await get(`findings?branchId=${branch}&day=${findingDay}`);
    expect(byBranch.data.items).toHaveLength(1);
    expect((await get(`findings?branchId=${branch}&day=2001-01-01`)).data.items).toEqual([]);
    expect((await get('findings?day=2026-02-30')).status).toBe(400);
    expect(byBranch.data.items[0]).toMatchObject({ refundState: null });
    // The account section (Y-1): the findings without a branch, of every day, and only those.
    const accountLevel = await get('findings?level=account&limit=100');
    expect(accountLevel.status).toBe(200);
    expect(accountLevel.data.items).toHaveLength(3);
    expect(
      accountLevel.data.items.every(
        (f: { kind: string; branchId: string | null }) =>
          f.kind === 'HOOK_BACKLOG' && f.branchId === null,
      ),
    ).toBe(true);
    expect((await get('findings?level=account', other.ownerCookie)).data.items).toEqual([]);
    // Another tenant sees none of it.
    expect((await get(`findings?paymentId=${pay.data.id}`, other.ownerCookie)).data.items).toEqual(
      [],
    );
  });

  it('settings: effective online payment of a node, as the database resolves it for a point', async () => {
    const t = await setupPaymentsTenant(api, su, { minAmountMinor: 7000 });
    const point = await adminCall(api, 'GET', `settings/point/${t.fx.pointId}`, {
      cookie: t.ownerCookie,
    });
    expect(point.status).toBe(200);
    expect(point.data.effective.payment).toMatchObject({
      online: true,
      minAmountMinor: 7000,
      timeoutMinutes: 15,
    });
    const branch = await adminCall(api, 'GET', `settings/branch/${t.fx.branchId}`, {
      cookie: t.ownerCookie,
    });
    // The branch's chain stops above the point: not the point's minimum.
    expect(branch.data.effective.payment.minAmountMinor).not.toBe(7000);
    expect(typeof branch.data.effective.payment.online).toBe('boolean');
    // The guest's bill (ledger_point_payment) agrees with the point's answer.
    const g = client(api);
    const guest = await g.guest(t.fx.token);
    await g.submit(t.fx.token, guest, await g.cartFor(t.fx.token, 'PAY_LATER'));
    const bill = await g.request(t.fx.token, 'bill', 'GET', guest);
    expect(bill.data.minAmountMinor).toBe(point.data.effective.payment.minAmountMinor);
    expect(bill.data.online).toBe(point.data.effective.payment.online);
  });
});
