import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, test } from './fixtures';
import { waitForFinding } from './finding-helpers';
import { panelApi } from './helpers';
import { placeGuestOrder } from './ops-helpers';
import {
  onlyPaymentId,
  openGuestContext,
  payWholeBillOnline,
  setupOnlinePoint,
  uniqueTag,
  voidRoundLine,
} from './pay-helpers';

test.describe('Online payments — multi-currency day report & 412 resolve refresh (F-1, F-3, F-6, O-2)', () => {
  test('F-3 + O-2: day-end screen and CSV keep TRY and EUR separate and allow currency switch once visits close', async ({
    ownerPage,
    browser,
    viewport,
    isMobile,
    hasTouch,
  }) => {
    test.setTimeout(150_000);
    const pt = await setupOnlinePoint(ownerPage, uniqueTag('pay-cur'));
    const gTry = await openGuestContext(browser, viewport, isMobile, hasTouch);
    const gEur = await openGuestContext(browser, viewport, isMobile, hasTouch);
    try {
      // 1. Normal TRY capture.
      await placeGuestOrder(gTry.page, pt.guestUrl, { products: ['iced-latte'] });
      await gTry.page.getByTestId('back-to-menu').click();
      await payWholeBillOnline(gTry.page, pt.qrToken, 'SUCCESS');

      // 2. Second order captured by provider in EUR (CURRENCY_MISMATCH) -> EUR capture + EUR auto-refund.
      await placeGuestOrder(gEur.page, pt.guestUrl, { products: ['espresso'] });
      await gEur.page.getByTestId('back-to-menu').click();
      await payWholeBillOnline(gEur.page, pt.qrToken, 'CURRENCY_MISMATCH');
    } finally {
      await gTry.ctx.close();
      await gEur.ctx.close();
    }

    // Wait for the EUR auto-refund to complete (SUCCEEDED) or appear in the day report.
    await expect
      .poll(
        async () => {
          const rep = await panelApi<{
            captures: { currency: string }[];
            refunds: { currency: string }[];
          }>(ownerPage, 'GET', `/branches/${pt.branchId}/day-report`);
          return (
            rep.data.captures.some((c) => c.currency === 'TRY') &&
            rep.data.captures.some((c) => c.currency === 'EUR') &&
            rep.data.refunds.some((r) => r.currency === 'EUR')
          );
        },
        { timeout: 20_000 },
      )
      .toBe(true);

    // Day-end screen renders TRY and EUR as two distinct capture rows, and EUR refund in EUR (not TRY).
    await ownerPage.goto('/gun-sonu');
    await ownerPage.getByTestId('day-end-branch-select').selectOption(pt.branchId);
    await expect(ownerPage.locator('[data-capture-currency="TRY"]')).toBeVisible({
      timeout: 15_000,
    });
    await expect(ownerPage.locator('[data-capture-currency="EUR"]')).toBeVisible();
    await expect(
      ownerPage.locator('[data-capture-currency="EUR"] [data-col="amount"]'),
    ).toContainText('€');
    await expect(
      ownerPage.locator(
        '[data-refund-row="PROVIDER:ONLINE"][data-currency="EUR"] [data-col="amount"]',
      ),
    ).toContainText('€');

    // CSV keeps TRY and EUR on separate rows.
    const downloading = ownerPage.waitForEvent('download');
    await ownerPage.getByTestId('day-end-csv-btn').click();
    const download = await downloading;
    const csv = readFileSync(await download.path())
      .subarray(3)
      .toString('utf8');
    expect(csv).toContain('CAPTURES;captured;PROVIDER;ONLINE;TRY;1;');
    expect(csv).toContain('CAPTURES;requested;PROVIDER;ONLINE;TRY;1;');
    expect(csv).toContain('CAPTURES;captured;PROVIDER;ONLINE;EUR;1;');
    expect(csv).toContain('CAPTURES;requested;PROVIDER;ONLINE;EUR;0;0,00;');
    expect(csv).toContain('REFUND;completed;PROVIDER;ONLINE;EUR;1;');

    // O-2 (decision 66): open visit refuses branch currency switch (409 CURRENCY_LOCKED); once all
    // visits close with no payment/refund in flight, switch to EUR succeeds even with unpaid TRY
    // debt, and historical TRY/EUR figures remain intact.
    const branchBefore = await panelApi<{ version: number; currency: string }>(
      ownerPage,
      'GET',
      `/branches/${pt.branchId}`,
    );
    const whileOpen = await panelApi<{ message: string }>(
      ownerPage,
      'PATCH',
      `/branches/${pt.branchId}`,
      {
        ifMatch: branchBefore.data.version,
        body: { currency: 'EUR' },
      },
    );
    expect(whileOpen.status).toBe(409);
    expect(whileOpen.data.message).toBe('CURRENCY_LOCKED');

    const openVisits = await panelApi<{ visits: { id: string; version: number }[] }>(
      ownerPage,
      'GET',
      `/branches/${pt.branchId}/visits`,
    );
    for (const v of openVisits.data.visits) {
      const closed = await panelApi(ownerPage, 'POST', `/visits/${v.id}/close`, {
        ifMatch: v.version,
        body: { reason: 'currency test', force: true },
      });
      expect(closed.status).toBe(200);
    }
    const branch = await panelApi<{ version: number; currency: string }>(
      ownerPage,
      'GET',
      `/branches/${pt.branchId}`,
    );
    const switched = await panelApi<{ currency: string }>(
      ownerPage,
      'PATCH',
      `/branches/${pt.branchId}`,
      {
        ifMatch: branch.data.version,
        body: { currency: 'EUR' },
      },
    );
    expect(switched.status).toBe(200);
    expect(switched.data.currency).toBe('EUR');
    const afterRep = await panelApi<{
      captures: { currency: string; count: number; requestedCount: number }[];
      settlements: { source: string; currency: string }[];
      refunds: { source: string; currency: string }[];
      refundDebt: { currency: string; amountMinor: number }[];
    }>(ownerPage, 'GET', `/branches/${pt.branchId}/day-report`);
    expect(afterRep.data.captures).toContainEqual(
      expect.objectContaining({ currency: 'TRY', count: 1, requestedCount: 1 }),
    );
    expect(afterRep.data.captures).toContainEqual(
      expect.objectContaining({ currency: 'EUR', count: 1, requestedCount: 0 }),
    );
    expect(afterRep.data.settlements).toContainEqual(
      expect.objectContaining({ source: 'PROVIDER', currency: 'TRY' }),
    );
    expect(afterRep.data.refunds).toContainEqual(
      expect.objectContaining({ source: 'PROVIDER', currency: 'EUR' }),
    );
    expect(afterRep.data.refundDebt).toContainEqual(expect.objectContaining({ currency: 'TRY' }));
  });

  test('F-6 (412): concurrent resolve refreshes both findings list and day-end summary in place', async ({
    ownerPage,
    browser,
    viewport,
    isMobile,
    hasTouch,
  }) => {
    test.setTimeout(150_000);
    const pt = await setupOnlinePoint(ownerPage, uniqueTag('pay-res412'));
    const guest = await openGuestContext(browser, viewport, isMobile, hasTouch);
    let roundId: string;
    try {
      const order = await placeGuestOrder(guest.page, pt.guestUrl, {
        products: ['iced-latte', 'espresso'],
        payment: 'PAY_LATER',
      });
      roundId = order.id;
      await guest.page.getByTestId('back-to-menu').click();
      await payWholeBillOnline(guest.page, pt.qrToken, 'REFUND_UNKNOWN_THEN_NOT_FOUND');
    } finally {
      await guest.ctx.close();
    }
    const paymentId = await onlyPaymentId(ownerPage, pt.branchId);
    const voided = await voidRoundLine(ownerPage, pt.branchId, roundId, 1, 'İade 412 testi');
    const detail = await panelApi<{ version: number }>(ownerPage, 'GET', `/payments/${paymentId}`);
    const created = await panelApi<{ id: string }>(
      ownerPage,
      'POST',
      `/payments/${paymentId}/refunds`,
      {
        ifMatch: detail.data.version,
        idempotencyKey: randomUUID(),
        body: { amountMinor: voided, reason: '412 testi' },
      },
    );
    expect(created.status).toBe(201);

    const finding = await waitForFinding(
      ownerPage,
      `paymentId=${paymentId}`,
      (f) => f.kind === 'REFUND_UNRESOLVED' && f.refundId === created.data.id,
    );

    await ownerPage.goto('/gun-sonu');
    await ownerPage.getByTestId('day-end-branch-select').selectOption(pt.branchId);
    const row = ownerPage.getByTestId(`finding-row-${finding.id}`);
    await expect(row).toBeVisible({ timeout: 15_000 });
    await expect(
      ownerPage
        .getByTestId('day-end-pending-refunds')
        .locator('[data-currency="TRY"][data-refund-state="UNKNOWN"]'),
    ).toBeVisible();

    // Open the resolve dialog (captures stale refund version), then resolve concurrently via API.
    await ownerPage.getByTestId(`finding-resolve-btn-${finding.id}`).click();
    await expect(ownerPage.getByTestId('resolve-refund-dialog')).toBeVisible();
    const curPay = await panelApi<{ refunds: { id: string; version: number }[] }>(
      ownerPage,
      'GET',
      `/payments/${paymentId}`,
    );
    const curRef = curPay.data.refunds.find((r) => r.id === created.data.id)!;
    const other = await panelApi(ownerPage, 'POST', `/refunds/${curRef.id}/resolve`, {
      ifMatch: curRef.version,
      body: { outcome: 'SUCCEEDED', reason: 'Başka oturum çözdü' },
    });
    expect(other.status).toBe(200);

    // Submitting the stale dialog gets 412 -> dialog closes and summary refreshes in place.
    await ownerPage.getByTestId('resolve-outcome-select').selectOption('FAILED');
    await ownerPage.getByTestId('resolve-reason-input').fill('Eski oturum denemesi');
    await ownerPage.getByTestId('resolve-submit-btn').click();
    await expect(ownerPage.getByTestId('resolve-refund-dialog')).toHaveCount(0, {
      timeout: 15_000,
    });
    await expect(row).toHaveAttribute('data-finding-closed', 'true', { timeout: 15_000 });
    await expect(ownerPage.getByTestId('day-end-pending-refunds')).toHaveText('0', {
      timeout: 15_000,
    });
    await expect(
      ownerPage.locator(
        '[data-refund-row="PROVIDER:ONLINE"][data-currency="TRY"] [data-col="count"]',
      ),
    ).toHaveText('1', { timeout: 15_000 });
  });
});
