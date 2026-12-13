import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { switchLanguage } from './language';
import { api, at, token } from './points';

const itemNote = 'Az buz, şekersiz';
const orderNote = 'İçecekler birlikte gelsin.';

async function fitsViewport(page: Page) {
  await expect
    .poll(() =>
      page.evaluate(() => {
        const root = document.documentElement;
        return root.scrollWidth - root.clientWidth;
      }),
    )
    .toBeLessThanOrEqual(1);
}

async function addLatte(page: Page, code: string) {
  await page.goto(at(code));
  await page.getByTestId('search').fill('iced latte');
  const product = page.getByTestId('product-iced-latte');
  await expect(product).toBeVisible();
  await fitsViewport(page);
  await product.click();
  await page.getByTestId('item-note').fill(itemNote);
  await fitsViewport(page);
  await page.getByTestId('add-item').click();
  await expect(page.getByTestId('view-cart')).toBeVisible();
}

const cases = [
  ['salon-12', 'PAY_LATER', 'AWAITING_STAFF', 18000],
  ['oda-204', 'ROOM_CHARGE', 'AWAITING_ROOM_APPROVAL', 18000],
  ['bahce-7', 'ONLINE', 'AWAITING_PAYMENT', 18000],
  ['diger-1', 'ONLINE', 'AWAITING_PAYMENT', 9000],
] as const;

for (const [code, payment, state, price] of cases) {
  test(code + ' · ' + payment + ' · doğru tutar, notlar ve bekleme durumu', async ({ page }) => {
    await addLatte(page, code);
    await page.getByTestId('open-cart').click();
    await page.getByTestId('order-note').fill(orderNote);
    const allowed = code === 'oda-204' ? ['ONLINE', 'ROOM_CHARGE'] : [payment];
    for (const method of ['PAY_LATER', 'ONLINE', 'ROOM_CHARGE', 'ON_DELIVERY']) {
      const option = page.getByTestId('payment-' + method);
      if (allowed.includes(method)) await expect(option).toBeVisible();
      else await expect(option).toHaveCount(0);
    }
    await page.getByTestId('payment-' + payment).click();
    await fitsViewport(page);
    const path = api(code, 'orders');
    const responsePromise = page.waitForResponse(
      (r) => new URL(r.url()).pathname === path && r.request().method() === 'POST',
    );
    await page.getByTestId('submit-order').click();
    const response = await responsePromise;
    expect(response.ok()).toBe(true);
    const request = response.request();
    expect(await request.headerValue('idempotency-key')).toMatch(/^[a-f0-9-]{36}$/i);
    expect(request.postDataJSON()).toEqual({
      payment,
      policyVersion: expect.stringMatching(/^[a-f0-9]{32}$/),
      currency: 'TRY',
      note: orderNote,
      items: [
        {
          productId: 'iced-latte',
          expectedUnitMinor: price,
          quantity: 1,
          note: itemNote,
          selections: [],
        },
      ],
    });
    expect(await response.json()).toMatchObject({
      state,
      totalMinor: price,
      note: orderNote,
      method: payment,
      currency: 'TRY',
      items: [{ productId: 'iced-latte', unitMinor: price, quantity: 1, note: itemNote }],
    });
    const receipt = page.getByTestId('receipt');
    const labels = {
      AWAITING_PAYMENT: 'Ödeme bekleniyor',
      AWAITING_STAFF: 'Personel onayı bekleniyor',
      AWAITING_ROOM_APPROVAL: 'Resepsiyon onayı bekleniyor',
    };
    await expect(receipt).toBeVisible();
    await expect(receipt).toContainText(labels[state]);
    await expect(receipt).toContainText(itemNote);
    await expect(receipt).toContainText(orderNote);
    await expect(receipt).toContainText('Tahsilat yapılmadı');
    await fitsViewport(page);
  });
}

test('Sepet sayfa yenilendiğinde korunur, başka masaya, odaya veya işletmeye taşınmaz', async ({
  page,
}) => {
  await addLatte(page, 'salon-12');
  await page.reload();
  await expect(page.getByTestId('view-cart')).toBeVisible();
  for (const code of ['bahce-7', 'oda-204', 'diger-1']) {
    await page.goto(at(code));
    await expect(page.getByTestId('open-cart')).toBeVisible();
    await page.getByTestId('open-cart').click();
    await expect(page.getByText('Sepetiniz henüz boş.')).toBeVisible();
    await expect(page.getByTestId('view-cart')).toBeHidden();
    await expect(page.getByTestId('submit-order')).toBeHidden();
    await expect(page.getByText(itemNote)).toHaveCount(0);
  }
  await page.goto(at('salon-12'));
  await expect(page.getByTestId('view-cart')).toBeVisible();
});

