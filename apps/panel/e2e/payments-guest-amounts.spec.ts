import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import {
  captureStart,
  expectPayButtonAmount,
  expectReadablePayButtons,
  expectShownMinor,
  openBill,
  payButtonAmount,
} from './guest-pay-helpers';
import { placeGuestOrder } from './ops-helpers';
import {
  completeOnSimulator,
  openGuestContext,
  setupOnlinePoint,
  simulatorEnv,
  uniqueTag,
} from './pay-helpers';

/** How the storefront writes an amount for typing in Turkish: `120`, `120,50`. */
function trInput(minor: number): string {
  const cents = minor % 100;
  return `${Math.floor(minor / 100)}${cents ? ',' + String(cents).padStart(2, '0') : ''}`;
}

const returnState = (page: Page) => page.getByTestId('pay-return-page').locator('section');

// The amount the guest sees is the amount sent; changes are refused and asked again.
test.describe('Online payments — guest amounts', () => {
  test('(b+c) typed amount with a decimal comma, bounds, and another guest seeing it in progress', async ({
    ownerPage,
    browser,
    viewport,
    isMobile,
    hasTouch,
  }) => {
    test.setTimeout(120_000);
    const pt = await setupOnlinePoint(ownerPage, uniqueTag('pay-split'));
    const guestA = await openGuestContext(browser, viewport, isMobile, hasTouch);
    const guestB = await openGuestContext(browser, viewport, isMobile, hasTouch);
    try {
      const orderA = await placeGuestOrder(guestA.page, pt.guestUrl, { products: ['iced-latte'] });
      await guestA.page.getByTestId('back-to-menu').click();
      const orderB = await placeGuestOrder(guestB.page, pt.guestUrl, { products: ['espresso'] });
      await guestB.page.getByTestId('back-to-menu').click();
      await expectReadablePayButtons(guestB.page);
      const combined = orderA.totalMinor + orderB.totalMinor;
      const typed = 1250; // "12,5": above the 10,00 minimum (setupOnlinePoint)

      await openBill(guestA.page);
      await guestA.page.getByTestId('bill-scope-custom').check();
      const input = guestA.page.getByTestId('bill-custom-input');
      // Offered with the whole table, in Turkish notation; an emptied field stays empty.
      await expect(input).toHaveValue(trInput(combined));
      await input.fill('');
      await guestA.page.getByTestId('bill-custom-range').click();
      await expect(input).toHaveValue('');

      // Out of bounds is said on blur, and again on submit (nothing is sent).
      await input.fill('9,99');
      await input.blur();
      await expect(guestA.page.getByTestId('bill-custom-error')).toBeVisible();
      await input.fill(trInput(combined + 1));
      await guestA.page.getByTestId('bill-pay-submit').click();
      await expect(guestA.page.getByTestId('bill-custom-error')).toBeVisible();
      await expect(guestA.page.getByTestId('pay-waiting')).toHaveCount(0);

      // The split helper clamps a share below the minimum up to it.
      await guestA.page.getByTestId('bill-split-toggle').click();
      await guestA.page.getByTestId('bill-split-people').fill('50');
      await guestA.page.getByTestId('bill-split-apply').click();
      await expect(input).toHaveValue('10');

      await input.fill('12,5');
      await input.blur();
      await expect(guestA.page.getByTestId('bill-custom-error')).toHaveCount(0);
      await expectPayButtonAmount(guestA.page, typed);
      const started = await captureStart(guestA.page, () =>
        guestA.page.getByTestId('bill-pay-submit').click(),
      );
      expect(started.status).toBe(201);
      expect(started.body).toEqual({ scope: 'TABLE', amountMinor: typed });
      const { origin } = simulatorEnv();
      await guestA.page.waitForURL((u) => u.origin === origin, { timeout: 15_000 });

      // While A is on the provider page, B sees the hold: owed stays, what can be paid drops.
      await openBill(guestB.page);
      await expect(guestB.page.getByTestId('bill-in-progress')).toBeVisible({ timeout: 15_000 });
      await expectShownMinor(guestB.page, 'bill-table-payable', combined);
      await guestB.page.getByTestId('bill-scope-table').check();
      await expectPayButtonAmount(guestB.page, combined - typed);
      await guestB.page.getByTestId('bill-scope-own').check();
      await expectPayButtonAmount(guestB.page, orderB.totalMinor);
      await guestB.page.getByTestId('bill-scope-custom').check();
      await expect(guestB.page.getByTestId('bill-custom-input')).toHaveValue(
        trInput(combined - typed),
      );

      await completeOnSimulator(guestA.page, 'SUCCESS', pt.qrToken);
      await expect(returnState(guestA.page)).toHaveAttribute('data-payment-state', 'CAPTURED', {
        timeout: 15_000,
      });

      // B pays exactly the rest of the table.
      await guestB.page.getByTestId('bill-scope-table').check();
      await expect
        .poll(() => payButtonAmount(guestB.page), { timeout: 20_000 })
        .toBe(combined - typed);
      await expect(guestB.page.getByTestId('bill-in-progress')).toHaveCount(0, {
        timeout: 20_000,
      });
      const rest = await captureStart(guestB.page, () =>
        guestB.page.getByTestId('bill-pay-submit').click(),
      );
      expect(rest.body).toEqual({ scope: 'TABLE', amountMinor: combined - typed, exact: true });
      await completeOnSimulator(guestB.page, 'SUCCESS', pt.qrToken);
      await expect(returnState(guestB.page)).toHaveAttribute('data-payment-state', 'CAPTURED', {
        timeout: 15_000,
      });
      await guestB.page.getByTestId('pay-return-back-to-menu').click();
      await expect(guestB.page.getByTestId('pay-bill-btn')).toBeHidden({ timeout: 15_000 });
    } finally {
      await guestA.ctx.close();
      await guestB.ctx.close();
    }
  });

  test('a round accepted after the sheet opened: refused as AMOUNT_CHANGED, asked again', async ({
    ownerPage,
    browser,
    viewport,
    isMobile,
    hasTouch,
  }) => {
    test.setTimeout(120_000);
    const pt = await setupOnlinePoint(ownerPage, uniqueTag('pay-changed'));
    const guestA = await openGuestContext(browser, viewport, isMobile, hasTouch);
    const guestB = await openGuestContext(browser, viewport, isMobile, hasTouch);
    try {
      const orderA = await placeGuestOrder(guestA.page, pt.guestUrl, { products: ['iced-latte'] });
      await guestA.page.getByTestId('back-to-menu').click();
      const orderB = await placeGuestOrder(guestB.page, pt.guestUrl, { products: ['espresso'] });
      await guestB.page.getByTestId('back-to-menu').click();

      await openBill(guestB.page);
      await guestB.page.getByTestId('bill-scope-table').check();
      await expect
        .poll(() => payButtonAmount(guestB.page), { timeout: 15_000 })
        .toBe(orderA.totalMinor + orderB.totalMinor);

      // B's screen does not learn of A's new round before B confirms (a slow network): the
      // bill is not reread until B's start is on its way.
      let holdBill = true;
      guestB.page.on('request', (r) => {
        if (r.method() === 'POST' && r.url().endsWith('/payments')) holdBill = false;
      });
      await guestB.page.route('**/api/v1/q/*/bill', (route) =>
        holdBill ? route.abort('failed') : route.continue(),
      );
      // A failed reread keeps the last bill on screen and says so; "retry" asks again.
      await guestB.page.getByTestId('close-sheet').click();
      await openBill(guestB.page);
      const stale = guestB.page.getByTestId('bill-stale');
      await expect(stale).toBeVisible({ timeout: 15_000 });
      const retried = guestB.page.waitForRequest((r) => r.url().endsWith('/bill'));
      await guestB.page.getByTestId('bill-stale-retry').click();
      await retried;
      await expect(stale).toBeVisible();
      await guestB.page.getByTestId('bill-scope-table').check();
      await expectPayButtonAmount(guestB.page, orderA.totalMinor + orderB.totalMinor);
      const orderA2 = await placeGuestOrder(guestA.page, pt.guestUrl, {
        products: ['espresso'],
        navigate: false,
      });
      const fresh = orderA.totalMinor + orderB.totalMinor + orderA2.totalMinor;

      const refused = await captureStart(guestB.page, () =>
        guestB.page.getByTestId('bill-pay-submit').click(),
      );
      expect(refused.status).toBe(409);
      expect(refused.payment.message).toBe('AMOUNT_CHANGED');
      expect(refused.body).toEqual({
        scope: 'TABLE',
        amountMinor: orderA.totalMinor + orderB.totalMinor,
        exact: true,
      });
      await expect(guestB.page.getByTestId('pay-error')).toBeVisible();
      await expect(guestB.page).toHaveURL(/\/q\//);
      await expect.poll(() => payButtonAmount(guestB.page), { timeout: 15_000 }).toBe(fresh);
      await expect(stale).toBeHidden();

      // Asked again, B confirms the new amount.
      const accepted = await captureStart(guestB.page, () =>
        guestB.page.getByTestId('bill-pay-submit').click(),
      );
      expect(accepted.status).toBe(201);
      expect(accepted.body).toEqual({ scope: 'TABLE', amountMinor: fresh, exact: true });
      await completeOnSimulator(guestB.page, 'SUCCESS', pt.qrToken);
      await expect(returnState(guestB.page)).toHaveAttribute('data-payment-state', 'CAPTURED', {
        timeout: 15_000,
      });
    } finally {
      await guestA.ctx.close();
      await guestB.ctx.close();
    }
  });
});
