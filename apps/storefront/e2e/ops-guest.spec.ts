import { expect, test } from './fixtures';
import { api, at } from './points';

test('TABLE_BUSY masa dolu olduğunda personele başvuru ekranını gösterir, sepet korunur', async ({
  page,
}) => {
  await page.goto(at('salon-12'));
  // Something in the bag before the table turns out to be taken.
  await page.getByTestId('quick-add-iced-latte').click();
  await page.getByTestId('quick-add-iced-latte').click();
  await expect(page.getByTestId('view-cart').locator('b')).toHaveText('2');
  const busy = '**' + api('salon-12', 'sessions');
  await page.route(busy, (route) =>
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
  await expect(page.getByTestId('view-cart')).toHaveCount(0);

  // The staff sorted it out: back on the menu the bag is still there, same items.
  await page.unroute(busy);
  await notice.getByRole('button').click();
  await expect(page.getByTestId('view-cart').locator('b')).toHaveText('2');
  await page.getByTestId('view-cart').click();
  await expect(page.getByTestId('line-iced-latte')).toBeVisible();
  await expect(page.getByTestId('submit-order')).toBeVisible();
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

test('Personel onayından sonra fişte tek durum satırı görünür ve canlı durumu yazar', async ({
  page,
}) => {
  let accepted = false;
  // The staff acceptance is simulated on the rounds answer; the order itself is real.
  await page.route('**' + api('salon-12', 'rounds'), async (route) => {
    const headers = { ...route.request().headers() };
    delete headers['if-none-match'];
    const response = await route.fetch({ headers });
    const body = (await response.json()) as { rounds: Record<string, unknown>[] };
    if (accepted)
      body.rounds = body.rounds.map((r) => ({ ...r, state: 'ACCEPTED', status: 'RECEIVED' }));
    const { etag: _etag, ...kept } = response.headers();
    await route.fulfill({ response, headers: kept, json: body });
  });
  await page.goto(at('salon-12'));
  await page.getByTestId('quick-add-iced-latte').click();
  await page.getByTestId('view-cart').click();
  await page.getByTestId('payment-PAY_LATER').click();
  await page.getByTestId('submit-order').click();
  const receipt = page.getByTestId('receipt');
  await expect(receipt).toBeVisible();
  // One line before and after. While waiting, the live line still says what it waits for.
  await expect(receipt.getByTestId('receipt-live-status')).toHaveText('Personel onayı bekleniyor', {
    timeout: 20_000,
  });
  await expect(receipt.getByText('Personel onayı bekleniyor')).toHaveCount(1);
  accepted = true;
  await expect(receipt.getByTestId('receipt-live-status')).toHaveText('Alındı', {
    timeout: 30_000,
  });
  await expect(receipt.getByTestId('receipt-live-status')).toHaveCount(1);
  await expect(receipt.getByTestId('receipt-initial-status')).toHaveCount(0);
  await expect(receipt.getByText('Personel onayı bekleniyor')).toHaveCount(0);
});

test('Menüde adsız düğme yoktur', async ({ page }) => {
  await page.goto(at('salon-12'));
  await expect(page.getByTestId('quick-add-iced-latte')).toBeVisible();
  const unnamed = await page.evaluate(() =>
    [...document.querySelectorAll('button')]
      .filter((b) => !b.closest('[hidden], dialog:not([open])'))
      .filter((b) => {
        const label =
          b.getAttribute('aria-label')?.trim() ||
          (b.textContent ?? '').trim() ||
          b.getAttribute('title')?.trim();
        return !label;
      })
      .map((b) => b.outerHTML.slice(0, 120)),
  );
  expect(unnamed).toEqual([]);
  await expect(page.getByRole('button', { name: 'Iced Latte ayrıntıları' })).toBeVisible();
});
