import { expect, test } from './fixtures';
import { createMemberContext, openOpsRoute, placeGuestOrder, setupOpsPoint } from './ops-helpers';

test.describe('operations concurrency (412), stream interruption, and STAFF/MANAGER roles', () => {
  test('(d) two panel contexts advance same ticket -> one gets 412 message and fresh state', async ({
    browser,
    ownerPage,
    baseURL,
    viewport,
    isMobile,
    hasTouch,
  }, info) => {
    const tag = `d-${info.project.name}-${Date.now().toString(36)}`;
    const pt = await setupOpsPoint(ownerPage, tag, {
      ordering: { staffApproval: false },
      payment: { methods: ['PAY_LATER'] },
    });

    const ctxOpts = { baseURL, viewport, isMobile, hasTouch };
    const mgr = await createMemberContext(ownerPage, browser, 'MANAGER', tag, ctxOpts);
    const mgrState = await mgr.ctx.storageState();
    const ctx2 = await browser.newContext({
      ...(baseURL ? { baseURL } : {}),
      ...(viewport ? { viewport } : {}),
      isMobile,
      hasTouch,
      storageState: mgrState,
    });
    const page2 = await ctx2.newPage();
    let holdBoard = false;
    await page2.route(`**/api/admin/branches/${pt.branchId}/board*`, (route) =>
      holdBoard ? route.abort('failed') : route.continue(),
    );

    const guestCtx = await browser.newContext();
    const guestPage = await guestCtx.newPage();
    try {
      await openOpsRoute(mgr.page, '/operasyon/istasyon', pt.branchId);
      await openOpsRoute(page2, '/operasyon/istasyon', pt.branchId);

      await placeGuestOrder(guestPage, pt.guestUrl);

      const p1Card = mgr.page
        .getByTestId('board-col-NEW')
        .locator('[data-testid^="ticket-card-"]')
        .first();
      const p2Card = page2
        .getByTestId('board-col-NEW')
        .locator('[data-testid^="ticket-card-"]')
        .first();
      await expect(p1Card).toBeVisible({ timeout: 5_000 });
      await expect(p2Card).toBeVisible({ timeout: 5_000 });

      holdBoard = true;
      await p1Card.locator('[data-testid^="advance-ticket-"]').click();
      await expect(
        mgr.page
          .getByTestId('board-col-IN_PROGRESS')
          .locator('[data-testid^="ticket-card-"]')
          .first(),
      ).toBeVisible();

      holdBoard = false;
      await p2Card.locator('[data-testid^="advance-ticket-"]').click();
      await expect(page2.getByTestId('error-banner')).toContainText('Başka bir cihaz güncelledi');
      await expect(
        page2.getByTestId('board-col-IN_PROGRESS').locator('[data-testid^="ticket-card-"]').first(),
      ).toBeVisible();
    } finally {
      await guestCtx.close();
      await ctx2.close();
      await mgr.close();
    }
  });

  test('(e) stream interruption shows reconnecting, converges on restore back to live', async ({
    browser,
    ownerPage,
    baseURL,
    viewport,
    isMobile,
    hasTouch,
  }, info) => {
    test.setTimeout(60_000);
    const tag = `e-${info.project.name}-${Date.now().toString(36)}`;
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
    let blockStream = false;
    await mgr.page.route(`**/api/admin/branches/${pt.branchId}/stream*`, (route) =>
      blockStream ? route.abort('connectionreset') : route.continue(),
    );

    const guestCtx = await browser.newContext();
    const guestPage = await guestCtx.newPage();
    try {
      await openOpsRoute(mgr.page, '/operasyon/istasyon', pt.branchId);
      const conn = mgr.page.getByTestId('connection-status');
      await expect(conn).toHaveAttribute('data-mode', 'live');
      await expect(conn).toContainText('Canlı');

      blockStream = true;
      await mgr.ctx.setOffline(true);
      await mgr.ctx.setOffline(false);
      await expect(conn).toHaveAttribute('data-mode', 'reconnecting', { timeout: 10_000 });
      await expect(conn).toContainText('Yeniden bağlanıyor');

      await placeGuestOrder(guestPage, pt.guestUrl);

      blockStream = false;
      await expect(conn).toHaveAttribute('data-mode', 'live', { timeout: 15_000 });
      await expect(conn).toContainText('Canlı');
      await expect(mgr.page.getByTestId('board-col-NEW')).toContainText(pt.pointLabel, {
        timeout: 10_000,
      });
    } finally {
      await guestCtx.close();
      await mgr.close();
    }
  });

  test('(f) STAFF role gates void/settle/force-close; MANAGER voids started item -> guest updates', async ({
    browser,
    ownerPage,
    baseURL,
    viewport,
    isMobile,
    hasTouch,
  }, info) => {
    test.setTimeout(90_000);
    const tag = `f-${info.project.name}-${Date.now().toString(36)}`;
    const pt = await setupOpsPoint(ownerPage, tag, {
      ordering: { staffApproval: false },
      payment: { methods: ['PAY_LATER'] },
    });

    const ctxOpts = { baseURL, viewport, isMobile, hasTouch };
    const staff = await createMemberContext(ownerPage, browser, 'STAFF', tag, ctxOpts);
    const manager = await createMemberContext(ownerPage, browser, 'MANAGER', tag, ctxOpts);
    const guestCtx = await browser.newContext();
    const guestPage = await guestCtx.newPage();

    try {
      const order = await placeGuestOrder(guestPage, pt.guestUrl, {
        products: ['iced-latte', 'espresso'],
      });
      const initialMajor = String(Math.round(order.totalMinor / 100));
      const remainingMajor = String(
        Math.round(((order.items[0]?.unitMinor ?? 0) * (order.items[0]?.quantity ?? 1)) / 100),
      );
      await expect(guestPage.getByTestId('receipt-total')).toContainText(initialMajor);

      // STAFF cannot see force-close or settle on checks.
      await openOpsRoute(staff.page, '/operasyon/adisyonlar', pt.branchId);
      await staff.page.locator('[data-testid^="visit-row-"]').first().click();
      await expect(staff.page.getByTestId('visit-detail')).toBeVisible();
      await expect(staff.page.getByTestId('force-close-visit-btn')).toHaveCount(0);
      await expect(staff.page.locator('[data-testid^="visit-settle-round-"]')).toHaveCount(0);

      // STAFF sees NEW ticket with void/cancel allowed before starting, then gone once started.
      await openOpsRoute(staff.page, '/operasyon/istasyon', pt.branchId);
      const newCard = staff.page
        .getByTestId('board-col-NEW')
        .locator('[data-testid^="ticket-card-"]')
        .first();
      await expect(newCard).toBeVisible();
      await expect(newCard.locator('[data-testid^="cancel-ticket-"]')).toBeVisible();
      await newCard.locator('[data-testid^="advance-ticket-"]').click();

      const startedForStaff = staff.page
        .getByTestId('board-col-IN_PROGRESS')
        .locator('[data-testid^="ticket-card-"]')
        .first();
      await expect(startedForStaff).toBeVisible();
      await expect(startedForStaff.locator('[data-testid^="cancel-ticket-"]')).toHaveCount(0);
      await expect(startedForStaff.locator('[data-testid^="void-item-"]')).toHaveCount(0);

      // MANAGER voids item 2 (espresso, 100 TRY) on the started ticket with a reason.
      await openOpsRoute(manager.page, '/operasyon/istasyon', pt.branchId);
      const startedForMgr = manager.page
        .getByTestId('board-col-IN_PROGRESS')
        .locator('[data-testid^="ticket-card-"]')
        .first();
      await expect(startedForMgr).toBeVisible();
      await startedForMgr.locator('[data-testid^="void-item-"]').nth(1).click();
      await manager.page.getByTestId('reason-dialog-input').fill('Kalem kalmadı');
      await manager.page.getByTestId('reason-dialog-submit').click();
      await expect(startedForMgr.locator('[data-item-status="VOIDED"]')).toHaveCount(1);

      // Guest total reflects the voided item (item 2 removed).
      await expect(guestPage.getByTestId('receipt-total')).toContainText(remainingMajor, {
        timeout: 15_000,
      });
    } finally {
      await guestCtx.close();
      await staff.close();
      await manager.close();
    }
  });
});
