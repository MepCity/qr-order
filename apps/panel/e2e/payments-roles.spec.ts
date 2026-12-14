import { randomUUID } from 'node:crypto';
import { expect, test } from './fixtures';
import { panelApi } from './helpers';
import { createMemberContext, openOpsRoute, placeGuestOrder } from './ops-helpers';
import {
  findRoundDetail,
  openGuestContext,
  setupOnlinePoint,
  uniqueTag,
  voidRoundLine,
} from './pay-helpers';

test.describe('Online payments — STAFF access (l)', () => {
  test('(l) STAFF: no payment screens or refund control, and the API refuses by request', async ({
    ownerPage,
    browser,
    baseURL,
    viewport,
    isMobile,
    hasTouch,
  }) => {
    test.setTimeout(120_000);
    await ownerPage.goto('/');
    const ctxOptions = { baseURL, viewport, isMobile, hasTouch };
    const staff = await createMemberContext(
      ownerPage,
      browser,
      'STAFF',
      uniqueTag('pay-staff'),
      ctxOptions,
    );
    const manager = await createMemberContext(
      ownerPage,
      browser,
      'MANAGER',
      uniqueTag('pay-mgr'),
      ctxOptions,
    );
    const guest = await openGuestContext(browser, viewport, isMobile, hasTouch);
    try {
      await staff.page.goto('/');
      await expect(staff.page.locator('nav a[href="/odemeler"]')).toHaveCount(0);
      await expect(staff.page.locator('nav a[href="/gun-sonu"]')).toHaveCount(0);
      await expect(staff.page.locator('nav a[href="/ayarlar/odeme"]')).toHaveCount(0);
      await staff.page.goto('/odemeler');
      await expect(staff.page.getByTestId('payments-no-permission')).toBeVisible();
      await staff.page.goto('/gun-sonu');
      await expect(staff.page.getByTestId('day-end-no-permission')).toBeVisible();
      await staff.page.goto('/ayarlar/odeme');
      await expect(staff.page.getByTestId('payment-account-no-permission')).toBeVisible();

      // A round settled in cash, then a line voided: it owes a refund, which a manager may make.
      const pt = await setupOnlinePoint(ownerPage, uniqueTag('pay-staff-chk'));
      const order = await placeGuestOrder(guest.page, pt.guestUrl, {
        products: ['iced-latte', 'espresso'],
        payment: 'PAY_LATER',
      });
      const round = await findRoundDetail(ownerPage, pt.branchId, order.id);
      const settled = await panelApi(ownerPage, 'POST', `/rounds/${order.id}/settlement`, {
        ifMatch: round.version,
        body: { method: 'CASH', amountMinor: order.totalMinor },
      });
      expect(settled.status).toBe(200);
      const voided = await voidRoundLine(ownerPage, pt.branchId, order.id, 1, 'Rol denemesi');
      const visits = await panelApi<{ visits: { id: string }[] }>(
        ownerPage,
        'GET',
        `/branches/${pt.branchId}/visits`,
      );
      const visitId = visits.data.visits[0]!.id;

      await openOpsRoute(manager.page, '/operasyon/adisyonlar', pt.branchId);
      await manager.page.getByTestId(`visit-row-${visitId}`).click();
      await expect(manager.page.getByTestId(`detail-manual-refund-${order.id}`)).toBeVisible({
        timeout: 15_000,
      });

      await openOpsRoute(staff.page, '/operasyon/adisyonlar', pt.branchId);
      await staff.page.getByTestId(`visit-row-${visitId}`).click();
      await expect(staff.page.getByTestId(`round-refund-debt-${order.id}`)).toBeVisible({
        timeout: 15_000,
      });
      await expect(staff.page.getByTestId(`detail-manual-refund-${order.id}`)).toHaveCount(0);
      await expect(staff.page.getByTestId('visit-online-payments')).toHaveCount(0);

      // The API refuses STAFF itself, whatever the screens show.
      const fresh = await findRoundDetail(ownerPage, pt.branchId, order.id);
      const refusals = [
        await panelApi(staff.page, 'GET', `/branches/${pt.branchId}/payments`),
        await panelApi(staff.page, 'GET', `/branches/${pt.branchId}/payments?visitId=${visitId}`),
        await panelApi(staff.page, 'GET', `/branches/${pt.branchId}/day-report`),
        await panelApi(staff.page, 'GET', '/findings'),
        await panelApi(staff.page, 'GET', '/payment-account'),
        await panelApi(staff.page, 'POST', `/payments/${randomUUID()}/refunds`, {
          ifMatch: 1,
          body: { amountMinor: 100, reason: 'Rol denemesi' },
        }),
        await panelApi(staff.page, 'POST', `/rounds/${order.id}/manual-refund`, {
          ifMatch: fresh.version,
          body: { method: 'CASH', amountMinor: voided, reason: 'Rol denemesi' },
        }),
      ];
      expect(refusals.map((r) => r.status)).toEqual([403, 403, 403, 403, 403, 403, 403]);
      const after = await findRoundDetail(ownerPage, pt.branchId, order.id);
      expect(after.version).toBe(fresh.version);
    } finally {
      await guest.ctx.close();
      await manager.close();
      await staff.close();
    }
  });
});