test('Geçersiz QR ile sipariş başlatılamaz', async ({ page }) => {
  const response = await page.goto('/q/invalid');
  expect(response?.status()).toBe(404);
  await expect(page.getByTestId('point-error')).toBeVisible();
  await expect(page.getByTestId('open-cart')).toHaveCount(0);
  await expect(page.getByTestId('submit-order')).toHaveCount(0);
});

test('Dar telefon ve tablette menü, ürün ve sepet ekranı taşmaz', async ({ page }) => {
  for (const width of [320, 768]) {
    await page.setViewportSize({ width, height: 800 });
    await addLatte(page, width === 320 ? 'salon-12' : 'oda-204');
    await page.getByTestId('view-cart').click();
    await expect(page.getByTestId('submit-order')).toBeVisible();
    await fitsViewport(page);
  }
});

test('Aynı ürün kimliği farklı işletmenin görselini yüklemez', async ({ page }) => {
  const photos: string[] = [];
  page.on('request', (r) => {
    if (r.resourceType() !== 'image') return;
    const url = decodeURIComponent(r.url());
    if (url.includes('/luwi/') || url.includes('/hero.webp') || url.includes('/house.webp'))
      photos.push(url);
  });
  await addLatte(page, 'diger-1');
  await expect(
    page.locator('img[src*="luwi"], img[src*="hero.webp"], img[src*="house.webp"]'),
  ).toHaveCount(0);
  expect(photos).toEqual([]);
  await addLatte(page, 'salon-12');
  await expect.poll(() => photos.some((url) => url.includes('/luwi/iced-latte.webp'))).toBe(true);
});

test('Dil değiştirildiğinde sepet korunur ve arama sonuçları güncellenir', async ({ page }) => {
  await addLatte(page, 'salon-12');
  await switchLanguage(page);
  const search = page.getByTestId('search');
  await expect(search).toHaveAccessibleName('Search menu');
  await search.fill('zz-urun-yok-zz');
  await expect(page.getByText('No items found')).toBeVisible();
  await search.fill('classic burger');
  await expect(page.getByTestId('product-klasik-burger')).toContainText('Classic Burger');
  await expect(page.getByTestId('product-iced-latte')).toHaveCount(0);
  await expect(page.getByTestId('view-cart')).toBeVisible();
});

test('Sunucu kaydettikten sonra bağlantı koparsa tekrar aynı siparişi döndürür', async ({
  page,
}) => {
  await addLatte(page, 'salon-12');
  await page.getByTestId('open-cart').click();
  await page.getByTestId('payment-PAY_LATER').click();
  const attempts: Array<{ key: string | null; id: string }> = [];
  await page.route('**' + api('salon-12', 'orders'), async (route) => {
    const response = await route.fetch();
    expect(response.ok()).toBe(true);
    const { id } = await response.json();
    attempts.push({ key: await route.request().headerValue('idempotency-key'), id });
    // Only the browser loses the first response. The real database accepted it.
    if (attempts.length === 1) await route.abort('connectionreset');
    else await route.fulfill({ response });
  });
  await page.getByTestId('submit-order').click();
  await expect.poll(() => attempts.length).toBe(1);
  await expect(page.getByTestId('submit-order')).toContainText('Tekrar dene');
  await page.reload();
  await expect(page.getByTestId('submit-order')).toContainText('Tekrar dene');
  await expect(page.getByTestId('order-note')).toBeDisabled();
  await expect(page.getByTestId('receipt')).toHaveCount(0);
  await page.getByTestId('submit-order').click();
  await expect(page.getByTestId('receipt')).toBeVisible();
  expect(attempts).toHaveLength(2);
  expect(attempts[0]?.id).toBeTruthy();
  expect(attempts[0]?.key).toBeTruthy();
  expect(attempts[1]).toEqual(attempts[0]);
});

test('Menü bağlantısı geri geldiğinde aynı QR sayfasından yeniden denenebilir', async ({
  page,
  stack,
}) => {
  // The API cannot be reached when the server renders the page (a storefront of its own).
  const menuPath = '/v1/q/' + token('salon-12') + '/menu';
  stack.answer = (request) => (request.path === menuPath ? 'drop' : undefined);
  await page.goto(stack.origin + at('salon-12'));
  const error = page.getByTestId('point-error');
  await expect(error).toContainText('Menüye ulaşılamıyor');
  await expect(page.getByTestId('open-cart')).toHaveCount(0);
  stack.answer = undefined;
  await error.getByRole('button', { name: 'Tekrar dene' }).click();
  await expect(page.getByTestId('product-iced-latte')).toBeVisible();
  await expect(page.getByText('Salon • Masa 12', { exact: false })).toBeVisible();
  await expect(error).toHaveCount(0);
});

