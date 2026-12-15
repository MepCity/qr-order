import { expect, test } from './fixtures';
import { api, at } from './points';

test('Hızlı ekleme ürün penceresi açmaz ve geri alma sepeti eski haline getirir', async ({
  page,
}) => {
  await page.goto(at('salon-12'));
  const add = page.getByTestId('quick-add-iced-latte');
  const qty = page.getByTestId('qty-iced-latte');
  const undo = page.getByTestId('undo-add');
  const cart = page.getByTestId('view-cart');
  await add.click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(cart).toContainText('180');
  await expect(undo).toBeInViewport();
  await expect(qty).toHaveText('1');
  await add.click();
  await expect(qty).toHaveText('2');
  await expect(cart).toContainText('360');
  await undo.click();
  await expect(qty).toHaveText('1');
  await expect(cart).toContainText('180');
  await page.getByTestId('view-cart').click();
  await page.getByRole('button', { name: 'Sepetten kaldır' }).click();
  await page.keyboard.press('Escape');
  await add.click();
  await undo.click();
  await expect(cart).toBeHidden();
  await expect(undo).toBeHidden();
  await page.reload();
  await page.getByTestId('open-cart').click();
  await expect(page.getByText('Sepetiniz henüz boş.')).toBeVisible();
});

test('Kategori dizininden yatay kaydırma yapmadan soğuk kahvelere geçilir', async ({ page }) => {
  await page.goto(at('salon-12'));
  const name = 'Kategoriler';
  const trigger = page.getByRole('button', { name, exact: true });
  const dialog = page.getByRole('dialog', { name });
  await trigger.click();
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Soğuk Kahveler', exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('heading', { name: 'Soğuk Kahveler' })).toBeInViewport();
  await expect(page.getByTestId('product-iced-latte')).toBeInViewport();
  await expect(
    page.getByRole('navigation', { name: 'Kategoriler' }).getByRole('button', {
      name: 'Soğuk Kahveler',
      exact: true,
    }),
  ).toHaveAttribute('aria-current', 'true');
});

test('Oda siparişi ödeme yöntemi seçilmeden gönderilemez', async ({ page }) => {
  await page.goto(at('oda-204'));
  await page.getByTestId('quick-add-iced-latte').click();
  await page.getByTestId('view-cart').click();
  const submit = page.getByTestId('submit-order');
  const online = page.getByTestId('payment-ONLINE');
  const room = page.getByTestId('payment-ROOM_CHARGE');
  await expect(online.locator('input')).not.toBeChecked();
  await expect(room.locator('input')).not.toBeChecked();
  await expect(submit).toContainText('Ödeme yöntemi seç');
  const posts: string[] = [];
  page.on('request', (r) => {
    if (r.method() === 'POST' && r.url().endsWith(api('oda-204', 'orders'))) posts.push(r.url());
  });
  await submit.click();
  await expect(online.locator('input')).toBeFocused();
  await expect(online.locator('input')).not.toBeChecked();
  expect(posts).toHaveLength(0);
  await room.click();
  await expect(room.locator('input')).toBeChecked();
  await online.click();
  await expect(online.locator('input')).toBeChecked();
  await expect(room.locator('input')).not.toBeChecked();
  await expect(submit).toBeEnabled();
  const posted = page.waitForRequest(
    (r) => r.method() === 'POST' && r.url().endsWith(api('oda-204', 'orders')),
  );
  await submit.click();
  expect((await posted).postDataJSON().payment).toBe('ONLINE');
  await expect(page.getByTestId('receipt')).toContainText('Ödeme bekleniyor');
  expect(posts).toHaveLength(1);
});

test('Önceki siparişi incelemek yeni siparişin notunu ve sepetini korur', async ({ page }) => {
  await page.goto(at('salon-12'));
  const add = page.getByTestId('quick-add-iced-latte');
  const cart = page.getByTestId('view-cart');
  const note = page.getByTestId('order-note');
  const receipt = page.getByTestId('receipt');
  await add.click();
  await cart.click();
  await note.fill('Birinci tur');
  await page.getByTestId('submit-order').click();
  await expect(receipt).toContainText('Birinci tur');
  await page.getByTestId('back-to-menu').click();
  await add.click();
  await cart.click();
  await note.fill('İkinci tur');
  await page.getByTestId('last-receipt').click();
  await expect(receipt).toContainText('Birinci tur');
  await expect(receipt).not.toContainText('İkinci tur');
  await page.getByTestId('back-to-cart').click();
  await expect(note).toHaveValue('İkinci tur');
  await expect(page.getByTestId('submit-order')).toContainText('180');
});

