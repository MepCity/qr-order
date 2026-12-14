import { expect, test } from './fixtures';
import { createMemberContext, openOpsRoute, placeGuestOrder, setupOpsPoint } from './ops-helpers';

test.describe('operations core flow, inbox approval/rejection, withdraw, and manual settlement', () => {
  test('(a) guest orders -> live board within 3 s -> preparing -> ready -> pass -> served', async ({
    browser,
    ownerPage,
    baseURL,
    viewport,
    isMobile,
    hasTouch,
  }, info) => {
    test.setTimeout(90_000);
    const tag = `a-${info.project.name}-${Date.now().toString(36)}`;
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
      await openOpsRoute(mgr.page, '/operasyon/istasyon', pt.branchId);
      const order = await placeGuestOrder(guestPage, pt.guestUrl);
      const ofRound = `[data-round-id="${order.id}"]`;

      // This round's ticket arrives on station board via SSE without reload within 3 s.
      const card = mgr.page.getByTestId('board-col-NEW').locator(ofRound);
      await expect(card).toBeVisible({ timeout: 3_000 });
      await expect(card).toContainText(pt.pointLabel);

      const liveStatus = guestPage.getByTestId('receipt-live-status');
      await expect(liveStatus).toHaveAttribute('data-status', 'RECEIVED', { timeout: 15_000 });

      // Advance NEW -> IN_PROGRESS.
      await card.locator('[data-testid^="advance-ticket-"]').click();
      const inProgCard = mgr.page.getByTestId('board-col-IN_PROGRESS').locator(ofRound);
      await expect(inProgCard).toBeVisible();
      await expect(liveStatus).toHaveAttribute('data-status', 'PREPARING', { timeout: 15_000 });

      // Advance IN_PROGRESS -> READY.
      await inProgCard.locator('[data-testid^="advance-ticket-"]').click();
      await expect(mgr.page.getByTestId('board-col-READY').locator(ofRound)).toBeVisible();
      await expect(liveStatus).toHaveAttribute('data-status', 'READY', { timeout: 15_000 });

      // Open pass board and mark SERVED.
      await openOpsRoute(mgr.page, '/operasyon/servis', pt.branchId);
      const passTicket = mgr.page.locator('[data-testid^="pass-ticket-"]').first();
      await expect(passTicket).toBeVisible();
      await passTicket.locator('[data-testid^="serve-ticket-"]').click();
      await expect(mgr.page.locator('[data-testid^="pass-ticket-"]')).toHaveCount(0);

      // Guest observes SERVED and polite announcement.
      await expect(liveStatus).toHaveAttribute('data-status', 'SERVED', { timeout: 15_000 });
      await expect(guestPage.getByTestId('order-status-live')).toContainText('Servis edildi');
    } finally {
      await guestCtx.close();
      await mgr.close();
    }
  });

  test('(b)+(c) staff approval inbox: accept to board, reject with reason, and guest withdraw', async ({
    browser,
    ownerPage,
    baseURL,
    viewport,
    isMobile,
    hasTouch,
  }, info) => {
    test.setTimeout(90_000);
    const tag = `bc-${info.project.name}-${Date.now().toString(36)}`;
    const pt = await setupOpsPoint(ownerPage, tag, {
      ordering: { staffApproval: true },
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
      await openOpsRoute(mgr.page, '/operasyon/gelen', pt.branchId);

      // Round 1: accept from inbox.
      const { id: r1 } = await placeGuestOrder(guestPage, pt.guestUrl);
      const r1Card = mgr.page.getByTestId(`inbox-round-${r1}`);
      await expect(r1Card).toBeVisible({ timeout: 5_000 });
      await mgr.page.getByTestId(`accept-round-${r1}`).click();
      await expect(r1Card).toHaveCount(0);

      // Round 2: reject with reason -> guest sees REJECTED + exact reason.
      await guestPage.getByTestId('back-to-menu').click();
      const { id: r2 } = await placeGuestOrder(guestPage, pt.guestUrl, { navigate: false });
      const r2Card = mgr.page.getByTestId(`inbox-round-${r2}`);
      await expect(r2Card).toBeVisible({ timeout: 5_000 });
      await mgr.page.getByTestId(`reject-round-${r2}`).click();
      await mgr.page.getByTestId('reason-dialog-input').fill('Malzeme tükendi');
      await mgr.page.getByTestId('reason-dialog-submit').click();
      await expect(r2Card).toHaveCount(0);

      await expect(guestPage.getByTestId('receipt-live-status')).toHaveAttribute(
        'data-status',
        'REJECTED',
        { timeout: 15_000 },
      );
      await expect(guestPage.getByTestId('receipt-live-reason')).toContainText('Malzeme tükendi');

      // (c) Round 3: guest withdraws before acceptance -> disappears from inbox.
      await guestPage.getByTestId('back-to-menu').click();
      const { id: r3 } = await placeGuestOrder(guestPage, pt.guestUrl, { navigate: false });
      const r3Card = mgr.page.getByTestId(`inbox-round-${r3}`);
      await expect(r3Card).toBeVisible({ timeout: 5_000 });

      await expect(guestPage.getByTestId('receipt-withdraw-btn')).toBeVisible({ timeout: 15_000 });
      await guestPage.getByTestId('receipt-withdraw-btn').click();
      await guestPage.getByTestId('withdraw-confirm-accept').click();

      await expect(guestPage.getByTestId('receipt-live-status')).toHaveAttribute(
        'data-status',
        'WITHDRAWN',
      );
      await expect(r3Card).toHaveCount(0, { timeout: 5_000 });

      // Accepted round 1 is on the station board; the rejected and withdrawn rounds are not.
      await openOpsRoute(mgr.page, '/operasyon/istasyon', pt.branchId);
      const newCol = mgr.page.getByTestId('board-col-NEW');
      await expect(newCol.locator(`[data-round-id="${r1}"]`)).toBeVisible();
      await expect(newCol.locator(`[data-round-id="${r1}"]`)).toContainText(pt.pointLabel);
      await expect(
        mgr.page.locator(`[data-round-id="${r2}"], [data-round-id="${r3}"]`),
      ).toHaveCount(0);
    } finally {
      await guestCtx.close();
      await mgr.close();
    }
  });

  test('(g) manual settlement of AWAITING_PAYMENT round releases ticket to station board', async ({
    browser,
    ownerPage,
    baseURL,
    viewport,
    isMobile,
    hasTouch,
  }, info) => {
    const tag = `g-${info.project.name}-${Date.now().toString(36)}`;
    const pt = await setupOpsPoint(ownerPage, tag, {
      ordering: { staffApproval: false },
      payment: { methods: ['ONLINE'] },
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
      await openOpsRoute(mgr.page, '/operasyon/gelen', pt.branchId);
      const { id: roundId } = await placeGuestOrder(guestPage, pt.guestUrl, { payment: 'ONLINE' });
      const roundCard = mgr.page.getByTestId(`inbox-round-${roundId}`);
      await expect(roundCard).toBeVisible({ timeout: 5_000 });
      await expect(roundCard).toHaveAttribute('data-round-state', 'AWAITING_PAYMENT');

      await mgr.page.getByTestId(`settle-round-${roundId}`).click();
      await expect(mgr.page.getByTestId('settle-manual-disclaimer')).toBeVisible();
      await expect(mgr.page.getByTestId('settle-amount')).toHaveAttribute('readonly', '');
      await mgr.page.getByTestId('settle-method').selectOption('CARD_TERMINAL');
      await mgr.page.getByTestId('settle-ref').fill('POS-402');
      await mgr.page.getByTestId('settle-submit').click();
      await expect(roundCard).toHaveCount(0);

      await openOpsRoute(mgr.page, '/operasyon/istasyon', pt.branchId);
      await expect(
        mgr.page.getByTestId('board-col-NEW').locator(`[data-round-id="${roundId}"]`),
      ).toBeVisible();
    } finally {
      await guestCtx.close();
      await mgr.close();
    }
  });
});
