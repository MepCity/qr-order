import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { describe, expect, it } from 'vitest';
import { useE2eStack } from './payments-e2e-support.js';

/** Staff payments end to end: refunds, day reports and the platform switch. */
describe('payments end-to-end: refunds, day reports and switches through HTTP + simulator + service', () => {
  const e2e = useE2eStack();
  const {
    runPaymentsOnce,
    simControl,
    adminReq,
    guestReq,
    refFromRedirect,
    makeVenue,
    placeOrder,
  } = e2e;

  it('runs partial & full staff refunds with bounds and resolves an UNKNOWN refund manually', async () => {
    const v = await makeVenue();
    const token = v.points.paylater!.token;
    const g = (await guestReq(token, 'POST', 'sessions')).data.token as string;
    const order1 = await placeOrder(token, g, 'PAY_LATER', 'latte'); // 10000
    const order2 = await placeOrder(token, g, 'PAY_LATER', 'cake'); // 15000

    // Pay order1 (normal refund flow) and order2 (REFUND_UNKNOWN_THEN_NOT_FOUND -> resolve).
    const p1 = await guestReq(token, 'POST', 'payments', g, { scope: 'ROUND', roundId: order1.id });
    const p2 = await guestReq(token, 'POST', 'payments', g, { scope: 'ROUND', roundId: order2.id });
    await runPaymentsOnce();
    const p1Pend = await guestReq(token, 'GET', `payments/${p1.data.id}`, g);
    const p2Pend = await guestReq(token, 'GET', `payments/${p2.data.id}`, g);
    await simControl('POST', `/control/sessions/${refFromRedirect(p1Pend.data)}/complete`, {
      scenario: 'SUCCESS',
    });
    await simControl('POST', `/control/sessions/${refFromRedirect(p2Pend.data)}/complete`, {
      scenario: 'REFUND_UNKNOWN_THEN_NOT_FOUND',
    });
    await runPaymentsOnce();

    // Before voiding, refund debt is 0 -> refund refused with 422 AMOUNT_OUT_OF_RANGE.
    const d1 = await adminReq('GET', `payments/${p1.data.id}`, v.cookie);
    const noDebt = await adminReq(
      'POST',
      `payments/${p1.data.id}/refunds`,
      v.cookie,
      { amountMinor: 1000, reason: 'No void yet' },
      { 'If-Match': `"${d1.data.version}"`, 'Idempotency-Key': randomUUID() },
    );
    expect(noDebt.status).toBe(422);
    expect(noDebt.data).toEqual({ statusCode: 422, message: 'AMOUNT_OUT_OF_RANGE' });

    // Void both rounds' ticket items to create refund debt (10000 and 15000).
    const board = await adminReq('GET', `branches/${v.branchId}/board`, v.cookie);
    for (const tkt of board.data.tickets as { id: string; version: number }[]) {
      const voided = await adminReq(
        'POST',
        `tickets/${tkt.id}/items/1/void`,
        v.cookie,
        { reason: 'Voided for refund' },
        { 'If-Match': `"${tkt.version}"` },
      );
      expect(voided.status).toBe(200);
    }

    // Exceeding debt (10001) -> 422; partial 4000 -> SUCCEEDED; remaining 6000 -> SUCCEEDED.
    expect(
      (
        await adminReq(
          'POST',
          `payments/${p1.data.id}/refunds`,
          v.cookie,
          { amountMinor: 10001, reason: 'Too much' },
          { 'If-Match': `"${d1.data.version}"`, 'Idempotency-Key': randomUUID() },
        )
      ).status,
    ).toBe(422);

    const r1 = await adminReq(
      'POST',
      `payments/${p1.data.id}/refunds`,
      v.cookie,
      { amountMinor: 4000, reason: 'Partial refund' },
      { 'If-Match': `"${d1.data.version}"`, 'Idempotency-Key': randomUUID() },
    );
    expect(r1.status).toBe(201);
    await runPaymentsOnce();
    const d1Mid = await adminReq('GET', `payments/${p1.data.id}`, v.cookie);
    expect(d1Mid.data.refundedMinor).toBe(4000);

    const r2 = await adminReq(
      'POST',
      `payments/${p1.data.id}/refunds`,
      v.cookie,
      { amountMinor: 6000, reason: 'Rest of refund' },
      { 'If-Match': `"${d1Mid.data.version}"`, 'Idempotency-Key': randomUUID() },
    );
    expect(r2.status).toBe(201);
    await runPaymentsOnce();
    expect((await adminReq('GET', `payments/${p1.data.id}`, v.cookie)).data.refundedMinor).toBe(
      10000,
    );

    // Payment 2: REFUND_UNKNOWN_THEN_NOT_FOUND -> UNKNOWN -> resolved manually by staff.
    const d2 = await adminReq('GET', `payments/${p2.data.id}`, v.cookie);
    const rUnk = await adminReq(
      'POST',
      `payments/${p2.data.id}/refunds`,
      v.cookie,
      { amountMinor: 15000, reason: 'Unresolved refund test' },
      { 'If-Match': `"${d2.data.version}"`, 'Idempotency-Key': randomUUID() },
    );
    expect(rUnk.status).toBe(201);
    await runPaymentsOnce();

    const refList = await adminReq('GET', `branches/${v.branchId}/refunds`, v.cookie);
    const unknownRefund = refList.data.items.find(
      (item: { id: string }) => item.id === rUnk.data.id,
    );
    expect(unknownRefund.state).toBe('UNKNOWN');

    const resolved = await adminReq(
      'POST',
      `refunds/${unknownRefund.id}/resolve`,
      v.cookie,
      { outcome: 'SUCCEEDED', reason: 'Verified on bank statement' },
      { 'If-Match': `"${unknownRefund.version}"` },
    );
    expect(resolved.status).toBe(200);
    expect(resolved.data).toMatchObject({
      state: 'SUCCEEDED',
      resolutionReason: 'Verified on bank statement',
    });
    expect(resolved.data.resolvedBy).toEqual(expect.any(String));
  }, 60_000);

  it('produces JSON & CSV day reports matching the ledger across the 05:00 boundary with formula-injection escaping', async () => {
    const formulaBranch = '=HYPERLINK("http://evil.example","Click")';
    const v = await makeVenue({ branchName: formulaBranch });
    const token = v.points.paylater!.token;
    const g = (await guestReq(token, 'POST', 'sessions')).data.token as string;
    const orderEarly = await placeOrder(token, g, 'PAY_LATER', 'latte'); // 10000
    const orderLate = await placeOrder(token, g, 'PAY_LATER', 'cake'); // 15000

    const pEarly = await guestReq(token, 'POST', 'payments', g, {
      scope: 'ROUND',
      roundId: orderEarly.id,
    });
    const pLate = await guestReq(token, 'POST', 'payments', g, {
      scope: 'ROUND',
      roundId: orderLate.id,
    });

    // Place the two payments on opposite sides of the 05:00 Europe/Istanbul boundary (UTC+3):
    // 04:55 TRT (01:55 UTC) -> business day 2025-06-13; 05:05 TRT (02:05 UTC) -> business day 2025-06-14.
    const payClient = new Client({ connectionString: e2e.paymentsUrl() });
    await payClient.connect();
    try {
      await e2e.suDb.query("SET session_replication_role = 'replica'");
      try {
        await e2e.suDb.query(
          "UPDATE ledger.payments SET created_at = '2025-06-14T01:50:00Z', expires_at = '2025-06-14T02:30:00Z' WHERE id IN ($1, $2)",
          [pEarly.data.id, pLate.data.id],
        );
      } finally {
        await e2e.suDb.query("SET session_replication_role = 'origin'");
      }
      await payClient.query(
        "SELECT ledger.record_outcome($1::uuid, 'CAPTURED', 10000, 'TRY', 'ref_early', '2025-06-14T01:55:00Z'::timestamptz)",
        [pEarly.data.id],
      );
      await payClient.query(
        "SELECT ledger.record_outcome($1::uuid, 'CAPTURED', 15000, 'TRY', 'ref_late', '2025-06-14T02:05:00Z'::timestamptz)",
        [pLate.data.id],
      );
    } finally {
      await payClient.end();
    }

    const repPrev = await adminReq(
      'GET',
      `branches/${v.branchId}/day-report?day=2025-06-13`,
      v.cookie,
    );
    expect(repPrev.status).toBe(200);
    expect(repPrev.data.captures).toEqual([
      expect.objectContaining({ currency: 'TRY', count: 1, amountMinor: 10000 }),
    ]);
    expect(repPrev.data.settlements).toEqual([
      {
        source: 'PROVIDER',
        method: 'ONLINE',
        currency: 'TRY',
        afterClose: false,
        count: 1,
        amountMinor: 10000,
      },
    ]);

    const repCurr = await adminReq(
      'GET',
      `branches/${v.branchId}/day-report?day=2025-06-14`,
      v.cookie,
    );
    expect(repCurr.status).toBe(200);
    expect(repCurr.data.captures).toEqual([
      expect.objectContaining({ currency: 'TRY', count: 1, amountMinor: 15000 }),
    ]);
    expect(repCurr.data.settlements).toEqual([
      {
        source: 'PROVIDER',
        method: 'ONLINE',
        currency: 'TRY',
        afterClose: false,
        count: 1,
        amountMinor: 15000,
      },
    ]);

    const csvRes = await adminReq(
      'GET',
      `branches/${v.branchId}/day-report.csv?day=2025-06-14`,
      v.cookie,
    );
    expect(csvRes.status).toBe(200);
    expect(csvRes.headers.get('content-type')).toBe('text/csv; charset=utf-8');
    expect(
      csvRes.text.startsWith('\uFEFFsection;key;source;method;currency;count;amount;note\r\n'),
    ).toBe(true);
    // Formula-injection safe escaping on branch name + CURRENCY_MINOR_DIGITS formatting. Finding 6
    // (G2b review): the default tr export writes amounts as numbers with a decimal comma (was
    // 150.00); ?locale=en writes commas between columns and a decimal point.
    expect(csvRes.text).toContain('"\'=HYPERLINK(""http://evil.example"",""Click"")"');
    expect(csvRes.text).toContain('SETTLEMENT;in_visit;PROVIDER;ONLINE;TRY;1;150,00;');
    expect(csvRes.text).toContain('CAPTURES;captured;PROVIDER;ONLINE;TRY;1;150,00;');
    // The file is named after the branch (its name as a slug) and the day.
    expect(csvRes.headers.get('content-disposition')).toBe(
      'attachment; filename="day-report-hyperlink-http-evil-example-click-2025-06-14.csv"',
    );
    const csvEn = await adminReq(
      'GET',
      `branches/${v.branchId}/day-report.csv?day=2025-06-14&locale=en`,
      v.cookie,
    );
    expect(csvEn.status).toBe(200);
    expect(
      csvEn.text.startsWith('\uFEFFsection,key,source,method,currency,count,amount,note\r\n'),
    ).toBe(true);
    expect(csvEn.text).toContain('SETTLEMENT,in_visit,PROVIDER,ONLINE,TRY,1,150.00,');
    const badLocale = await adminReq(
      'GET',
      `branches/${v.branchId}/day-report.csv?day=2025-06-14&locale=de`,
      v.cookie,
    );
    expect(badLocale.status).toBe(400);
  }, 60_000);

  it('refuses PUT /payment-account with SIMULATOR when payments.simulatorEnabled switch is off', async () => {
    const v = await makeVenue();
    await e2e.ownerDb.query(
      "SELECT ledger.set_platform_switch('payments.simulatorEnabled', false)",
    );
    try {
      // The account exists, so the write names its version (finding 9: If-Match required).
      const refused = await adminReq(
        'PUT',
        'payment-account',
        v.cookie,
        { provider: 'SIMULATOR', mode: 'TEST', credential: v.merchant },
        { 'If-Match': `"${v.account.version}"` },
      );
      expect(refused.status).toBe(409);
      expect(refused.data).toEqual({ statusCode: 409, message: 'SIMULATOR_DISABLED' });
      // The guest finds online payment off while the provider's switch is (finding 1).
      const token = v.points.paylater!.token;
      const guest = (await guestReq(token, 'POST', 'sessions')).data.token as string;
      await placeOrder(token, guest, 'PAY_LATER');
      const off = await guestReq(token, 'POST', 'payments', guest, { scope: 'OWN' });
      expect(off.status).toBe(409);
      expect(off.data).toEqual({ statusCode: 409, message: 'ONLINE_DISABLED' });
    } finally {
      await e2e.ownerDb.query(
        "SELECT ledger.set_platform_switch('payments.simulatorEnabled', true)",
      );
    }
  }, 30_000);
});
