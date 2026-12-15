import { expect, test } from './fixtures';
import { panelApi } from './helpers';
import { minorFromTurkish, openOpsRoute, placeGuestOrder } from './ops-helpers';
import {
  completeOnSimulator,
  onlyPaymentId,
  openGuestContext,
  payWholeBillOnline,
  setupOnlinePoint,
  simulatorEnv,
  uniqueTag,
  voidRoundLine,
} from './pay-helpers';

test.describe('Online payments — panel refund, force settle & double-tap protection (h, k, 7)', () => {
  test('(h) refund after line void: the API’s bound and parts, confirmation names amount & point', async ({
    ownerPage,
    browser,
    viewport,
    isMobile,
    hasTouch,
  }) => {
    test.setTimeout(90_000);
    const pt = await setupOnlinePoint(ownerPage, uniqueTag('pay-refund'));
    const guest = await openGuestContext(browser, viewport, isMobile, hasTouch);
    try {
      const order = await placeGuestOrder(guest.page, pt.guestUrl, {
        products: ['iced-latte', 'espresso'],
        payment: 'PAY_LATER',
      });
      await guest.page.getByTestId('back-to-menu').click();
      await payWholeBillOnline(guest.page, pt.qrToken);
      const paymentId = await onlyPaymentId(ownerPage, pt.branchId);

      // Void line 2 (espresso): the round now owes less than was paid, a refund debt.
      const voided = await voidRoundLine(ownerPage, pt.branchId, order.id, 1, 'Misafir vazgeçti');

      await openOpsRoute(ownerPage, '/odemeler', pt.branchId);
      await ownerPage.getByTestId(`payment-row-${paymentId}`).click();
      await expect(ownerPage.getByTestId('payment-detail')).toHaveAttribute(
        'data-payment-id',
        paymentId,
      );
      await expect(ownerPage.getByTestId('payment-detail-point')).toContainText(pt.pointLabel);
      await expect(ownerPage.getByTestId('open-refund-btn')).toBeVisible({ timeout: 15_000 });
      await ownerPage.getByTestId('open-refund-btn').click();
      await expect(ownerPage.getByTestId('refund-dialog')).toBeVisible();
      // Focus moved into the dialog (the amount field).
      await expect(ownerPage.getByTestId('refund-amount-input')).toBeFocused();
      expect(minorFromTurkish(await ownerPage.getByTestId('refund-max-hint').innerText())).toBe(
        voided,
      );
      // The whole bound sits on the voided round (refundParts from the API).
      const part = ownerPage.locator(`[data-refund-part="${order.id}"]`);
      await expect(part).toHaveCount(1);
      expect(minorFromTurkish(await part.locator('strong').innerText())).toBe(voided);
      await ownerPage.getByTestId('refund-reason-input').fill('Ürün iptali iadesi');
      await ownerPage.getByTestId('refund-continue-btn').click();

      const confirmMsg = await ownerPage.getByTestId('refund-confirm-message').innerText();
      expect(confirmMsg).toContain(pt.pointLabel);
      expect(minorFromTurkish(confirmMsg.replace(pt.pointLabel, ''))).toBe(voided);
      await ownerPage.getByTestId('refund-confirm-btn').click();

      await expect(ownerPage.getByTestId('payment-refunds')).toBeVisible({ timeout: 15_000 });
      await expect
        .poll(
          async () =>
            minorFromTurkish(await ownerPage.getByTestId('payment-detail-refunded').innerText()),
          { timeout: 30_000 },
        )
        .toBe(voided);
      // Nothing left to refund: the API says so and the control is gone.
      await expect(ownerPage.getByTestId('open-refund-btn')).toHaveCount(0);

      // Guest returns to menu and checks updated bill (voided line reflected, nothing due).
      await guest.page.getByTestId('pay-return-back-to-menu').click();
      await guest.page.getByTestId('orders-pill').click();
      await expect(guest.page.getByTestId(`guest-round-total-${order.id}`)).toBeVisible({
        timeout: 15_000,
      });
      expect(
        minorFromTurkish(await guest.page.getByTestId(`guest-round-total-${order.id}`).innerText()),
      ).toBe(order.totalMinor - voided);
    } finally {
      await guest.ctx.close();
    }
  });

  test('(k) double tap on Pay and on Confirm Refund creates exactly one payment and one refund', async ({
    ownerPage,
    browser,
    viewport,
    isMobile,
    hasTouch,
  }) => {
    test.setTimeout(90_000);
    const pt = await setupOnlinePoint(ownerPage, uniqueTag('pay-dbl'));
    const guest = await openGuestContext(browser, viewport, isMobile, hasTouch);
    try {
      const order = await placeGuestOrder(guest.page, pt.guestUrl, {
        products: ['iced-latte'],
        payment: 'PAY_LATER',
      });
      await guest.page.getByTestId('back-to-menu').click();
      await expect(guest.page.getByTestId('pay-bill-btn')).toBeVisible({ timeout: 15_000 });
      await guest.page.getByTestId('pay-bill-btn').click();

      let payPosts = 0;
      guest.page.on('request', (req) => {
        if (req.method() === 'POST' && new URL(req.url()).pathname.endsWith('/payments')) {
          payPosts += 1;
        }
      });
      // The button is disabled until the bill's default amount is chosen; a click on a disabled
      // button would send nothing and prove nothing.
      await expect(guest.page.getByTestId('bill-pay-submit')).toBeEnabled({ timeout: 15_000 });
      await guest.page.getByTestId('bill-pay-submit').evaluate((el) => {
        (el as HTMLButtonElement).click();
        (el as HTMLButtonElement).click();
      });
      await completeOnSimulator(guest.page, 'SUCCESS', pt.qrToken);
      await expect(guest.page.getByTestId('pay-return-page').locator('section')).toHaveAttribute(
        'data-payment-state',
        'CAPTURED',
        { timeout: 15_000 },
      );
      expect(payPosts).toBe(1);
      const paymentId = await onlyPaymentId(ownerPage, pt.branchId);

      // Void line 1 so payment becomes refundable, then double-click refund confirm.
      await voidRoundLine(ownerPage, pt.branchId, order.id, 0, 'Çift dokunuş testi');

      await openOpsRoute(ownerPage, '/odemeler', pt.branchId);
      await ownerPage.getByTestId(`payment-row-${paymentId}`).click();
      await expect(ownerPage.getByTestId('payment-detail')).toHaveAttribute(
        'data-payment-id',
        paymentId,
      );
      await expect(ownerPage.getByTestId('open-refund-btn')).toBeVisible({ timeout: 15_000 });
      await ownerPage.getByTestId('open-refund-btn').click();
      await ownerPage.getByTestId('refund-reason-input').fill('Çift dokunuş testi');
      await ownerPage.getByTestId('refund-continue-btn').click();

      let refundPosts = 0;
      ownerPage.on('request', (req) => {
        if (req.method() === 'POST' && new URL(req.url()).pathname.endsWith('/refunds')) {
          refundPosts += 1;
        }
      });
      await ownerPage.getByTestId('refund-confirm-btn').evaluate((el) => {
        (el as HTMLButtonElement).click();
        (el as HTMLButtonElement).click();
      });
      await expect(ownerPage.getByTestId('payment-refunds')).toBeVisible({ timeout: 15_000 });
      await expect(ownerPage.locator('[data-testid^="payment-refund-"]')).toHaveCount(1);
      expect(refundPosts).toBe(1);
      const detail = await panelApi<{ refunds: unknown[] }>(
        ownerPage,
        'GET',
        `/payments/${paymentId}`,
      );
      expect(detail.data.refunds).toHaveLength(1);
    } finally {
      await guest.ctx.close();
    }
  });

  test('(7) settling by hand while a payment is under way names amount, round and point', async ({
    ownerPage,
    browser,
    viewport,
    isMobile,
    hasTouch,
  }) => {
    test.setTimeout(90_000);
    const pt = await setupOnlinePoint(ownerPage, uniqueTag('pay-force'));
    const guest = await openGuestContext(browser, viewport, isMobile, hasTouch);
    try {
      const order = await placeGuestOrder(guest.page, pt.guestUrl, {
        products: ['iced-latte'],
        payment: 'PAY_LATER',
      });
      await guest.page.getByTestId('back-to-menu').click();
      await expect(guest.page.getByTestId('pay-bill-btn')).toBeVisible({ timeout: 15_000 });
      await guest.page.getByTestId('pay-bill-btn').click();
      await guest.page.getByTestId('bill-pay-submit').click();
      // The guest stays on the provider page: the payment is under way and holds the round.
      const { origin } = simulatorEnv();
      await guest.page.waitForURL((u) => u.origin === origin, { timeout: 15_000 });

      const visits = await panelApi<{ visits: { id: string }[] }>(
        ownerPage,
        'GET',
        `/branches/${pt.branchId}/visits`,
      );
      const visitId = visits.data.visits[0]!.id;
      const visit = await panelApi<{ rounds: { id: string; number: number | null }[] }>(
        ownerPage,
        'GET',
        `/visits/${visitId}`,
      );
      const roundNumber = visit.data.rounds.find((r) => r.id === order.id)!.number;

      await openOpsRoute(ownerPage, '/operasyon/adisyonlar', pt.branchId);
      await ownerPage.getByTestId(`visit-row-${visitId}`).click();
      await expect(ownerPage.getByTestId(`round-payment-in-progress-${order.id}`)).toBeVisible({
        timeout: 15_000,
      });
      const settleBtn = ownerPage.getByTestId(`detail-settle-round-${order.id}`);
      await settleBtn.click();
      await ownerPage.getByTestId('settle-submit').click();

      const dialog = ownerPage.getByTestId('force-settle-dialog');
      await expect(dialog).toBeVisible({ timeout: 15_000 });
      const target = await ownerPage.getByTestId('force-settle-target').innerText();
      expect(target).toContain(pt.pointLabel);
      expect(target).toContain(`Tur #${roundNumber}`);
      expect(minorFromTurkish(target.split(': ').at(-1)!)).toBe(order.totalMinor);

      // Focus starts on Cancel, Tab stays inside the dialog, Escape gives it back to the round.
      await expect(ownerPage.getByTestId('force-settle-cancel-btn')).toBeFocused();
      await ownerPage.keyboard.press('Tab');
      await expect(ownerPage.getByTestId('force-settle-confirm-btn')).toBeFocused();
      await ownerPage.keyboard.press('Tab');
      await expect(ownerPage.getByTestId('force-settle-cancel-btn')).toBeFocused();
      await ownerPage.keyboard.press('Shift+Tab');
      await expect(ownerPage.getByTestId('force-settle-confirm-btn')).toBeFocused();
      await ownerPage.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);
      await expect(settleBtn).toBeFocused();
      const after = await panelApi<{ rounds: { id: string; settlements: unknown[] }[] }>(
        ownerPage,
        'GET',
        `/visits/${visitId}`,
      );
      expect(after.data.rounds.find((r) => r.id === order.id)!.settlements).toHaveLength(0);
    } finally {
      await guest.ctx.close();
    }
  });
});
