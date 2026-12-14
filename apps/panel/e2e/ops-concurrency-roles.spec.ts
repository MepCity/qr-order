import { expect, test } from './fixtures';
import {
  createMemberContext,
  minorFromTurkish,
  openOpsRoute,
  placeGuestOrder,
  setupOpsPoint,
} from './ops-helpers';
import { probeStreams, probedStreams } from './stream-probe';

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

      const order = await placeGuestOrder(guestPage, pt.guestUrl);
      const ofRound = `[data-round-id="${order.id}"]`;

      const p1Card = mgr.page.getByTestId('board-col-NEW').locator(ofRound);
      const p2Card = page2.getByTestId('board-col-NEW').locator(ofRound);
      await expect(p1Card).toBeVisible({ timeout: 5_000 });
      await expect(p2Card).toBeVisible({ timeout: 5_000 });

      holdBoard = true;
      await p1Card.locator('[data-testid^="advance-ticket-"]').click();
      await expect(mgr.page.getByTestId('board-col-IN_PROGRESS').locator(ofRound)).toBeVisible();

      holdBoard = false;
      await p2Card.locator('[data-testid^="advance-ticket-"]').click();
      await expect(page2.getByTestId('error-banner')).toContainText('Başka bir cihaz güncelledi');
      await expect(page2.getByTestId('board-col-IN_PROGRESS').locator(ofRound)).toBeVisible();
    } finally {
      await guestCtx.close();
      await ctx2.close();
      await mgr.close();
    }
  });

  test('(e) stream interruption shows reconnecting, resumes from Last-Event-ID back to live', async ({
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
    await probeStreams(mgr.page);

    const guestCtx = await browser.newContext();
    const guestPage = await guestCtx.newPage();
    try {
      await openOpsRoute(mgr.page, '/operasyon/istasyon', pt.branchId);
      const conn = mgr.page.getByTestId('connection-status');
      await expect(conn).toHaveAttribute('data-mode', 'live');
      await expect(conn).toContainText('Canlı');

      // A first order arrives live; its events are what the panel has seen.
      const first = await placeGuestOrder(guestPage, pt.guestUrl);
      await expect(
        mgr.page.getByTestId('board-col-NEW').locator(`[data-round-id="${first.id}"]`),
      ).toBeVisible({ timeout: 5_000 });
      const seenIds = (await probedStreams(mgr.page)).flatMap((s) => s.eventIds);
      expect(seenIds.length).toBeGreaterThan(0);
      await guestPage.getByTestId('back-to-menu').click();

      blockStream = true;
      await mgr.ctx.setOffline(true);
      await mgr.ctx.setOffline(false);
      await expect(conn).toHaveAttribute('data-mode', 'reconnecting', { timeout: 10_000 });
      await expect(conn).toContainText('Yeniden bağlanıyor');

      const missed = await placeGuestOrder(guestPage, pt.guestUrl, { navigate: false });

      blockStream = false;
      await expect(conn).toHaveAttribute('data-mode', 'live', { timeout: 15_000 });
      await expect(conn).toContainText('Canlı');
      const newCol = mgr.page.getByTestId('board-col-NEW');
      await expect(newCol.locator(`[data-round-id="${missed.id}"]`)).toBeVisible({
        timeout: 10_000,
      });
      await expect(newCol.locator(`[data-round-id="${first.id}"]`)).toHaveCount(1);

      // The reopened stream resumed after the last change the panel had (Last-Event-ID) and
      // replayed only what it missed: the second order's changes, none it had already seen.
      const reopened = (await probedStreams(mgr.page)).filter((s) => s.status === 200).at(-1)!;
      expect(reopened.lastEventId).not.toBeNull();
      const resumeFrom = Number(reopened.lastEventId);
      expect(resumeFrom).toBeGreaterThanOrEqual(Math.max(...seenIds));
      await expect
        .poll(async () => (await probedStreams(mgr.page)).at(-1)!.eventIds.length, {
          timeout: 5_000,
        })
        .toBeGreaterThan(0);
      const replayed = (await probedStreams(mgr.page)).filter((s) => s.status === 200).at(-1)!;
      expect(replayed.eventIds.every((id) => id > resumeFrom)).toBe(true);
      expect(replayed.eventIds.some((id) => seenIds.includes(id))).toBe(false);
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
      // Two lines, iced latte then espresso; after the void only the first line is owed.
      expect(order.items).toHaveLength(2);
      const [latte, espresso] = order.items;
      expect(order.totalMinor).toBe(
        latte!.unitMinor * latte!.quantity + espresso!.unitMinor * espresso!.quantity,
      );
      const remainingMinor = latte!.unitMinor * latte!.quantity;
      const receiptTotal = guestPage.getByTestId('receipt-total');
      expect(minorFromTurkish(await receiptTotal.innerText())).toBe(order.totalMinor);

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
        .locator(`[data-round-id="${order.id}"]`);
      await expect(newCard).toBeVisible();
      await expect(newCard.locator('[data-testid^="cancel-ticket-"]')).toBeVisible();
      await newCard.locator('[data-testid^="advance-ticket-"]').click();

      const startedForStaff = staff.page
        .getByTestId('board-col-IN_PROGRESS')
        .locator(`[data-round-id="${order.id}"]`);
      await expect(startedForStaff).toBeVisible();
      await expect(startedForStaff.locator('[data-testid^="cancel-ticket-"]')).toHaveCount(0);
      await expect(startedForStaff.locator('[data-testid^="void-item-"]')).toHaveCount(0);

      // MANAGER voids item 2 (espresso) on the started ticket with a reason.
      await openOpsRoute(manager.page, '/operasyon/istasyon', pt.branchId);
      const startedForMgr = manager.page
        .getByTestId('board-col-IN_PROGRESS')
        .locator(`[data-round-id="${order.id}"]`);
      await expect(startedForMgr).toBeVisible();
      await startedForMgr.locator('[data-testid^="void-item-"]').nth(1).click();
      await manager.page.getByTestId('reason-dialog-input').fill('Kalem kalmadı');
      await manager.page.getByTestId('reason-dialog-submit').click();
      await expect(startedForMgr.locator('[data-item-status="VOIDED"]')).toHaveCount(1);

      // Guest total reflects the voided item to the cent (item 2 removed).
      await expect
        .poll(async () => minorFromTurkish(await receiptTotal.innerText()), { timeout: 15_000 })
        .toBe(remainingMinor);
    } finally {
      await guestCtx.close();
      await staff.close();
      await manager.close();
    }
  });
});