test('Ürün penceresi klavye odağını alır ve Escape ile ürüne geri verir', async ({ page }) => {
  await page.goto(at('salon-12'));
  const latte = page.getByTestId('product-iced-latte');
  await latte.focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Iced Latte' });
  await expect(dialog.getByRole('heading', { name: 'Iced Latte' })).toBeFocused();
  await page.keyboard.press('Tab');
  // The options come first: the milk group's checked "None".
  await expect(
    dialog
      .getByRole('radiogroup', { name: 'Süt seçimi' })
      .getByRole('radio', { name: 'Yok', exact: true }),
  ).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(latte).toBeFocused();
  await expect(page.getByTestId('view-cart')).toHaveCount(0);
});

test('Uzun listenin sonunda kategori seçimi ilk sonucu görünür kılar', async ({ page }) => {
  await page.goto(at('salon-12'));
  const nav = page.getByRole('navigation', { name: 'Kategoriler' });
  await expect(nav).toBeVisible();
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await expect.poll(() => page.evaluate(() => window.scrollY / innerHeight)).toBeGreaterThan(2);
  await expect(nav).toBeInViewport();
  const campaigns = nav.getByRole('button', { name: 'Kampanyalar' });
  await campaigns.click();
  await expect(campaigns).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('product-iced-latte')).toHaveCount(0);
  const heading = page.getByRole('heading', { name: 'Kampanyalar' });
  await expect(heading).toBeInViewport({ ratio: 1 });
  await expect(page.getByTestId('product-cajun-tavuk-icecek')).toBeInViewport();
  // The set menu was closed until it had options (options.spec.ts orders it end to end).
  await expect(page.getByTestId('quick-add-cajun-tavuk-icecek')).toBeVisible();
  await expect
    .poll(async () => {
      const label = await heading.boundingBox();
      const toolbar = await nav.boundingBox();
      return !!label && !!toolbar && label.y >= toolbar.y + toolbar.height;
    })
    .toBe(true);
  await nav.getByRole('button', { name: 'Tümü' }).click();
  await expect(page.getByTestId('product-iced-latte')).toBeInViewport();
});

test('Kadıköy masası ortak ürünü Kadıköy fiyatıyla gösterir ve o fiyatla kaydeder', async ({
  page,
}) => {
  await page.goto(at('salon-12'));
  await page.getByTestId('search').fill('espresso');
  await expect(page.getByTestId('product-espresso')).toContainText('100');
  await page.goto(at('kadikoy-5'));
  await page.getByTestId('search').fill('espresso');
  const espresso = page.getByTestId('product-espresso');
  await expect(espresso).toContainText('120');
  await page.getByTestId('quick-add-espresso').click();
  await page.getByTestId('view-cart').click();
  await page.getByTestId('payment-PAY_LATER').click();
  const responsePromise = page.waitForResponse(
    (r) =>
      new URL(r.url()).pathname === api('kadikoy-5', 'orders') && r.request().method() === 'POST',
  );
  await page.getByTestId('submit-order').click();
  const response = await responsePromise;
  expect(response.ok()).toBe(true);
  expect(response.request().postDataJSON().items).toEqual([
    { productId: 'espresso', expectedUnitMinor: 12000, quantity: 1, note: '', selections: [] },
  ]);
  expect(await response.json()).toMatchObject({
    totalMinor: 12000,
    items: [{ productId: 'espresso', unitMinor: 12000, quantity: 1 }],
  });
  await expect(page.getByTestId('receipt')).toContainText('120');
});

test('Bilinmeyen veya iptal edilmiş QR kodu tanınmadı ekranını 404 ile gösterir', async ({
  page,
}) => {
  const menus: string[] = [];
  page.on('request', (r) => {
    if (new URL(r.url()).pathname.endsWith('/menu')) menus.push(r.url());
  });
  const response = await page.goto('/q/' + 'A'.repeat(22));
  expect(response?.status()).toBe(404);
  const error = page.getByTestId('point-error');
  await expect(error).toContainText('Bu QR kod tanınmadı');
  await expect(error.getByRole('button')).toHaveCount(0);
  await expect(page.getByTestId('open-cart')).toHaveCount(0);
  // The server asked the API; the browser never does.
  expect(menus).toEqual([]);
});
