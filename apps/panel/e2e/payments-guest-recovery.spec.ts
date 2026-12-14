import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { openBill } from './guest-pay-helpers';
import { panelApi } from './helpers';
import { placeGuestOrder } from './ops-helpers';
import {
  completeOnSimulator,
  findRoundDetail,
  openGuestContext,
  setupOnlinePoint,
  uniqueTag,
} from './pay-helpers';

const returnState = (page: Page) => page.getByTestId('pay-return-page').locator('section');

/** Intercepts POST /payments: either commits on server then drops response, or aborts before server. */
async function interceptFirstPost(page: Page, forwardFirst: boolean) {
  let postCount = 0;
  await page.route('**/api/v1/q/*/payments', async (route) => {
    if (route.request().method() === 'POST') {
      postCount++;
      if (postCount === 1) {
        if (forwardFirst) expect((await route.fetch()).status()).toBe(201);
        await route.abort('failed');
        return;
      }
    }
    await route.continue();
  });
  return () => postCount;
}

test.describe('Online payments — guest recovery & scope safety (F-4, F-5, O-3)', () => {
  test('F-4: lost POST /payments response after server commit recovers on reload with one payment', async ({
    ownerPage,
    browser,
    viewport,
    isMobile,
    hasTouch,
  }) => {
    test.setTimeout(150_000);
    const pt = await setupOnlinePoint(ownerPage, uniqueTag('pay-lost'));
    const guest = await openGuestContext(browser, viewport, isMobile, hasTouch);
    try {
      await placeGuestOrder(guest.page, pt.guestUrl, { products: ['iced-latte'] });
      await guest.page.getByTestId('back-to-menu').click();
      await openBill(guest.page);

      const posts = await interceptFirstPost(guest.page, true);
      await guest.page.getByTestId('bill-pay-submit').click();
      await expect.poll(posts, { timeout: 15_000 }).toBe(1);

      // Reload immediately (simulating a tab refresh while sessionStorage has key but no paymentId).
      await guest.page.reload();

      // Recovery adopts from bill.payments without auto-resending POST /payments or auto-redirecting.
      const waitBox = guest.page.getByTestId('pay-waiting');
      await expect(waitBox).toBeVisible({ timeout: 20_000 });
      await expect(guest.page.getByTestId('pay-continue-btn')).toBeVisible({ timeout: 15_000 });
      await expect(guest.page.getByTestId('pay-cancel-btn')).toBeVisible();
      expect(posts()).toBe(1);

      const list = await panelApi<{ items: { id: string; state: string }[] }>(
        ownerPage,
        'GET',
        `/branches/${pt.branchId}/payments`,
      );
      expect(list.status).toBe(200);
      expect(list.data.items).toHaveLength(1);
      const paymentId = list.data.items[0]!.id;
      await expect(waitBox).toHaveAttribute('data-payment-id', paymentId);

      // Even if all stored payment attempt keys are gone, reloading still adopts the open payment.
      await guest.page.evaluate(() => {
        for (const k of Object.keys(sessionStorage)) {
          if (k.startsWith('qr:pay-')) sessionStorage.removeItem(k);
        }
      });
      await guest.page.reload();
      await expect(guest.page.getByTestId('pay-waiting')).toBeVisible({ timeout: 20_000 });
      await expect(guest.page.getByTestId('pay-waiting')).toHaveAttribute(
        'data-payment-id',
        paymentId,
      );
      await expect(guest.page.getByTestId('pay-continue-btn')).toBeVisible({ timeout: 15_000 });

      // Guest can continue and finish that exact single payment on the simulator.
      await guest.page.getByTestId('pay-continue-btn').click();
      await completeOnSimulator(guest.page, 'SUCCESS', pt.qrToken);
      await expect(returnState(guest.page)).toHaveAttribute('data-payment-state', 'CAPTURED', {
        timeout: 15_000,
      });

      const afterList = await panelApi<{ items: { id: string; state: string }[] }>(
        ownerPage,
        'GET',
        `/branches/${pt.branchId}/payments`,
      );
      expect(afterList.data.items).toHaveLength(1);
      expect(afterList.data.items[0]).toMatchObject({ id: paymentId, state: 'CAPTURED' });
    } finally {
      await guest.ctx.close();
    }
  });

  test('F-4b: guest can cancel an adopted open payment after lost start response', async ({
    ownerPage,
    browser,
    viewport,
    isMobile,
    hasTouch,
  }) => {
    test.setTimeout(150_000);
    const pt = await setupOnlinePoint(ownerPage, uniqueTag('pay-lost-cancel'));
    const guest = await openGuestContext(browser, viewport, isMobile, hasTouch);
    try {
      await placeGuestOrder(guest.page, pt.guestUrl, { products: ['espresso'] });
      await guest.page.getByTestId('back-to-menu').click();
      await openBill(guest.page);

      const posts = await interceptFirstPost(guest.page, true);
      await guest.page.getByTestId('bill-pay-submit').click();
      await expect.poll(posts, { timeout: 15_000 }).toBe(1);
      await guest.page.reload();

      await expect(guest.page.getByTestId('pay-cancel-btn')).toBeVisible({ timeout: 20_000 });
      await guest.page.getByTestId('pay-cancel-btn').click();
      await expect(guest.page.getByTestId('pay-terminal-status')).toHaveAttribute(
        'data-payment-state',
        'CANCELLED',
        { timeout: 20_000 },
      );
      await expect(guest.page.getByTestId('bill-pay-submit')).toBeVisible({ timeout: 15_000 });
    } finally {
      await guest.ctx.close();
    }
  });

  test('O-3: start request that never reached the server opens nothing on reload and shows normal pay screen', async ({
    ownerPage,
    browser,
    viewport,
    isMobile,
    hasTouch,
  }) => {
    test.setTimeout(120_000);
    const pt = await setupOnlinePoint(ownerPage, uniqueTag('pay-never-sent'));
    const guest = await openGuestContext(browser, viewport, isMobile, hasTouch);
    try {
      await placeGuestOrder(guest.page, pt.guestUrl, { products: ['espresso'] });
      await guest.page.getByTestId('back-to-menu').click();
      await openBill(guest.page);

      const posts = await interceptFirstPost(guest.page, false);
      await guest.page.getByTestId('bill-pay-submit').click();
      await expect.poll(posts, { timeout: 15_000 }).toBe(1);

      // Reload: must NOT resend POST /payments; must drop unsaved attempt and show normal pay screen.
      await guest.page.reload();
      await openBill(guest.page);
      await expect(guest.page.getByTestId('bill-pay-submit')).toBeVisible({ timeout: 15_000 });
      await expect(guest.page.getByTestId('bill-pay-submit')).toBeEnabled();
      await expect(guest.page.getByTestId('pay-waiting')).toHaveCount(0);
      expect(posts()).toBe(1);

      const hasStoredAttempt = await guest.page.evaluate(() =>
        Object.keys(sessionStorage).some((k) => k.startsWith('qr:pay-attempt:')),
      );
      expect(hasStoredAttempt).toBe(false);

      const list = await panelApi<{ items: { id: string }[] }>(
        ownerPage,
        'GET',
        `/branches/${pt.branchId}/payments`,
      );
      expect(list.status).toBe(200);
      expect(list.data.items).toHaveLength(0);
    } finally {
      await guest.ctx.close();
    }
  });

  test('F-5: when only-mine becomes unavailable, choice clears instead of widening to whole table', async ({
    ownerPage,
    browser,
    viewport,
    isMobile,
    hasTouch,
  }) => {
    test.setTimeout(120_000);
    const pt = await setupOnlinePoint(ownerPage, uniqueTag('pay-scope'));
    const guestA = await openGuestContext(browser, viewport, isMobile, hasTouch);
    const guestB = await openGuestContext(browser, viewport, isMobile, hasTouch);
    try {
      const orderA = await placeGuestOrder(guestA.page, pt.guestUrl, { products: ['iced-latte'] });
      await guestA.page.getByTestId('back-to-menu').click();
      await placeGuestOrder(guestB.page, pt.guestUrl, { products: ['espresso'] });
      await guestB.page.getByTestId('back-to-menu').click();

      // Guest A opens bill: "only mine" is selected by default.
      await openBill(guestA.page);
      await expect(guestA.page.getByTestId('bill-scope-own')).toBeChecked();
      await expect(guestA.page.getByTestId('bill-pay-submit')).toBeEnabled();

      // Another transaction settles Guest A's round while Guest B's round remains unpaid.
      const roundA = await findRoundDetail(ownerPage, pt.branchId, orderA.id);
      const settled = await panelApi(ownerPage, 'POST', `/rounds/${orderA.id}/settlement`, {
        ifMatch: roundA.version,
        body: { method: 'CASH', amountMinor: orderA.totalMinor },
      });
      expect(settled.status).toBe(200);

      // Wait for Guest A's bill sheet to refresh (10s interval) without closing the sheet.
      await expect(guestA.page.getByTestId('bill-scope-own')).toHaveCount(0, { timeout: 20_000 });
      await expect(guestA.page.getByTestId('bill-scope-table')).not.toBeChecked();
      await expect(guestA.page.getByTestId('bill-scope-custom')).not.toBeChecked();
      await expect(guestA.page.getByTestId('bill-scope-cleared')).toBeVisible();
      await expect(guestA.page.getByTestId('bill-pay-submit')).toBeDisabled();

      // Explicitly selecting "whole table" clears the notice and enables paying.
      await guestA.page.getByTestId('bill-scope-table').check();
      await expect(guestA.page.getByTestId('bill-scope-cleared')).toHaveCount(0);
      await expect(guestA.page.getByTestId('bill-pay-submit')).toBeEnabled();
    } finally {
      await guestA.ctx.close();
      await guestB.ctx.close();
    }
  });
});