test('Vitrin düğmesi öne çıkan ürünün panelini açar ve satır adet kontrolü ekler-azaltır', async ({
  page,
}) => {
  await page.goto(at('salon-12'));
  await page.getByTestId('showcase-order').click();
  const dialog = page.getByRole('dialog', { name: 'Iced Latte' });
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();

  const plus = page.getByTestId('quick-add-espresso');
  const minus = page.getByTestId('quick-remove-espresso');
  const qty = page.getByTestId('qty-espresso');
  await expect(minus).toHaveCount(0);
  await plus.click();
  await expect(minus).toBeVisible();
  await expect(qty).toHaveText('1');
  await plus.click();
  await expect(qty).toHaveText('2');
  await minus.click();
  await expect(qty).toHaveText('1');
  await minus.click();
  await expect(minus).toHaveCount(0);
  await expect(page.getByTestId('view-cart')).toHaveCount(0);

  // Required-option products open the sheet and show "N sepette" next to the price.
  await page.getByTestId('quick-add-klasik-burger').click();
  await page.getByTestId('choice-pisirme-derecesi-orta').click();
  await page.getByTestId('add-item').click();
  await expect(page.getByTestId('in-bag-klasik-burger')).toHaveText('1 sepette');
});

test('Satır eksi düğmesi yalnız sade satırı azaltır; yalnız özelleştirilmiş satır varsa sepeti açar', async ({
  page,
}) => {
  await page.goto(at('salon-12'));
  const plus = page.getByTestId('quick-add-iced-latte');
  const minus = page.getByTestId('quick-remove-iced-latte');
  const qty = page.getByTestId('qty-iced-latte');

  // Plain line first in the array, customised line last.
  await plus.click();
  await page.getByTestId('product-iced-latte').click();
  await page.getByTestId('choice-sut-secimi-yulaf').click();
  await page.getByTestId('add-item').click();
  await expect(qty).toHaveText('2');

  await expect(minus).toHaveAccessibleName('Iced Latte azalt');

  // "-" removes the plain line and leaves the customised line untouched.
  await minus.click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(qty).toHaveText('1');
  await page.getByTestId('view-cart').click();
  const lines = page.getByTestId('line-iced-latte');
  await expect(lines).toHaveCount(1);
  await expect(lines.first()).toContainText('Yulaf sütü');
  await page.getByTestId('close-sheet').click();

  // With only a customised line left, "-" opens the bag and changes nothing.
  await expect(minus).toHaveAccessibleName('Iced Latte: sepette düzenle');
  await expect(minus).toHaveAttribute('title', 'Iced Latte: sepette düzenle');
  await minus.click();
  await expect(page.getByRole('dialog', { name: 'Sepetim' })).toBeVisible();
  await expect(lines).toHaveCount(1);
  await expect(lines.first()).toContainText('Yulaf sütü');
});

test('Klavyeyle eksi düğmesi sıfıra inince odak aynı satırın artı düğmesine döner', async ({
  page,
}) => {
  await page.goto(at('salon-12'));
  const plus = page.getByTestId('quick-add-espresso');
  const minus = page.getByTestId('quick-remove-espresso');
  await plus.focus();
  await page.keyboard.press('Enter');
  await expect(minus).toBeVisible();
  await minus.focus();
  await expect(minus).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(minus).toHaveCount(0);
  await expect(plus).toBeFocused();
});

test('Fare tekerleğiyle sonraki bölüme kaydırınca ilgili kategori sekmesi etkin olur', async ({
  page,
}) => {
  await page.goto(at('salon-12'));
  const targetSection = page.locator('section[data-category-id]').nth(3);
  const targetId = await targetSection.getAttribute('data-category-id');
  expect(targetId).toBeTruthy();
  const targetTab = page.locator(`nav button[data-tab-id="${targetId}"]`);
  await expect(targetTab).not.toHaveAttribute('aria-current', 'true');

  await page.mouse.move(200, 300);
  for (let step = 0; step < 30; step++) {
    const box = await targetSection.boundingBox();
    if (!box || box.y <= 180) break;
    await page.mouse.wheel(0, Math.min(450, Math.max(120, box.y - 160)));
    await page.waitForTimeout(40);
  }
  await expect(targetTab).toHaveAttribute('aria-current', 'true');
});

test('Azaltılmış hareket tercihinde vitrin görseli dönüşmez ve ürün panelinde animasyon çalışmaz', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(at('salon-12'));
  await page.evaluate(() => window.scrollTo(0, 240));
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
  // Two frames, so a scroll-driven transform would have been applied by now.
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
  const transform = await page
    .locator('[data-testid="showcase"] img')
    .evaluate((el) => getComputedStyle(el).transform);
  expect(transform).toBe('none');

  await page.getByTestId('product-iced-latte').click();
  await expect(page.getByRole('dialog', { name: 'Iced Latte' })).toBeVisible();
  const runningAnimations = await page.evaluate(() => document.getAnimations().length);
  expect(runningAnimations).toBe(0);
});
