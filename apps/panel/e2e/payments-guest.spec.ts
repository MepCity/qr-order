import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import {
  captureStart,
  merchantOfSession,
  openBill,
  payButtonAmount,
  recordRequests,
  requestHeaders,
  setMerchantDelay,
  simulatorReference,
} from './guest-pay-helpers';
import { minorFromTurkish, openOpsRoute, placeGuestOrder } from './ops-helpers';
import {
  completeOnSimulator,
  openGuestContext,
  setupOnlinePoint,
  simulatorEnv,
  uniqueTag,
} from './pay-helpers';

const returnState = (page: Page) => page.getByTestId('pay-return-page').locator('section');

/** (e)'s slow provider: under the service's 10 s timeout, so its OPEN call ends normally. */
const SLOW_PROVIDER_MS = 6_000;

test.describe('Online payments — guest flows', () => {
  test('(a) two guests: "only mine" pays only own rounds, the other guest still owes theirs', async ({
    ownerPage,
    browser,
    viewport,
    isMobile,
    hasTouch,
  }) => {
    test.setTimeout(120_000);
    const pt = await setupOnlinePoint(ownerPage, uniqueTag('pay-own'));
    const guestA = await openGuestContext(browser, viewport, isMobile, hasTouch);
    const guestB = await openGuestContext(browser, viewport, isMobile, hasTouch);
    try {
      const orderA = await placeGuestOrder(guestA.page, pt.guestUrl, { products: ['iced-latte'] });
      await guestA.page.getByTestId('back-to-menu').click();
      const orderB = await placeGuestOrder(guestB.page, pt.guestUrl, { products: ['espresso'] });
      await guestB.page.getByTestId('back-to-menu').click();

      await openBill(guestA.page);
      await expect(guestA.page.getByTestId('bill-others-line')).toBeVisible({ timeout: 10_000 });
      await guestA.page.getByTestId('bill-scope-own').check();
      expect(await payButtonAmount(guestA.page)).toBe(orderA.totalMinor);
      const started = await captureStart(guestA.page, () =>
        guestA.page.getByTestId('bill-pay-submit').click(),
      );
      expect(started.status).toBe(201);
      expect(started.body).toEqual({ scope: 'OWN', amountMinor: orderA.totalMinor, exact: true });
      const paymentId = started.payment.id;

      await completeOnSimulator(guestA.page, 'SUCCESS', pt.qrToken);
      await expect(returnState(guestA.page)).toHaveAttribute('data-payment-state', 'CAPTURED', {
        timeout: 15_000,
      });

      // Guest B (once the reread bill shows A's payment): their own round is untouched and
      // still offered in full.
      await openBill(guestB.page);
      await expect
        .poll(
          async () =>
            minorFromTurkish(await guestB.page.getByTestId('bill-table-payable').innerText()),
          { timeout: 15_000 },
        )
        .toBe(orderB.totalMinor);
      expect(minorFromTurkish(await guestB.page.getByTestId('bill-own-payable').innerText())).toBe(
        orderB.totalMinor,
      );
      await guestB.page.getByTestId('bill-scope-own').check();
      expect(await payButtonAmount(guestB.page)).toBe(orderB.totalMinor);

      // The panel shows exactly this payment (by id) and only A's round settled.
      await openOpsRoute(ownerPage, '/odemeler', pt.branchId);
      const row = ownerPage.getByTestId(`payment-row-${paymentId}`);
      await expect(row).toBeVisible({ timeout: 15_000 });
      await row.click();
      await expect(ownerPage.getByTestId('payment-detail')).toBeVisible({ timeout: 15_000 });
      expect(
        minorFromTurkish(await ownerPage.getByTestId('payment-detail-captured').innerText()),
      ).toBe(orderA.totalMinor);

      await openOpsRoute(ownerPage, '/operasyon/adisyonlar', pt.branchId);
      const visits = ownerPage.locator('[data-testid^="visit-row-"]');
      await expect(visits).toHaveCount(1, { timeout: 15_000 });
      await visits.click();
      await expect(ownerPage.getByTestId(`round-settlements-${orderA.id}`)).toBeVisible({
        timeout: 15_000,
      });
      await expect(ownerPage.getByTestId(`round-settlements-${orderB.id}`)).toHaveCount(0);
      expect(minorFromTurkish(await ownerPage.getByTestId('visit-due').innerText())).toBe(
        orderB.totalMinor,
      );
    } finally {
      await guestA.ctx.close();
      await guestB.ctx.close();
    }
  });

  test('(e) back button asks instead of redirecting; cancel in PENDING and in CREATED', async ({
    ownerPage,
    browser,
    viewport,
    isMobile,
    hasTouch,
  }) => {
    test.setTimeout(150_000);
    const pt = await setupOnlinePoint(ownerPage, uniqueTag('pay-cancel'));
    const guest = await openGuestContext(browser, viewport, isMobile, hasTouch);
    const page = guest.page;
    let merchantId: string | null = null;
    let slowUntil = 0;
    try {
      const order = await placeGuestOrder(page, pt.guestUrl, { products: ['iced-latte'] });
      await page.getByTestId('back-to-menu').click();
      await openBill(page);
      await page.getByTestId('bill-pay-submit').click();
      const { origin } = simulatorEnv();
      await page.waitForURL((u) => u.origin === origin, { timeout: 15_000 });
      const ref = simulatorReference(page);
      merchantId = await merchantOfSession(ref);

      // Back: the storefront asks, it does not push the guest to the provider again.
      await page.goBack();
      await page.waitForURL((u) => u.pathname.startsWith('/q/'), { timeout: 15_000 });
      const waiting = page.getByTestId('pay-waiting');
      await expect(waiting).toHaveAttribute('data-phase', 'resume', { timeout: 15_000 });
      await expect(waiting).toHaveAttribute('data-payment-state', 'PENDING');
      await expect(page).toHaveURL(/\/q\//);

      // "Continue" opens the same provider page; back asks again.
      await page.getByTestId('pay-continue-btn').click();
      await page.waitForURL((u) => u.origin === origin, { timeout: 15_000 });
      expect(simulatorReference(page)).toBe(ref);
      await page.goBack();
      await expect(waiting).toHaveAttribute('data-phase', 'resume', { timeout: 15_000 });

      // Cancel in PENDING: asked, followed until it ends.
      await page.getByTestId('pay-cancel-btn').click();
      await expect(page.getByTestId('pay-terminal-status')).toHaveAttribute(
        'data-payment-state',
        'CANCELLED',
        { timeout: 30_000 },
      );
      await expect(page).toHaveURL(/\/q\//);

      // Cancel in CREATED: the provider is slow, the session is not opened yet.
      await setMerchantDelay(merchantId, SLOW_PROVIDER_MS);
      await page.getByTestId('bill-scope-own').check();
      slowUntil = Date.now() + SLOW_PROVIDER_MS;
      const started = await captureStart(page, () => page.getByTestId('bill-pay-submit').click());
      expect(started.status).toBe(201);
      expect(started.payment.state).toBe('CREATED');
      expect(started.body).toEqual({ scope: 'OWN', amountMinor: order.totalMinor, exact: true });
      await expect(waiting).toHaveAttribute('data-phase', 'waiting', { timeout: 10_000 });
      await expect(waiting).toHaveAttribute('data-payment-state', 'CREATED');
      await page.getByTestId('pay-cancel-btn').click();
      await expect(page.getByTestId('pay-terminal-status')).toHaveAttribute(
        'data-payment-state',
        'CANCELLED',
        { timeout: 15_000 },
      );
      await expect(page).toHaveURL(/\/q\//);
    } finally {
      if (merchantId) await setMerchantDelay(merchantId, 0);
      // The service's slow OPEN for the cancelled payment is still running (nothing shows when it
      // ends); the next test's payment would wait behind it. Let it finish first.
      const left = slowUntil + 1_000 - Date.now();
      if (left > 0) await page.waitForTimeout(left);
      await guest.ctx.close();
    }
  });

  test('(f+g) the QR token never leaves in a URL or referrer; sessionless return', async ({
    ownerPage,
    browser,
    viewport,
    isMobile,
    hasTouch,
  }) => {
    test.setTimeout(90_000);
    const pt = await setupOnlinePoint(ownerPage, uniqueTag('pay-nonotify'));
    const guest = await openGuestContext(browser, viewport, isMobile, hasTouch);
    const stranger = await openGuestContext(browser, viewport, isMobile, hasTouch);
    try {
      await placeGuestOrder(guest.page, pt.guestUrl, { products: ['iced-latte'] });
      await guest.page.getByTestId('back-to-menu').click();
      const { origin } = simulatorEnv();
      const providerRequests = recordRequests(guest.page, '/pay/');
      const payRequests = recordRequests(guest.page, '/api/v1/pay/');
      await openBill(guest.page);
      await guest.page.getByTestId('bill-pay-submit').click();

      const returnUrl = await completeOnSimulator(guest.page, 'NOTIFY_NEVER', pt.qrToken);
      await expect(returnState(guest.page)).toHaveAttribute('data-payment-state', 'CAPTURED', {
        timeout: 15_000,
      });
      await expect(guest.page.getByTestId('pay-return-back-to-menu')).toBeVisible();

      // The provider page was opened without a referrer; the return address carries no token.
      const opened = (await requestHeaders(providerRequests)).filter(
        (r) => new URL(r.url).origin === origin && r.method === 'GET',
      );
      expect(opened.length).toBeGreaterThan(0);
      for (const r of opened) {
        expect(r.url).not.toContain(pt.qrToken);
        expect(r.headers.referer ?? '').toBe('');
      }
      expect(returnUrl).toMatch(/\/odeme\/[A-Za-z0-9_-]{43}$/);
      expect(returnUrl).not.toContain(pt.qrToken);

      // The return page asks the API with the session in headers, never in the address.
      const asked = (await requestHeaders(payRequests)).filter((r) => r.method === 'GET');
      expect(asked.length).toBeGreaterThan(0);
      for (const r of asked) {
        expect(new URL(r.url).pathname).toMatch(/^\/api\/v1\/pay\/[A-Za-z0-9_-]{43}$/);
        expect(new URL(r.url).search).toBe('');
        expect(r.url).not.toContain(pt.qrToken);
        expect(r.headers['x-qr-token']).toBe(pt.qrToken);
        expect(r.headers.authorization).toMatch(/^Bearer \S+$/);
        expect(r.headers.referer ?? '').not.toContain(pt.qrToken);
      }

      // The same return address on a device without the session: state only, no headers.
      const strangerRequests = recordRequests(stranger.page, '/api/v1/pay/');
      await stranger.page.goto(returnUrl);
      await expect(returnState(stranger.page)).toHaveAttribute('data-payment-state', 'CAPTURED', {
        timeout: 15_000,
      });
      await expect(stranger.page.getByTestId('pay-return-rescan-hint')).toBeVisible();
      await expect(stranger.page.getByTestId('pay-return-back-to-menu')).toHaveCount(0);
      expect(stranger.page.url()).not.toContain(pt.qrToken);
      const strangerAsked = await requestHeaders(strangerRequests);
      expect(strangerAsked.length).toBeGreaterThan(0);
      for (const r of strangerAsked) {
        expect(r.headers['x-qr-token']).toBeUndefined();
        expect(r.headers.authorization).toBeUndefined();
      }
    } finally {
      await guest.ctx.close();
      await stranger.ctx.close();
    }
  });
});
