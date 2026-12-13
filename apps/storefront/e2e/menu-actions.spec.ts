import { expect, test } from '@playwright/test';
import { api, at } from './points';

test('Hızlı ekleme ürün penceresi açmaz ve geri alma sepeti eski haline getirir', async ({
  page,
}) => {
  await page.goto(at('salon-12'));
  const add = page.getByTestId('quick-add-iced-latte');
  const undo = page.getByTestId('undo-add');
  const cart = page.getByTestId('view-cart');
  await add.click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(cart).toContainText('180');
  await expect(undo).toBeInViewport();
  await expect(add).toHaveText('1');
  await add.click();
  await expect(add).toHaveText('2');
  await expect(cart).toContainText('360');
  await undo.click();
  await expect(add).toHaveText('1');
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
  await expect(page.getByTestId('product-iced-latte')).toBeVisible();
  await expect(page.getByTestId('product-klasik-burger')).toHaveCount(0);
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

test('Kapak bağlantısı sıcak kahveleri açar ve ilgili sekmeyi seçer', async ({ page }) => {
  await page.goto(at('salon-12'));
  await page.getByRole('button', { name: 'Sıcak kahveleri keşfet' }).click();
  await expect(page.getByRole('heading', { name: 'Sıcak Kahveler' })).toBeInViewport();
  await expect(page.getByRole('button', { name: 'Sıcak Kahveler', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(page.getByTestId('product-espresso')).toBeVisible();
  await expect(page.getByTestId('product-iced-latte')).toHaveCount(0);
});
