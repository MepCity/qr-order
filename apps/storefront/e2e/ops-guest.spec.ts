import { expect, test } from './fixtures';
import { api, at } from './points';

test('TABLE_BUSY masa dolu olduğunda personele başvuru ekranını gösterir', async ({ page }) => {
  await page.goto(at('salon-12'));
  await page.route('**' + api('salon-12', 'sessions'), (route) =>
    route.fulfill({
      status: 409,
      contentType: 'application/json',
      body: JSON.stringify({ statusCode: 409, message: 'TABLE_BUSY' }),
    }),
  );

  await page.getByTestId('call-waiter-btn').click();
  const notice = page.getByTestId('point-error');
  await expect(notice).toBeVisible();
  await expect(notice).toContainText('personele başvurun');
});

test('Garson çağırma düğmeleri yalnızca callWaiter açık noktalarda görünür', async ({ page }) => {
  await page.goto(at('salon-12'));
  await expect(page.getByTestId('call-waiter-btn')).toBeVisible();
  await expect(page.getByTestId('call-bill-btn')).toBeVisible();

  await page.goto(at('oda-204'));
  await expect(page.getByTestId('service-call-bar')).toHaveCount(0);
  await expect(page.getByTestId('call-waiter-btn')).toHaveCount(0);
  await expect(page.getByTestId('call-bill-btn')).toHaveCount(0);
});

test('Misafir sayfa yenilediğinde mevcut oturumundaki siparişlerini görür', async ({ page }) => {
  await page.goto(at('salon-12'));
  await page.getByTestId('quick-add-iced-latte').click();
  await page.getByTestId('view-cart').click();
  await page.getByTestId('payment-PAY_LATER').click();
  await page.getByTestId('submit-order').click();
  await expect(page.getByTestId('receipt')).toBeVisible();

  await page.reload();
  const pill = page.getByTestId('orders-pill');
  await expect(pill).toBeVisible();
  await pill.click();
  await expect(page.getByTestId('guest-orders-panel')).toBeVisible();
  await expect(page.locator('article[data-testid^="guest-round-"]')).toHaveCount(1);
});
