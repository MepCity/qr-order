import { randomUUID } from 'node:crypto';
import { e2eCredentials, expect, signIn, test } from './fixtures';
import { captureAtSimulator, startForeignSession, waitForFinding } from './finding-helpers';
import { panelApi } from './helpers';
import { placeGuestOrder } from './ops-helpers';
import {
  createSimulatorMerchant,
  onlyPaymentId,
  openGuestContext,
  payWholeBillOnline,
  setupOnlinePoint,
  uniqueTag,
  voidRoundLine,
  withFileLock,
} from './pay-helpers';

// Y-1 and O-3 (G closing review): findings the payments service writes reach the day-end screen.
test.describe('Online payments — findings of the payments service on the day-end screen', () => {
  test('an unknown refund left to staff is listed on its day and resolved there', async ({
    ownerPage,
    browser,
    viewport,
    isMobile,
    hasTouch,
  }) => {
    test.setTimeout(150_000);
    const pt = await setupOnlinePoint(ownerPage, uniqueTag('pay-unres'));
    const guest = await openGuestContext(browser, viewport, isMobile, hasTouch);
    let roundId: string;
    try {
      const order = await placeGuestOrder(guest.page, pt.guestUrl, {
        products: ['iced-latte', 'espresso'],
        payment: 'PAY_LATER',
      });
      roundId = order.id;
      await guest.page.getByTestId('back-to-menu').click();
      // The simulator loses the answer to this payment's first refund (it stays UNKNOWN); the
      // lab's adapter cannot look refunds up, so the service leaves it to staff at once.
      await payWholeBillOnline(guest.page, pt.qrToken, 'REFUND_UNKNOWN_THEN_NOT_FOUND');
    } finally {
      await guest.ctx.close();
    }
    const paymentId = await onlyPaymentId(ownerPage, pt.branchId);
    // Void line 2 (espresso): the round now owes the guest a refund.
    const voided = await voidRoundLine(ownerPage, pt.branchId, roundId, 1, 'Misafir vazgeçti');
    const detail = await panelApi<{ version: number }>(ownerPage, 'GET', `/payments/${paymentId}`);
    const refund = await panelApi<{ id: string; state: string }>(
      ownerPage,
      'POST',
      `/payments/${paymentId}/refunds`,
      {
        ifMatch: detail.data.version,
        idempotencyKey: randomUUID(),
        body: { amountMinor: voided, reason: 'Ürün iptali iadesi' },
      },
    );
    expect(refund.status).toBe(201);

    // Written by the payments service without a day: the database dates it by the refund.
    const finding = await waitForFinding(
      ownerPage,
      `paymentId=${paymentId}`,
      (f) => f.kind === 'REFUND_UNRESOLVED' && f.refundId === refund.data.id,
    );
    const report = await panelApi<{ businessDay: string }>(
      ownerPage,
      'GET',
      `/branches/${pt.branchId}/day-report`,
    );
    expect(finding).toMatchObject({
      branchId: pt.branchId,
      businessDay: report.data.businessDay,
      refundState: 'UNKNOWN',
    });

    await ownerPage.goto('/gun-sonu');
    await ownerPage.getByTestId('day-end-branch-select').selectOption(pt.branchId);
    const row = ownerPage.getByTestId(`finding-row-${finding.id}`);
    await expect(row).toBeVisible({ timeout: 15_000 });
    await expect(row).toHaveAttribute('data-finding-kind', 'REFUND_UNRESOLVED');
    await expect(row).toHaveAttribute('data-finding-closed', 'false');
    await expect(row).toContainText('Sonucu bilinmeyen iade');
    // F-6: before resolving, the day-end summary shows the UNKNOWN refund under pendingRefunds.
    await expect(
      ownerPage
        .getByTestId('day-end-pending-refunds')
        .locator('[data-currency="TRY"][data-refund-state="UNKNOWN"]'),
    ).toBeVisible();
    await expect(ownerPage.getByTestId('day-end-refunds')).toHaveCount(0);

    await ownerPage.getByTestId(`finding-resolve-btn-${finding.id}`).click();
    await expect(ownerPage.getByTestId('resolve-refund-dialog')).toBeVisible();
    await ownerPage.getByTestId('resolve-outcome-select').selectOption('SUCCEEDED');
    await ownerPage.getByTestId('resolve-reason-input').fill('Sağlayıcı panelinde iade görüldü');
    await ownerPage.getByTestId('resolve-submit-btn').click();
    await expect(ownerPage.getByTestId('resolve-refund-dialog')).toHaveCount(0, {
      timeout: 15_000,
    });
    await expect(row).toHaveAttribute('data-finding-closed', 'true', { timeout: 15_000 });
    await expect(ownerPage.getByTestId(`finding-closed-${finding.id}`)).toBeVisible();
    await expect(ownerPage.getByTestId(`finding-resolve-btn-${finding.id}`)).toHaveCount(0);
    // F-6: without reloading the page, the day-end summary refreshes in place for the same day.
    await expect(ownerPage.getByTestId('day-end-pending-refunds')).toHaveText('0', {
      timeout: 15_000,
    });
    await expect(
      ownerPage.locator(
        '[data-refund-row="PROVIDER:ONLINE"][data-currency="TRY"] [data-col="count"]',
      ),
    ).toHaveText('1', { timeout: 15_000 });

    // The refund is settled by staff, with the reason; the finding reads closed in the API too.
    const after = await panelApi<{
      refunds: { id: string; state: string; resolutionReason: string | null }[];
    }>(ownerPage, 'GET', `/payments/${paymentId}`);
    expect(after.data.refunds.find((r) => r.id === refund.data.id)).toMatchObject({
      state: 'SUCCEEDED',
      resolutionReason: 'Sağlayıcı panelinde iade görüldü',
    });
    const closed = await waitForFinding(
      ownerPage,
      `paymentId=${paymentId}`,
      (f) => f.id === finding.id,
    );
    expect(closed.refundState).toBe('SUCCEEDED');
  });

  test('a capture the provider reports for no payment of ours shows in the account section', async ({
    browser,
    baseURL,
    viewport,
    isMobile,
    hasTouch,
  }) => {
    test.setTimeout(150_000);
    const { ornek } = e2eCredentials().owners;
    // Örnek's one payment account is shared with payments-admin.spec.ts (i): never at once.
    await withFileLock('ornek-payment-account', async () => {
      const ctx = await browser.newContext({
        ...(baseURL ? { baseURL } : {}),
        ...(viewport ? { viewport } : {}),
        isMobile,
        hasTouch,
      });
      const page = await ctx.newPage();
      try {
        await signIn(page, ornek.email, ornek.password);
        const merchant = await createSimulatorMerchant();
        const current = await panelApi<{ account: { version: number } | null }>(
          page,
          'GET',
          '/payment-account',
        );
        expect(current.status).toBe(200);
        const saved = await panelApi<{ id: string; version: number }>(
          page,
          'PUT',
          '/payment-account',
          {
            ...(current.data.account ? { ifMatch: current.data.account.version } : {}),
            body: { provider: 'SIMULATOR', mode: 'TEST', credential: merchant },
          },
        );
        expect(saved.status).toBe(200);
        try {
          const reference = await startForeignSession(merchant, saved.data.id);
          await captureAtSimulator(reference);

          // The notification is genuine (signed by the merchant) but names no payment of ours:
          // MISSING_LOCAL, about the account alone (no branch, no day).
          const finding = await waitForFinding(
            page,
            'level=account&limit=100',
            (f) => f.kind === 'MISSING_LOCAL' && f.providerRef === reference,
          );
          expect(finding).toMatchObject({ branchId: null, businessDay: null });

          await page.goto('/gun-sonu');
          const section = page.getByTestId('day-end-account-findings');
          await expect(section).toBeVisible({ timeout: 15_000 });
          await expect(section).toContainText('Ödeme hesabının bulguları');
          const row = page.getByTestId(`account-finding-row-${finding.id}`);
          await expect(row).toBeVisible({ timeout: 15_000 });
          await expect(row).toHaveAttribute('data-finding-kind', 'MISSING_LOCAL');
          await expect(row).toContainText('Bizde kaydı yok');
          await expect(row).toContainText(reference);
          // Not a finding of the branch and day shown above it.
          await expect(page.getByTestId(`finding-row-${finding.id}`)).toHaveCount(0);
        } finally {
          const now = await panelApi<{ account: { version: number } | null }>(
            page,
            'GET',
            '/payment-account',
          );
          if (now.data.account)
            await panelApi(page, 'POST', '/payment-account/disable', {
              ifMatch: now.data.account.version,
            });
        }
      } finally {
        await ctx.close();
      }
    });
  });
});
