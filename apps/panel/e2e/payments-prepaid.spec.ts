import { expect, test } from './fixtures';
import { captureStart } from './guest-pay-helpers';
import { openOpsRoute, placeGuestOrder } from './ops-helpers';
import { completeOnSimulator, openGuestContext, setupOnlinePoint, uniqueTag } from './pay-helpers';

test.describe('Online payments — prepaid flow (d)', () => {
  test('(d) prepaid order reaches kitchen only after simulator SUCCESS; DECLINED restores the order lines', async ({
    ownerPage,
    browser,
    viewport,
    isMobile,
    hasTouch,
  }) => {
    test.setTimeout(120_000);
    const pt = await setupOnlinePoint(ownerPage, uniqueTag('pay-prepaid'), {
      payment: { methods: ['ONLINE'], online: true },
    });
    const guest = await openGuestContext(browser, viewport, isMobile, hasTouch);
    const page = guest.page;
    try {
      // Open kitchen/station board before guest orders so we can verify ticket visibility.
      await openOpsRoute(ownerPage, '/operasyon/istasyon', pt.branchId);
      await expect(ownerPage.locator('[data-testid^="ticket-card-"]')).toHaveCount(0);

      // 1) Guest places a prepaid ONLINE order -> stays AWAITING_PAYMENT, NOT on kitchen board.
      const order = await placeGuestOrder(page, pt.guestUrl, {
        products: ['iced-latte', 'iced-latte'],
        payment: 'ONLINE',
      });
      const payNow = page.getByTestId('pay-round-now');
      await expect(payNow).toHaveAttribute('data-amount-minor', String(order.totalMinor), {
        timeout: 15_000,
      });
      await expect(ownerPage.locator('[data-testid^="ticket-card-"]')).toHaveCount(0);

      // 2) DECLINED: the round's exact amount was asked for; the order is not taken.
      const declined = await captureStart(page, () => payNow.click());
      expect(declined.status).toBe(201);
      expect(declined.body).toEqual({
        scope: 'ROUND',
        roundId: order.id,
        amountMinor: order.totalMinor,
        exact: true,
      });
      await completeOnSimulator(page, 'DECLINED', pt.qrToken);
      await expect(page.getByTestId('pay-return-page').locator('section')).toHaveAttribute(
        'data-payment-state',
        'FAILED',
        { timeout: 15_000 },
      );
      await page.getByTestId('pay-return-back-to-menu').click();
      await expect(page.getByTestId('receipt-end-reason')).toBeVisible({ timeout: 15_000 });
      await expect(page.getByTestId('restore-cart-btn')).toBeVisible();
      await expect(ownerPage.locator('[data-testid^="ticket-card-"]')).toHaveCount(0);

      // 3) Something else is already in the bag: restoring asks before replacing it.
      await page.getByTestId('back-to-menu').click();
      await page.getByTestId('quick-add-espresso').click();
      await page.getByTestId('view-cart').click();
      await expect(page.getByTestId('line-espresso')).toBeVisible();
      await page.getByTestId('last-receipt').click();
      await page.getByTestId('restore-cart-btn').click();
      await expect(page.getByTestId('restore-cart-confirm')).toBeVisible();
      await page.getByTestId('restore-cart-keep').click();
      await expect(page.getByTestId('restore-cart-confirm')).toHaveCount(0);
      await page.getByTestId('restore-cart-btn').click();
      await page.getByTestId('restore-cart-replace').click();

      // The bag now holds exactly the declined order's lines.
      await expect(page.getByTestId('submit-order')).toBeVisible({ timeout: 10_000 });
      await expect(page.getByTestId('line-espresso')).toHaveCount(0);
      const restored = page.locator('[data-testid^="line-"]');
      await expect(restored).toHaveCount(1);
      await expect(page.getByTestId('line-iced-latte')).toBeVisible();
      expect(order.items).toHaveLength(1);
      await expect(
        page.getByTestId('line-iced-latte').locator('[role="group"] [aria-live="polite"]'),
      ).toHaveText(String(order.items[0]?.quantity));

      // 4) Sent again and paid -> the ticket reaches the board.
      const resPromise = page.waitForResponse(
        (r) => r.request().method() === 'POST' && new URL(r.url()).pathname.endsWith('/orders'),
      );
      await page.getByTestId('submit-order').click();
      const orderRes = await resPromise;
      expect(orderRes.ok()).toBe(true);
      const again = (await orderRes.json()) as { id: string; totalMinor: number };
      expect(again.totalMinor).toBe(order.totalMinor);
      await expect(page.getByTestId('pay-round-now')).toHaveAttribute(
        'data-amount-minor',
        String(again.totalMinor),
        { timeout: 15_000 },
      );
      await expect(ownerPage.locator('[data-testid^="ticket-card-"]')).toHaveCount(0);

      const paid = await captureStart(page, () => page.getByTestId('pay-round-now').click());
      expect(paid.body).toEqual({
        scope: 'ROUND',
        roundId: again.id,
        amountMinor: again.totalMinor,
        exact: true,
      });
      await completeOnSimulator(page, 'SUCCESS', pt.qrToken);
      await expect(page.getByTestId('pay-return-page').locator('section')).toHaveAttribute(
        'data-payment-state',
        'CAPTURED',
        { timeout: 15_000 },
      );

      // Kitchen board now receives the ticket automatically via live stream.
      await expect(ownerPage.locator('[data-testid^="ticket-card-"]')).toHaveCount(1, {
        timeout: 15_000,
      });
    } finally {
      await guest.ctx.close();
    }
  });
});
