import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { Page, Response } from '@playwright/test';
import { e2eCredentials, expect, signIn, test } from './fixtures';
import { panelApi } from './helpers';
import { minorFromTurkish, placeGuestOrder } from './ops-helpers';
import {
  createSimulatorMerchant,
  findRoundDetail,
  openGuestContext,
  payWholeBillOnline,
  setupOnlinePoint,
  uniqueTag,
  voidRoundLine,
  withFileLock,
} from './pay-helpers';

/** Every /payment-account answer of `page`, read in full before any assertion uses it. */
function collectAccountBodies(page: Page): () => Promise<string[]> {
  const pending: Promise<string>[] = [];
  page.on('response', (res: Response) => {
    if (new URL(res.url()).pathname.startsWith('/api/admin/payment-account')) {
      pending.push(res.text().catch(() => ''));
    }
  });
  return () => Promise.all(pending);
}

/** TRY in the Turkish CSV: decimal comma, two digits, no grouping below 1000. */
const csvTry = (minor: number) => (minor / 100).toFixed(2).replace('.', ',');

test.describe('Online payments — account and day-end CSV (i, j)', () => {
  test('(i) payment account: secret never leaks; rotate, automatic retry after TRY_AGAIN, disable', async ({
    browser,
    baseURL,
    viewport,
    isMobile,
    hasTouch,
  }) => {
    test.setTimeout(120_000);
    const { ornek } = e2eCredentials().owners;
    // Both projects change Örnek's one account: never at the same time.
    await withFileLock('ornek-payment-account', async () => {
      const ctx = await browser.newContext({
        ...(baseURL ? { baseURL } : {}),
        ...(viewport ? { viewport } : {}),
        isMobile,
        hasTouch,
      });
      const page = await ctx.newPage();
      try {
        await signIn(page, ornek.email, ornek.password);
        const [m1, m2, m3] = [
          await createSimulatorMerchant(),
          await createSimulatorMerchant(),
          await createSimulatorMerchant(),
        ];
        const bodies = collectAccountBodies(page);
        const secretInput = page.getByTestId('pa-secret-input');

        await page.goto('/ayarlar/odeme');
        await expect(page.getByTestId('payment-account-page')).toBeVisible({ timeout: 15_000 });
        await page.getByTestId('pa-merchant-id-input').fill(m1.merchantId);
        await secretInput.fill(m1.secret);
        await page.getByTestId('pa-save-btn').click();
        await expect(page.getByTestId('success-banner')).toBeVisible({ timeout: 15_000 });
        await expect(page.getByTestId('pa-usable-badge')).toBeVisible();
        await expect(page.getByTestId('pay-account-hook-url')).toHaveText(
          /\/v1\/hooks\/payments\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
        );
        const fp1 = await page.getByTestId('pa-fingerprint').innerText();
        expect(await secretInput.inputValue()).toBe('');

        // Rotate to the second merchant.
        await page.getByTestId('pa-merchant-id-input').fill(m2.merchantId);
        await secretInput.fill(m2.secret);
        await page.getByTestId('pa-save-btn').click();
        await expect
          .poll(() => page.getByTestId('pa-fingerprint').innerText(), { timeout: 15_000 })
          .not.toBe(fp1);
        const fp2 = await page.getByTestId('pa-fingerprint').innerText();

        // A lost race (409 TRY_AGAIN) is resubmitted once by itself with the form's values,
        // after rereading the account; the secret is not asked for again.
        let puts = 0;
        await page.route('**/api/admin/payment-account', async (route) => {
          if (route.request().method() !== 'PUT') return route.fallback();
          puts += 1;
          if (puts === 1) {
            return route.fulfill({
              status: 409,
              headers: { 'retry-after': '1', 'content-type': 'application/json' },
              body: JSON.stringify({ message: 'TRY_AGAIN' }),
            });
          }
          return route.fallback();
        });
        await page.getByTestId('pa-merchant-id-input').fill(m3.merchantId);
        await secretInput.fill(m3.secret);
        await page.getByTestId('pa-save-btn').click();
        await expect
          .poll(() => page.getByTestId('pa-fingerprint').innerText(), { timeout: 15_000 })
          .not.toBe(fp2);
        expect(puts).toBe(2);
        await expect(page.getByTestId('success-banner')).toBeVisible();
        await page.unroute('**/api/admin/payment-account');

        // No secret in the DOM, the field, storage or any answer.
        expect(await secretInput.inputValue()).toBe('');
        const content = await page.content();
        const storage = await page.evaluate(
          () => JSON.stringify(localStorage) + JSON.stringify(sessionStorage),
        );
        const answers = await bodies();
        expect(answers.length).toBeGreaterThan(3);
        for (const secret of [m1.secret, m2.secret, m3.secret]) {
          expect(content).not.toContain(secret);
          expect(storage).not.toContain(secret);
          for (const body of answers) expect(body).not.toContain(secret);
        }

        // Disable with confirmation: focus moves into the dialog and back to its trigger.
        await page.getByTestId('pa-disable-btn').click();
        await expect(page.getByTestId('disable-account-dialog')).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(page.getByTestId('disable-account-dialog')).toHaveCount(0);
        await expect(page.getByTestId('pa-disable-btn')).toBeFocused();
        await page.getByTestId('pa-disable-btn').click();
        await page.getByTestId('pa-disable-confirm-btn').click();
        await expect(page.getByTestId('pa-none')).toBeVisible({ timeout: 15_000 });
        await expect(page.getByTestId('payment-account-history')).toBeVisible();
      } finally {
        await ctx.close();
      }
    });
  });

  test('(j) day-end screen and Turkish CSV carry the scripted day exactly', async ({
    ownerPage,
    browser,
    viewport,
    isMobile,
    hasTouch,
  }) => {
    test.setTimeout(120_000);
    const pt = await setupOnlinePoint(ownerPage, uniqueTag('pay-dayend'));
    const guest = await openGuestContext(browser, viewport, isMobile, hasTouch);
    try {
      // 1. Online: two lines paid online, then one voided and refunded by hand in cash.
      const online = await placeGuestOrder(guest.page, pt.guestUrl, {
        products: ['iced-latte', 'espresso'],
        payment: 'PAY_LATER',
      });
      await guest.page.getByTestId('back-to-menu').click();
      await payWholeBillOnline(guest.page, pt.qrToken);
      const voided = await voidRoundLine(ownerPage, pt.branchId, online.id, 1, 'İade senaryosu');
      const r1 = await findRoundDetail(ownerPage, pt.branchId, online.id);
      const refund = await panelApi(ownerPage, 'POST', `/rounds/${online.id}/manual-refund`, {
        ifMatch: r1.version,
        idempotencyKey: randomUUID(),
        body: { method: 'CASH', amountMinor: voided, reason: 'Kasadan iade' },
      });
      expect(refund.status).toBe(201);

      // 2. Cash: a second order settled at the till.
      await guest.page.getByTestId('pay-return-back-to-menu').click();
      const cash = await placeGuestOrder(guest.page, pt.guestUrl, {
        products: ['espresso'],
        payment: 'PAY_LATER',
        navigate: false,
      });
      const r2 = await findRoundDetail(ownerPage, pt.branchId, cash.id);
      const settled = await panelApi(ownerPage, 'POST', `/rounds/${cash.id}/settlement`, {
        ifMatch: r2.version,
        body: { method: 'CASH', amountMinor: cash.totalMinor },
      });
      expect(settled.status).toBe(200);

      await ownerPage.goto('/gun-sonu');
      await expect(ownerPage.getByTestId('day-end-page')).toBeVisible({ timeout: 15_000 });
      await ownerPage.getByTestId('day-end-branch-select').selectOption(pt.branchId);
      await expect(ownerPage.getByTestId('day-end-summary')).toBeVisible({ timeout: 15_000 });
      const cell = (row: string, col: string) => ownerPage.locator(`${row} [data-col="${col}"]`);
      await expect(cell('[data-capture-currency="TRY"]', 'count')).toHaveText('1');
      expect(
        minorFromTurkish(await cell('[data-capture-currency="TRY"]', 'amount').innerText()),
      ).toBe(online.totalMinor);
      await expect(ownerPage.getByTestId('day-end-open-payable')).toHaveText('0');
      await expect(ownerPage.getByTestId('day-end-refund-debt')).toHaveText('0');
      const settlementRow = (key: string) =>
        `[data-settlement-row="${key}"][data-currency="TRY"][data-after-close="false"]`;
      await expect(cell(settlementRow('PROVIDER:ONLINE'), 'count')).toHaveText('1');
      expect(
        minorFromTurkish(await cell(settlementRow('PROVIDER:ONLINE'), 'amount').innerText()),
      ).toBe(online.totalMinor);
      await expect(cell(settlementRow('MANUAL:CASH'), 'count')).toHaveText('1');
      expect(minorFromTurkish(await cell(settlementRow('MANUAL:CASH'), 'amount').innerText())).toBe(
        cash.totalMinor,
      );
      await expect(
        cell('[data-refund-row="MANUAL:CASH"][data-currency="TRY"]', 'count'),
      ).toHaveText('1');
      expect(
        minorFromTurkish(
          await cell('[data-refund-row="MANUAL:CASH"][data-currency="TRY"]', 'amount').innerText(),
        ),
      ).toBe(voided);

      // The button saves the day shown on screen; the file is checked before it is saved.
      const csvButton = ownerPage.getByTestId('day-end-csv-btn');
      const shownDay = await csvButton.getAttribute('data-csv-day');
      expect(shownDay).toBe(await ownerPage.getByTestId('day-end-day-input').inputValue());
      const downloading = ownerPage.waitForEvent('download');
      await csvButton.click();
      const download = await downloading;
      expect(download.suggestedFilename()).toMatch(new RegExp(`^day-report-.+-${shownDay}\\.csv$`));
      const bytes = readFileSync(await download.path());
      expect([...bytes.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
      const rows = bytes.subarray(3).toString('utf8').split('\r\n');
      expect(rows[0]).toBe('section;key;source;method;currency;count;amount;note');
      for (const expected of [
        `SETTLEMENT;in_visit;MANUAL;CASH;TRY;1;${csvTry(cash.totalMinor)};`,
        `SETTLEMENT;in_visit;PROVIDER;ONLINE;TRY;1;${csvTry(online.totalMinor)};`,
        `CAPTURES;captured;PROVIDER;ONLINE;TRY;1;${csvTry(online.totalMinor)};`,
        `REFUND;completed;MANUAL;CASH;TRY;1;${csvTry(voided)};`,
      ]) {
        expect(rows, expected).toContain(expected);
      }
      expect(rows.filter((r) => r.startsWith('BALANCE;'))).toEqual([]);

      // An error answer is shown as an error, never saved as a file.
      await ownerPage.route(
        (url) => url.pathname.endsWith('/day-report.csv'),
        (route) =>
          route.fulfill({
            status: 503,
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ message: 'TRY_AGAIN' }),
          }),
      );
      let saved = false;
      ownerPage.once('download', () => (saved = true));
      await csvButton.click();
      await expect(ownerPage.getByTestId('error-banner')).toBeVisible({ timeout: 10_000 });
      expect(saved).toBe(false);
    } finally {
      await guest.ctx.close();
    }
  });
});
