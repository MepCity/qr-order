import { expect, test } from '@playwright/test';
import { api, at, slot } from './points';

// A phone opening the local demo over http://<LAN address> has no crypto.subtle (insecure
// context). The storefront must still keep its cart under the same slot and complete an order.
test('orders without Web Crypto and keeps the cart under the same storage slot', async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(globalThis.crypto, 'subtle', {
      get: () => undefined,
      configurable: true,
    });
  });
  const code = 'salon-12';
  await page.goto(at(code));
  expect(await page.evaluate(() => globalThis.crypto.subtle === undefined)).toBe(true);
  await page.getByTestId('search').fill('iced latte');
  await page.getByTestId('product-iced-latte').click();
  await page.getByTestId('add-item').click();
  await expect(page.getByTestId('view-cart')).toBeVisible();
  await expect
    .poll(() => page.evaluate((key) => sessionStorage.getItem(key), 'qr:cart:v3:' + slot(code)))
    .not.toBeNull();
  await page.getByTestId('open-cart').click();
  await page.getByTestId('payment-PAY_LATER').click();
  const response = page.waitForResponse(
    (r) => new URL(r.url()).pathname === api(code, 'orders') && r.request().method() === 'POST',
  );
  await page.getByTestId('submit-order').click();
  expect((await response).status()).toBe(201);
  await expect(page.getByTestId('receipt')).toBeVisible();
});
