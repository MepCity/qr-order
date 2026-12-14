import { expect, test } from './fixtures';
import { panelApi } from './helpers';
import {
  createMemberContext,
  minorFromTurkish,
  openOpsRoute,
  placeGuestOrder,
  setupOpsPoint,
} from './ops-helpers';

test.describe('operations waiter calls, stock-outs, and checks (visits)', () => {
  test('(h) waiter call appears on pass board, ack/done/withdraw work, disabled point hides buttons', async ({
    browser,
    ownerPage,
    baseURL,
    viewport,
    isMobile,
    hasTouch,
  }, info) => {
    const tag = `h-${info.project.name}-${Date.now().toString(36)}`;
    const ptOn = await setupOpsPoint(ownerPage, `${tag}-on`, { service: { callWaiter: true } });
    const ptOff = await setupOpsPoint(ownerPage, `${tag}-off`, { service: { callWaiter: false } });

    const mgr = await createMemberContext(ownerPage, browser, 'MANAGER', tag, {
      baseURL,
      viewport,
      isMobile,
      hasTouch,
    });
    const guestCtx = await browser.newContext();
    const guestPage = await guestCtx.newPage();
    try {
      await openOpsRoute(mgr.page, '/operasyon/servis', ptOn.branchId);

      // Disabled point: waiter/bill call controls must be absent.
      await guestPage.goto(ptOff.guestUrl);
      await expect(guestPage.getByTestId('service-call-bar')).toHaveCount(0);
      await expect(guestPage.getByTestId('call-waiter-btn')).toHaveCount(0);
      await expect(guestPage.getByTestId('call-bill-btn')).toHaveCount(0);

      // Enabled point: guest calls waiter -> pass board shows it -> ack -> done.
      await guestPage.goto(ptOn.guestUrl);
      await guestPage.getByTestId('call-waiter-btn').click();
      await expect(guestPage.getByTestId('call-status-WAITER')).toContainText('İletildi');

      const waiterCard = mgr.page.locator('[data-testid^="call-card-"]').first();
      await expect(waiterCard).toBeVisible({ timeout: 5_000 });
      await expect(waiterCard).toHaveAttribute('data-call-state', 'OPEN');
      await waiterCard.locator('[data-testid^="ack-call-"]').click();
      await expect(waiterCard).toHaveAttribute('data-call-state', 'ACKNOWLEDGED');

      // The guest learns that staff saw the call (its status poll), also after a reload.
      const waiterChip = guestPage.getByTestId('call-status-WAITER');
      await expect(waiterChip).toContainText('Görüldü', { timeout: 10_000 });
      await guestPage.reload();
      await expect(waiterChip).toContainText('Görüldü', { timeout: 10_000 });

      await waiterCard.locator('[data-testid^="done-call-"]').click();
      await expect(mgr.page.locator('[data-testid^="call-card-"]')).toHaveCount(0);
      // Done: the chip goes away on the guest side too, and the button is back.
      await expect(waiterChip).toHaveCount(0, { timeout: 10_000 });
      await expect(guestPage.getByTestId('call-waiter-btn')).toBeVisible();

      // Guest asks for bill then withdraws it -> disappears from pass board.
      await guestPage.getByTestId('call-bill-btn').click();
      await expect(guestPage.getByTestId('call-status-BILL')).toBeVisible();
      await expect(mgr.page.locator('[data-testid^="call-card-"]')).toHaveCount(1, {
        timeout: 5_000,
      });
      await guestPage.getByTestId('withdraw-call-BILL').click();
      await expect(guestPage.getByTestId('call-bill-btn')).toBeVisible();
      await expect(mgr.page.locator('[data-testid^="call-card-"]')).toHaveCount(0, {
        timeout: 5_000,
      });
    } finally {
      await guestCtx.close();
      await mgr.close();
    }
  });

  test('(i) stock-out makes product unavailable and refuses ordering; clearing restores availability', async ({
    browser,
    ownerPage,
    baseURL,
    viewport,
    isMobile,
    hasTouch,
  }, info) => {
    const tag = `i-${info.project.name}-${Date.now().toString(36)}`;
    const pt = await setupOpsPoint(ownerPage, tag, {
      ordering: { staffApproval: false },
      payment: { methods: ['PAY_LATER'] },
    });

    const mgr = await createMemberContext(ownerPage, browser, 'MANAGER', tag, {
      baseURL,
      viewport,
      isMobile,
      hasTouch,
    });
    const guestCtx = await browser.newContext();
    const guestPage = await guestCtx.newPage();
    try {
      await guestPage.goto(pt.guestUrl);
      await guestPage.getByTestId('search').fill('espresso');
      await guestPage.getByTestId('quick-add-espresso').click();
      await expect(guestPage.getByTestId('view-cart')).toBeVisible();

      await openOpsRoute(mgr.page, '/operasyon/istasyon', pt.branchId);
      await mgr.page.getByTestId('stockout-product-select').selectOption('espresso');
      await mgr.page.getByTestId('stockout-submit-btn').click();
      await expect(mgr.page.getByTestId('stockout-row-espresso')).toBeVisible();

      await guestPage.getByTestId('view-cart').click();
      await guestPage.getByTestId('payment-PAY_LATER').click();
      const orderRes = guestPage.waitForResponse(
        (r) => r.request().method() === 'POST' && new URL(r.url()).pathname.endsWith('/orders'),
      );
      await guestPage.getByTestId('submit-order').click();
      expect((await orderRes).status()).toBe(409);
      await expect(guestPage.getByTestId('receipt')).toHaveCount(0);

      await guestPage.goto(pt.guestUrl);
      await guestPage.getByTestId('search').fill('espresso');
      await expect(guestPage.getByTestId('product-espresso')).toBeVisible();
      await expect(guestPage.getByTestId('quick-add-espresso')).toHaveCount(0);

      await mgr.page.getByTestId('stockout-clear-espresso').click();
      await expect(mgr.page.getByTestId('stockout-row-espresso')).toHaveCount(0);

      await guestPage.reload();
      await guestPage.getByTestId('search').fill('espresso');
      await expect(guestPage.getByTestId('quick-add-espresso')).toBeVisible();
    } finally {
      await guestCtx.close();
      await mgr.close();
    }
  });

  test('(j) checks totals match rounds, close refused while busy, closes when served, fresh guest sees no old rounds', async ({
    browser,
    ownerPage,
    baseURL,
    viewport,
    isMobile,
    hasTouch,
  }, info) => {
    const tag = `j-${info.project.name}-${Date.now().toString(36)}`;
    const pt = await setupOpsPoint(ownerPage, tag, {
      ordering: { staffApproval: false },
      payment: { methods: ['PAY_LATER'] },
    });

    const mgr = await createMemberContext(ownerPage, browser, 'MANAGER', tag, {
      baseURL,
      viewport,
      isMobile,
      hasTouch,
    });
    const guest1Ctx = await browser.newContext();
    const guest1Page = await guest1Ctx.newPage();
    try {
      const order = await placeGuestOrder(guest1Page, pt.guestUrl, { products: ['iced-latte'] });

      await openOpsRoute(mgr.page, '/operasyon/adisyonlar', pt.branchId);
      const visitRow = mgr.page.locator('[data-testid^="visit-row-"]').first();
      await expect(visitRow).toBeVisible();
      await visitRow.click();

      const spend = mgr.page.getByTestId('visit-spend');
      await expect(spend).toBeVisible();
      expect(minorFromTurkish(await spend.innerText())).toBe(order.totalMinor);
      expect(minorFromTurkish(await mgr.page.getByTestId('visit-due').innerText())).toBe(
        order.totalMinor,
      );

      // The confirmation names the check it closes: its point and its round count.
      await mgr.page.getByTestId('close-visit-btn').click();
      await expect(mgr.page.getByTestId('reason-dialog-target')).toHaveText(
        `Etkilenecek: ${pt.pointLabel} · 1 tur`,
      );
      await mgr.page.getByTestId('reason-dialog-input').fill('Erken kapama');
      await mgr.page.getByTestId('reason-dialog-submit').click();
      await expect(mgr.page.getByTestId('error-banner')).toContainText('adisyon kapatılamaz');

      const board = await panelApi<{ tickets: { id: string; version: number }[] }>(
        ownerPage,
        'GET',
        `/branches/${pt.branchId}/board`,
      );
      const ticket = board.data.tickets[0]!;
      for (let v = ticket.version; v < ticket.version + 3; v++) {
        const adv = await panelApi(ownerPage, 'POST', `/tickets/${ticket.id}/advance`, {
          ifMatch: v,
        });
        expect(adv.status).toBe(200);
      }

      await mgr.page.getByTestId('close-visit-btn').click();
      await mgr.page.getByTestId('reason-dialog-input').fill('Kasa kapaması');
      await mgr.page.getByTestId('reason-dialog-submit').click();
      await expect(mgr.page.locator('[data-testid^="visit-row-"]')).toHaveCount(0);
    } finally {
      await guest1Ctx.close();
      await mgr.close();
    }

    const guest2Ctx = await browser.newContext();
    const guest2Page = await guest2Ctx.newPage();
    try {
      await guest2Page.goto(pt.guestUrl);
      await expect(guest2Page.getByTestId('orders-pill')).toHaveCount(0);
      await placeGuestOrder(guest2Page, pt.guestUrl, { navigate: false });
      await guest2Page.getByTestId('back-to-menu').click();
      await expect(guest2Page.getByTestId('orders-pill')).toContainText('(1)');
    } finally {
      await guest2Ctx.close();
    }
  });
});
