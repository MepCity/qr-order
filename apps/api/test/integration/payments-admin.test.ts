import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { memoryLimiters } from '../../src/rate-limit/rate-limits.js';
import { adminCall, useAdminApi, withPaymentsRole } from './admin-support.js';
import { setupPaymentsTenant } from './payments-api-support.js';
import { client, config, owned, useApi } from './support.js';

describe('payments API — staff routes', () => {
  const { api, su } = useAdminApi();

  it('enforces idempotency, versions, pagination, manual settlement force, refunds and tenant isolation on admin routes', async () => {
    const tA = await setupPaymentsTenant(api, su);
    const tB = await setupPaymentsTenant(api, su);

    const g = client(api);
    const guestA = await g.guest(tA.fx.token);
    const orderA1 = await g.submit(tA.fx.token, guestA, await g.cartFor(tA.fx.token, 'PAY_LATER'));
    const orderA2 = await g.submit(tA.fx.token, guestA, await g.cartFor(tA.fx.token, 'PAY_LATER'));
    expect(orderA1.status).toBe(201);
    expect(orderA2.status).toBe(201);

    // Start two payments for tenant A.
    const p1 = await g.request(tA.fx.token, 'payments', 'POST', guestA, {
      scope: 'ROUND',
      roundId: orderA1.data.id,
    });
    expect(p1.status).toBe(201);

    // Manual settlement on roundA1 is refused with PAYMENT_IN_PROGRESS unless force: true.
    const roundRow = await owned(api, tA.fx.tenant, 'SELECT version FROM rounds WHERE id = $1', [
      orderA1.data.id,
    ]);
    const rVer = roundRow.rows[0].version as number;
    const blockedSettle = await adminCall(api, 'POST', `rounds/${orderA1.data.id}/settlement`, {
      cookie: tA.managerCookie,
      headers: { 'If-Match': `"${rVer}"` },
      body: { method: 'CASH', amountMinor: 18000 },
    });
    expect(blockedSettle.status).toBe(409);
    expect(blockedSettle.data).toEqual({ statusCode: 409, message: 'PAYMENT_IN_PROGRESS' });

    // Capture p1, then start & capture p2.
    await withPaymentsRole(async (db) => {
      await db.query("SELECT ledger.record_outcome($1::uuid, 'CAPTURED', 18000, 'TRY', $2)", [
        p1.data.id,
        'ref_a1_' + randomUUID().slice(0, 8),
      ]);
    });
    const p2 = await g.request(tA.fx.token, 'payments', 'POST', guestA, {
      scope: 'ROUND',
      roundId: orderA2.data.id,
    });
    expect(p2.status).toBe(201);
    await withPaymentsRole(async (db) => {
      await db.query("SELECT ledger.record_outcome($1::uuid, 'CAPTURED', 18000, 'TRY', $2)", [
        p2.data.id,
        'ref_a2_' + randomUUID().slice(0, 8),
      ]);
    });

    // Cursor pagination on GET /branches/:id/payments (limit=1).
    const page1 = await adminCall(api, 'GET', `branches/${tA.fx.branchId}/payments?limit=1`, {
      cookie: tA.managerCookie,
    });
    expect(page1.status).toBe(200);
    expect(page1.data.items).toHaveLength(1);
    expect(page1.data.nextCursor).toEqual(expect.any(String));

    const page2 = await adminCall(
      api,
      'GET',
      `branches/${tA.fx.branchId}/payments?limit=1&cursor=${encodeURIComponent(page1.data.nextCursor)}`,
      { cookie: tA.managerCookie },
    );
    expect(page2.status).toBe(200);
    expect(page2.data.items).toHaveLength(1);
    expect(page2.data.items[0].id).not.toBe(page1.data.items[0].id);

    // Invalid cursor / invalid date -> 400; foreign tenant branch/payment -> 404.
    expect(
      (
        await adminCall(api, 'GET', `branches/${tA.fx.branchId}/payments?cursor=bad`, {
          cookie: tA.managerCookie,
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await adminCall(api, 'GET', `branches/${tA.fx.branchId}/payments?day=2026-02-29`, {
          cookie: tA.managerCookie,
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await adminCall(api, 'GET', `branches/${tA.fx.branchId}/payments`, {
          cookie: tB.ownerCookie,
        })
      ).status,
    ).toBe(404);
    expect(
      (await adminCall(api, 'GET', `payments/${p1.data.id}`, { cookie: tB.ownerCookie })).status,
    ).toBe(404);

    // Payment detail includes shares, holds, refunds, ETag; never returnCode or redirect.
    const detail1 = await adminCall(api, 'GET', `payments/${p1.data.id}`, {
      cookie: tA.managerCookie,
    });
    expect(detail1.status).toBe(200);
    expect(detail1.data.shares).toEqual([{ roundId: orderA1.data.id, amountMinor: 18000 }]);
    expect(detail1.data).not.toHaveProperty('returnCode');
    expect(detail1.data).not.toHaveProperty('redirect');

    // Void orderA1's ticket item to create refund debt (18000).
    const tktRows = await owned(api, tA.fx.tenant, 'SELECT id FROM tickets WHERE round_id = $1', [
      orderA1.data.id,
    ]);
    const voidRes = await adminCall(api, 'POST', `tickets/${tktRows.rows[0].id}/items/1/void`, {
      cookie: tA.managerCookie,
      headers: { 'If-Match': '"1"' },
      body: { reason: 'Customer cancelled item' },
    });
    expect(voidRes.status).toBe(200);

    // Refund idempotency replay + key reuse with different body (409).
    const refundKey = randomUUID();
    const ref1 = await adminCall(api, 'POST', `payments/${p1.data.id}/refunds`, {
      cookie: tA.managerCookie,
      headers: { 'If-Match': `"${detail1.data.version}"`, 'Idempotency-Key': refundKey },
      body: { amountMinor: 10000, reason: 'Partial refund' },
    });
    expect(ref1.status).toBe(201);
    const refReplay = await adminCall(api, 'POST', `payments/${p1.data.id}/refunds`, {
      cookie: tA.managerCookie,
      headers: { 'If-Match': `"${detail1.data.version}"`, 'Idempotency-Key': refundKey },
      body: { amountMinor: 10000, reason: 'Partial refund' },
    });
    expect(refReplay.status).toBe(201);
    expect(refReplay.data.id).toBe(ref1.data.id);

    const refConflict = await adminCall(api, 'POST', `payments/${p1.data.id}/refunds`, {
      cookie: tA.managerCookie,
      headers: { 'If-Match': `"${detail1.data.version}"`, 'Idempotency-Key': refundKey },
      body: { amountMinor: 9000, reason: 'Partial refund' },
    });
    expect(refConflict.status).toBe(409);
    expect(refConflict.data).toEqual({ statusCode: 409, message: 'REQUEST_KEY_REUSED' });

    // Resolving a non-UNKNOWN refund -> 409 INVALID_TRANSITION.
    const badResolve = await adminCall(api, 'POST', `refunds/${ref1.data.id}/resolve`, {
      cookie: tA.managerCookie,
      headers: { 'If-Match': `"${ref1.data.version}"` },
      body: { outcome: 'SUCCEEDED', reason: 'Too early' },
    });
    expect(badResolve.status).toBe(409);
    expect(badResolve.data).toEqual({ statusCode: 409, message: 'INVALID_TRANSITION' });

    // Manual refund on the remaining 8000 debt with idempotency replay.
    const roundNow = await owned(api, tA.fx.tenant, 'SELECT version FROM rounds WHERE id = $1', [
      orderA1.data.id,
    ]);
    const manualKey = randomUUID();
    const man1 = await adminCall(api, 'POST', `rounds/${orderA1.data.id}/manual-refund`, {
      cookie: tA.managerCookie,
      headers: { 'If-Match': `"${roundNow.rows[0].version}"`, 'Idempotency-Key': manualKey },
      body: { method: 'CASH', amountMinor: 8000, reason: 'Cash back' },
    });
    expect(man1.status).toBe(201);
    expect(man1.data.state).toBe('SUCCEEDED');
    const manReplay = await adminCall(api, 'POST', `rounds/${orderA1.data.id}/manual-refund`, {
      cookie: tA.managerCookie,
      headers: { 'If-Match': `"${roundNow.rows[0].version}"`, 'Idempotency-Key': manualKey },
      body: { method: 'CASH', amountMinor: 8000, reason: 'Cash back' },
    });
    expect(manReplay.status).toBe(201);
    expect(manReplay.data.id).toBe(man1.data.id);

    // Day report JSON + CSV (both Accept: text/csv and .csv).
    // The branch's business day (05:00 rule), not the UTC date: they differ before 05:00 local.
    const dayRow = await owned(
      api,
      tA.fx.tenant,
      'SELECT business_day(now(), time_zone)::text AS day FROM branches WHERE id = $1',
      [tA.fx.branchId],
    );
    const today = dayRow.rows[0].day as string;
    const jsonRep = await adminCall(
      api,
      'GET',
      `branches/${tA.fx.branchId}/day-report?day=${today}`,
      {
        cookie: tA.managerCookie,
      },
    );
    expect(jsonRep.status).toBe(200);
    expect(jsonRep.data.currency).toBeUndefined();
    expect(jsonRep.data.captures).toEqual([
      expect.objectContaining({ currency: 'TRY', count: 2, amountMinor: 36000 }),
    ]);
    expect(jsonRep.data.pendingRefunds).toEqual([
      expect.objectContaining({
        currency: 'TRY',
        state: 'REQUESTED',
        count: 1,
        amountMinor: 10000,
      }),
    ]);

    const csvAccept = await adminCall(
      api,
      'GET',
      `branches/${tA.fx.branchId}/day-report?day=${today}`,
      { cookie: tA.managerCookie, headers: { Accept: 'text/csv' } },
    );
    expect(csvAccept.status).toBe(200);
    expect(csvAccept.headers.get('content-type')).toBe('text/csv; charset=utf-8');
    expect(csvAccept.text.startsWith('\uFEFF')).toBe(true);
    expect(csvAccept.text).toContain('PENDING;refunds_requested;PROVIDER;ONLINE;TRY;1;100,00;');

    const csvDot = await adminCall(
      api,
      'GET',
      `branches/${tA.fx.branchId}/day-report.csv?day=${today}`,
      { cookie: tA.managerCookie },
    );
    expect(csvDot.status).toBe(200);
    expect(csvDot.text).toBe(csvAccept.text);

    // F-1 API check: closing the visit while refund is still REQUESTED refuses branch currency
    // switch with 409 CURRENCY_UNSETTLED.
    const visitRows = await owned(
      api,
      tA.fx.tenant,
      'SELECT id, version FROM visits WHERE branch_id = $1 AND closed_at IS NULL',
      [tA.fx.branchId],
    );
    for (const vRow of visitRows.rows) {
      const closed = await adminCall(api, 'POST', `visits/${vRow.id}/close`, {
        cookie: tA.ownerCookie,
        headers: { 'If-Match': `"${vRow.version}"` },
        body: { reason: 'currency check', force: true },
      });
      expect(closed.status).toBe(200);
    }
    const branchBefore = await adminCall(api, 'GET', `branches/${tA.fx.branchId}`, {
      cookie: tA.ownerCookie,
    });
    expect(branchBefore.status).toBe(200);
    const refusedSwitch = await adminCall(api, 'PATCH', `branches/${tA.fx.branchId}`, {
      cookie: tA.ownerCookie,
      headers: { 'If-Match': `"${branchBefore.data.version}"` },
      body: { currency: 'EUR' },
    });
    expect(refusedSwitch.status).toBe(409);
    expect(refusedSwitch.data).toEqual({ statusCode: 409, message: 'CURRENCY_UNSETTLED' });

    // Reconciliation findings: record two findings for Tenant A, verify cursor pagination & isolation.
    const accountA = await adminCall(api, 'GET', 'payment-account', { cookie: tA.ownerCookie });
    const accountIdA = accountA.data.account.id as string;
    await withPaymentsRole(async (c) => {
      await c.query(
        "SELECT ledger.record_finding($1::uuid, 'AMOUNT_MISMATCH', $3::text, $2::uuid, NULL, 'ref_f1', NULL, $4::jsonb)",
        [
          accountIdA,
          p1.data.id,
          `f1:${p1.data.id}`,
          JSON.stringify({ ourAmountMinor: 10000, theirAmountMinor: 12000 }),
        ],
      );
      await c.query(
        "SELECT ledger.record_finding($1::uuid, 'CURRENCY_MISMATCH', $3::text, $2::uuid, NULL, 'ref_f2', NULL, $4::jsonb)",
        [
          accountIdA,
          p1.data.id,
          `f2:${p1.data.id}`,
          JSON.stringify({ currency: 'TRY', theirCurrency: 'EUR' }),
        ],
      );
    });
    const fPage1 = await adminCall(api, 'GET', 'findings?limit=1', { cookie: tA.managerCookie });
    expect(fPage1.status).toBe(200);
    expect(fPage1.data.items).toHaveLength(1);
    expect(fPage1.data.nextCursor).toEqual(expect.any(String));
    const fPage2 = await adminCall(
      api,
      'GET',
      `findings?limit=1&cursor=${encodeURIComponent(fPage1.data.nextCursor)}`,
      { cookie: tA.managerCookie },
    );
    expect(fPage2.status).toBe(200);
    expect(fPage2.data.items).toHaveLength(1);
    expect(fPage2.data.items[0].id).not.toBe(fPage1.data.items[0].id);
    const fKinds = [fPage1.data.items[0].kind, fPage2.data.items[0].kind].sort();
    expect(fKinds).toEqual(['AMOUNT_MISMATCH', 'CURRENCY_MISMATCH']);

    const fOtherTenant = await adminCall(api, 'GET', 'findings', { cookie: tB.ownerCookie });
    expect(fOtherTenant.status).toBe(200);
    expect(fOtherTenant.data.items).toEqual([]);

    // Tenant B cannot read Tenant A's day report or refunds or findings.
    expect(
      (
        await adminCall(api, 'GET', `branches/${tA.fx.branchId}/day-report?day=${today}`, {
          cookie: tB.ownerCookie,
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await adminCall(api, 'GET', `branches/${tA.fx.branchId}/refunds`, {
          cookie: tB.ownerCookie,
        })
      ).status,
    ).toBe(404);
  }, 60_000);
});

describe('payments API — pay-return rate limit', () => {
  const tight = memoryLimiters({
    ...config.rateLimits,
    guestPerClient: { capacity: 2, perMinute: 1 },
  });
  const api = useApi({ limiters: tight });

  it('rate-limits /v1/pay/:returnCode per client address with 429 RATE_LIMITED', async () => {
    const code = 'a'.repeat(43);
    // Without a session an unknown code is 404 (the minimal lookup; before finding 4: 401).
    expect((await fetch(`${api.origin}/v1/pay/${code}`)).status).toBe(404);
    expect((await fetch(`${api.origin}/v1/pay/${code}`)).status).toBe(404);
    const limited = await fetch(`${api.origin}/v1/pay/${code}`);
    expect(limited.status).toBe(429);
    expect(await limited.json()).toEqual({ statusCode: 429, message: 'RATE_LIMITED' });
    expect(Number(limited.headers.get('retry-after'))).toBeGreaterThanOrEqual(1);
  });
});
