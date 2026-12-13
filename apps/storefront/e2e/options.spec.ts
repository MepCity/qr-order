import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { formatMoney } from '../src/i18n/format';
import { api, at } from './points';

const isOrder = (url: string) => new URL(url).pathname === api('salon-12', 'orders');
const ordersPath = '**' + api('salon-12', 'orders');

type MenuItem = {
  id: string;
  priceMinor: number;
  available: boolean;
  optionGroups: {
    id: string;
    name: string;
    min: number;
    max: number;
    choices: { id: string; name: string; available: boolean; priceDeltaMinor: number }[];
  }[];
};
type GuestMenu = { sections: { items: MenuItem[] }[] };

async function fitsViewport(page: Page) {
  await expect
    .poll(() =>
      page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      ),
    )
    .toBeLessThanOrEqual(1);
}

/** The menu price of a product at a point, as the API reports it. */
async function basePrice(page: Page, alias: string, id: string) {
  const response = await page.request.get(api(alias, 'menu') + '?locale=tr');
  const menu = (await response.json()) as GuestMenu;
  const item = menu.sections.flatMap((section) => section.items).find((i) => i.id === id);
  if (!item) throw new Error('No ' + id + ' at ' + alias);
  return item.priceMinor;
}

/**
 * Changes the menu the browser receives (both locales), like the hardening specs do. Installed
 * after the page loaded, it stands for a change made on the server meanwhile: the storefront only
 * sees it when it fetches the menu again. The e2e stack gives the tests no database access, so a
 * server-side change is simulated this way, with the order answer the server would give mocked
 * once; the final order always goes to the real API. Returns the undo.
 */
async function patchMenu(page: Page, alias: string, patch: (item: MenuItem) => void) {
  const matches = (url: URL) => url.pathname === api(alias, 'menu');
  await page.route(matches, async (route) => {
    const response = await route.fetch();
    const menu = (await response.json()) as GuestMenu;
    for (const item of menu.sections.flatMap((section) => section.items)) patch(item);
    await route.fulfill({ response, json: menu });
  });
  return () => page.unroute(matches);
}

/** Answers the next order request once with this refusal. */
async function refuseOnce(page: Page, status: number, message: string, items: unknown[]) {
  await page.route(
    ordersPath,
    (route) => route.fulfill({ status, json: { statusCode: status, message, details: { items } } }),
    { times: 1 },
  );
}

/** Waits for the in-place menu refresh that follows a refusal. */
const menuRefetch = (page: Page) =>
  page.waitForResponse((r) => new URL(r.url()).pathname === api('salon-12', 'menu'));

const choice = (page: Page, group: string, id: string) =>
  page.getByTestId('choice-' + group + '-' + id);

async function openProduct(page: Page, id: string, search: string) {
  await page.getByTestId('search').fill(search);
  await page.getByTestId('product-' + id).click();
  await expect(page.getByRole('dialog')).toBeVisible();
}

async function placeOrder(page: Page) {
  const response = page.waitForResponse((r) => isOrder(r.url()) && r.request().method() === 'POST');
  await page.getByTestId('submit-order').click();
  return response;
}

/** A price as the Turkish storefront shows it (src/i18n/format.ts), e.g. `₺230`. */
const tl = (minor: number) => formatMoney(minor, 'TRY', 'tr');

test('Ücretli süt seçimiyle kahve doğru fiyatla eklenir, kaydedilir ve fişte görünür', async ({
  page,
}) => {
  await page.goto(at('salon-12'));
  const base = await basePrice(page, 'salon-12', 'iced-latte');
  await openProduct(page, 'iced-latte', 'iced latte');
  const dialog = page.getByRole('dialog', { name: 'Iced Latte' });
  const milk = dialog.getByRole('radiogroup', { name: 'Süt seçimi' });
  await expect(milk).toHaveAccessibleName(/Süt seçimi.*İsteğe bağlı/);
  // An optional single choice starts at "None" and can return to it.
  await expect(milk.getByRole('radio', { name: 'Yok', exact: true })).toBeChecked();
  await choice(page, 'sut-secimi', 'yulaf').click();
  await expect(milk.getByRole('radio', { name: /Yulaf sütü/ })).toBeChecked();
  await expect(page.getByTestId('item-price')).toContainText(tl(base + 5000));
  await expect(page.getByTestId('add-item')).toContainText(tl(base + 5000));
  await page.getByRole('button', { name: 'Artır' }).click();
  await expect(page.getByTestId('add-item')).toContainText(tl(2 * (base + 5000)));
  await page.getByTestId('add-item').click();
  await page.getByTestId('view-cart').click();
  const line = page.getByTestId('line-iced-latte');
  await expect(line.getByRole('list', { name: 'Seçenekler' })).toHaveText(
    'Süt seçimi: Yulaf sütü (+₺50)',
  );
  await expect(line).toContainText(tl(2 * (base + 5000)));
  await page.getByTestId('payment-PAY_LATER').click();
  const response = await placeOrder(page);
  expect(response.status()).toBe(201);
  expect(response.request().postDataJSON().items).toEqual([
    {
      productId: 'iced-latte',
      expectedUnitMinor: base + 5000,
      quantity: 2,
      note: '',
      selections: [{ groupId: 'sut-secimi', choiceIds: ['yulaf'] }],
    },
  ]);
  expect(await response.json()).toMatchObject({
    totalMinor: 2 * (base + 5000),
    items: [
      {
        productId: 'iced-latte',
        unitMinor: base + 5000,
        selections: [{ groupName: 'Süt seçimi', choiceName: 'Yulaf sütü', priceDeltaMinor: 5000 }],
      },
    ],
  });
  const receipt = page.getByTestId('receipt');
  await expect(receipt).toContainText('Süt seçimi: Yulaf sütü (+₺50)');
  await expect(receipt).toContainText(tl(2 * (base + 5000)));
});

test('Zorunlu seçimli ürün yalnız klavyeyle seçim yapılmadan eklenemez, seçimle eklenir', async ({
  page,
}) => {
  await page.goto(at('salon-12'));
  await page.getByTestId('search').fill('klasik burger');
  const quick = page.getByTestId('quick-add-klasik-burger');
  await expect(quick).toHaveAttribute('aria-haspopup', 'dialog');
  await quick.focus();
  await page.keyboard.press('Enter');
  // Quick add opens the options: a required group is never skipped.
  const dialog = page.getByRole('dialog', { name: 'Klasik Burger' });
  await expect(dialog.getByRole('heading', { name: 'Klasik Burger' })).toBeFocused();
  const doneness = dialog.getByRole('radiogroup', { name: 'Pişirme derecesi' });
  await expect(doneness).toHaveAccessibleName(/Pişirme derecesi.*Zorunlu, 1 seçin/);
  await expect(doneness).toHaveAttribute('aria-required', 'true');
  for (const radio of await doneness.getByRole('radio').all())
    await expect(radio).toHaveJSProperty('required', true);
  const add = page.getByTestId('add-item');
  const status = page.getByTestId('missing-options');
  await expect(status).toHaveAttribute('role', 'status');
  await expect(status).toContainText('Pişirme derecesi');
  await expect(add).toHaveAttribute('aria-disabled', 'true');
  await expect(add).toHaveAccessibleDescription(/Pişirme derecesi/);

  const tabTo = async (target: ReturnType<Page['getByTestId']>) => {
    for (let i = 0; i < 20; i++) {
      if (await target.evaluate((el) => el === document.activeElement)) return;
      await page.keyboard.press('Tab');
    }
    throw new Error('Not reachable with Tab');
  };
  await tabTo(add);
  await page.keyboard.press('Enter');
  // Nothing is added; focus moves to the missing group, whose error is in its description.
  await expect(page.getByTestId('view-cart')).toHaveCount(0);
  await expect(doneness.getByRole('radio').first()).toBeFocused();
  await expect(doneness).toHaveAccessibleDescription(/Sepete eklemek için seçim yapın/);
  // The status line changes, so pressing Add is announced too.
  await expect(status).toHaveText('Sepete eklemeden önce seçin: Pişirme derecesi');
  await page.keyboard.press('Space');
  await page.keyboard.press('ArrowDown');
  await expect(doneness.getByRole('radio', { name: 'Orta pişmiş' })).toBeChecked();
  await expect(status).toHaveCount(0);
  await expect(add).not.toHaveAttribute('aria-disabled');
  await tabTo(add);
  await page.keyboard.press('Enter');
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('status').filter({ hasText: 'sepete eklendi' })).toHaveText(
    '1 × Klasik Burger sepete eklendi.',
  );
  await page.getByTestId('view-cart').click();
  await expect(page.getByTestId('line-klasik-burger')).toContainText(
    'Pişirme derecesi: Orta pişmiş',
  );
});

test('Çok seçimli grupta üst sınıra ulaşınca kalan seçenekler devre dışı kalır', async ({
  page,
  stack,
}) => {
  // The sample group allows all four; a lower maximum shows the limit with the real menu. The
  // server renders the menu, so it is changed in front of a storefront of its own (stack.ts);
  // the order still goes to the real API through it.
  stack.menu = (menu) => {
    for (const item of (menu as unknown as GuestMenu).sections.flatMap((s) => s.items))
      for (const group of item.optionGroups) if (group.id === 'cikarilacak-malzeme') group.max = 2;
    return menu;
  };
  await page.goto(stack.origin + at('salon-12'));
  await openProduct(page, 'tavuk-burger', 'tavuk burger');
  const group = page.getByRole('group', { name: 'Çıkarılacak malzeme' });
  await expect(group).toHaveAccessibleName(/en fazla 2/);
  await expect(group).toHaveAccessibleDescription('0/2 seçildi');
  const boxes = group.getByRole('checkbox');
  await expect(boxes).toHaveCount(4);
  await boxes.nth(0).check();
  await boxes.nth(1).check();
  await expect(group).toContainText('2/2 seçildi');
  await expect(boxes.nth(2)).toBeDisabled();
  await expect(boxes.nth(3)).toBeDisabled();
  await boxes.nth(0).uncheck();
  await expect(boxes.nth(2)).toBeEnabled();
  await boxes.nth(3).check();
  await expect(boxes.nth(0)).toBeDisabled();
  // Tavuk burger has no required group, so the order goes through without a doneness choice.
  await page.getByTestId('add-item').click();
  await page.getByTestId('view-cart').click();
  await page.getByTestId('payment-PAY_LATER').click();
  const response = await placeOrder(page);
  expect(response.status()).toBe(201);
  expect(response.request().postDataJSON().items[0].selections).toEqual([
    { groupId: 'cikarilacak-malzeme', choiceIds: ['marul', 'tursu'] },
  ]);
});

test('Ataşehir’de biten badem sütü görünür ama seçilemez', async ({ page }) => {
  await page.goto(at('salon-12'));
  await openProduct(page, 'iced-latte', 'iced latte');
  const almond = choice(page, 'sut-secimi', 'badem');
  await expect(almond).toContainText('Şu an yok');
  await expect(almond.getByRole('radio')).toBeDisabled();
  await almond.click({ force: true });
  await expect(almond.getByRole('radio')).not.toBeChecked();
  await expect(choice(page, 'sut-secimi', 'yulaf').getByRole('radio')).toBeEnabled();
});

test('Önceden kapalı set menüler seçimleriyle uçtan uca sipariş edilir', async ({ page }) => {
  await page.goto(at('salon-12'));
  const cajun = await basePrice(page, 'salon-12', 'cajun-tavuk-icecek');
  const burgers = await basePrice(page, 'salon-12', 'burger-cesitleri-icecek');
  await page.getByTestId('search').fill('cajun');
  await page.getByTestId('quick-add-cajun-tavuk-icecek').click();
  await expect(page.getByTestId('missing-options')).toContainText('İçecek seçimi');
  await choice(page, 'set-icecek', 'limonata').click();
  await expect(page.getByTestId('add-item')).toContainText(tl(cajun + 3000));
  await page.getByTestId('add-item').click();

  await page.getByTestId('search').fill('burger çeşitleri');
  await page.getByTestId('quick-add-burger-cesitleri-icecek').click();
  await expect(page.getByTestId('missing-options')).toContainText('Burger seçimi ve İçecek seçimi');
  await choice(page, 'set-burger', 'meksikan').click();
  await expect(page.getByTestId('missing-options')).toHaveText('Seçim gerekli: İçecek seçimi');
  await choice(page, 'set-icecek', 'kola').click();
  await page.getByTestId('add-item').click();

  await page.getByTestId('view-cart').click();
  await page.getByTestId('payment-PAY_LATER').click();
  const response = await placeOrder(page);
  expect(response.status()).toBe(201);
  expect(response.request().postDataJSON().items).toEqual([
    {
      productId: 'cajun-tavuk-icecek',
      expectedUnitMinor: cajun + 3000,
      quantity: 1,
      note: '',
      selections: [{ groupId: 'set-icecek', choiceIds: ['limonata'] }],
    },
    {
      productId: 'burger-cesitleri-icecek',
      expectedUnitMinor: burgers + 2000,
      quantity: 1,
      note: '',
      selections: [
        { groupId: 'set-burger', choiceIds: ['meksikan'] },
        { groupId: 'set-icecek', choiceIds: ['kola'] },
      ],
    },
  ]);
  expect((await response.json()).totalMinor).toBe(cajun + burgers + 5000);
  const receipt = page.getByTestId('receipt');
  await expect(receipt).toContainText('İçecek seçimi: Ev Yapımı Limonata (+₺30)');
  await expect(receipt).toContainText('Burger seçimi: Meksikan Burger (+₺20)');
  await expect(receipt).toContainText('İçecek seçimi: Coca Cola');
});

test('Aynı ürün farklı seçimle ayrı satır olur, aynı seçimle adedi artar', async ({ page }) => {
  await page.goto(at('salon-12'));
  const addLatte = async (milk?: string) => {
    await openProduct(page, 'iced-latte', 'iced latte');
    if (milk) await choice(page, 'sut-secimi', milk).click();
    await page.getByTestId('add-item').click();
    await expect(page.getByRole('dialog')).toBeHidden();
  };
  await addLatte('yulaf');
  await addLatte('yulaf');
  await addLatte('laktozsuz');
  // Quick add of a product with only optional groups adds the plain product directly.
  await expect(page.getByTestId('quick-add-iced-latte')).not.toHaveAttribute('aria-haspopup');
  await page.getByTestId('quick-add-iced-latte').click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByTestId('quick-add-iced-latte')).toHaveText('4');
  await page.getByTestId('view-cart').click();
  const lines = page.getByTestId('line-iced-latte');
  await expect(lines).toHaveCount(3);
  await expect(lines.nth(0)).toContainText('Yulaf sütü');
  await expect(lines.nth(0).getByRole('group')).toContainText('2');
  await expect(lines.nth(1)).toContainText('Laktozsuz süt');
  await expect(lines.nth(1).getByRole('group')).toContainText('1');
  await expect(lines.nth(2).getByTestId('chosen-options')).toHaveCount(0);
});

test('Sunucu INVALID_SELECTION dönerse satır işaretlenir ve yeniden seçimle gönderilir', async ({
  page,
}) => {
  await page.goto(at('salon-12'));
  const base = await basePrice(page, 'salon-12', 'iced-latte');
  await openProduct(page, 'iced-latte', 'iced latte');
  await choice(page, 'sut-secimi', 'yulaf').click();
  await page.getByTestId('add-item').click();
  await page.getByTestId('search').fill('');
  await page.getByTestId('quick-add-espresso').click();
  await page.getByTestId('view-cart').click();
  await page.getByTestId('payment-PAY_LATER').click();
  await page.route(ordersPath, (route) =>
    route.fulfill({
      status: 422,
      json: {
        statusCode: 422,
        message: 'INVALID_SELECTION',
        details: {
          items: [
            {
              index: 0,
              productId: 'iced-latte',
              groupId: 'sut-secimi',
              reason: 'CHOICE_UNAVAILABLE',
            },
          ],
        },
      },
    }),
  );
  const submit = page.getByTestId('submit-order');
  await submit.click();
  await expect(page.getByTestId('order-problem')).toContainText('seçenekler artık geçerli değil');
  const latte = page.getByTestId('line-iced-latte');
  await expect(latte).toHaveAttribute('data-issue', 'selection');
  await expect(latte).toContainText('Düzenleyip yeniden seçin');
  await expect(page.getByTestId('line-espresso')).not.toHaveAttribute('data-issue');
  await expect(submit).toBeDisabled();
  await page.unroute(ordersPath);

  await latte.getByTestId('edit-line').click();
  const milk = page.getByRole('radiogroup', { name: 'Süt seçimi' });
  await expect(milk).toHaveAccessibleDescription(/Önceki seçiminiz artık geçerli değil/);
  await expect(milk.getByRole('radio', { name: /Yulaf sütü/ })).not.toBeChecked();
  await choice(page, 'sut-secimi', 'soya').click();
  await page.getByTestId('add-item').click();
  await expect(latte).not.toHaveAttribute('data-issue');
  await expect(latte).toContainText('Soya sütü');
  await expect(submit).toBeEnabled();
  const response = await placeOrder(page);
  expect(response.status()).toBe(201);
  expect(response.request().postDataJSON().items[0]).toMatchObject({
    productId: 'iced-latte',
    expectedUnitMinor: base + 5000,
    selections: [{ groupId: 'sut-secimi', choiceIds: ['soya'] }],
  });
  await expect(page.getByTestId('receipt')).toContainText('Soya sütü');
});

test('PRICE_CHANGED menüyü yeniden getirir; kabul edilen fiyat sonraki 429’da korunur', async ({
  page,
}) => {
  await page.goto(at('salon-12'));
  const base = await basePrice(page, 'salon-12', 'iced-latte');
  await openProduct(page, 'iced-latte', 'iced latte');
  await choice(page, 'sut-secimi', 'yulaf').click();
  await page.getByTestId('add-item').click();
  await page.getByTestId('search').fill('');
  await page.getByTestId('quick-add-iced-latte').click();
  await page.getByTestId('view-cart').click();
  await page.getByTestId('payment-PAY_LATER').click();
  // Oat milk now costs ₺10 more on the server.
  const restoreMenu = await patchMenu(page, 'salon-12', (item) => {
    for (const group of item.optionGroups)
      for (const option of group.choices) if (option.id === 'yulaf') option.priceDeltaMinor = 6000;
  });
  await refuseOnce(page, 409, 'PRICE_CHANGED', [
    { index: 0, productId: 'iced-latte', reason: 'PRICE_CHANGED', currentUnitMinor: base + 6000 },
  ]);
  const lines = page.getByTestId('line-iced-latte');
  const refreshed = menuRefetch(page);
  await placeOrder(page);
  await refreshed;
  // Prices come from the fresh menu: only the line with oat milk changed.
  await expect(lines.nth(0)).toHaveAttribute('data-issue', 'price');
  await expect(lines.nth(0)).toContainText('Yeni birim fiyatı ' + tl(base + 6000));
  await expect(lines.nth(1)).not.toHaveAttribute('data-issue');
  await page.getByTestId('accept-prices').click();
  await expect(lines.nth(0)).not.toHaveAttribute('data-issue');

  // A following failure without issues keeps the accepted price and offers nothing "new".
  await page.route(
    ordersPath,
    (route) =>
      route.fulfill({
        status: 429,
        headers: { 'Retry-After': '1' },
        json: { statusCode: 429, message: 'RATE_LIMITED' },
      }),
    { times: 1 },
  );
  await placeOrder(page);
  await expect(page.getByTestId('order-problem')).toContainText('çok yoğunuz');
  await expect(lines.nth(0)).not.toHaveAttribute('data-issue');
  await expect(page.getByTestId('accept-prices')).toHaveCount(0);
  await expect(page.getByTestId('submit-order')).toContainText(tl(2 * base + 6000));

  // The real server still charges ₺50: its answer brings the real menu back in.
  await restoreMenu();
  const back = menuRefetch(page);
  const second = await placeOrder(page);
  expect(second.status()).toBe(409);
  expect((await second.json()).details.items).toEqual([
    { index: 0, productId: 'iced-latte', reason: 'PRICE_CHANGED', currentUnitMinor: base + 5000 },
  ]);
  await back;
  await expect(lines.nth(0)).toContainText('Yeni birim fiyatı ' + tl(base + 5000));
  await page.getByTestId('accept-prices').click();
  const third = await placeOrder(page);
  expect(third.status()).toBe(201);
  expect((await third.json()).totalMinor).toBe(2 * base + 5000);
});

test('Satıştan kalkan iki seçim tek turda düzeltilir, eski seçimler yeniden seçilemez', async ({
  page,
}) => {
  await page.goto(at('salon-12'));
  await openProduct(page, 'iced-latte', 'iced latte');
  await choice(page, 'sut-secimi', 'yulaf').click();
  await choice(page, 'ek-shot', 'tek').click();
  await page.getByTestId('add-item').click();
  await page.getByTestId('view-cart').click();
  await page.getByTestId('payment-PAY_LATER').click();
  await patchMenu(page, 'salon-12', (item) => {
    for (const group of item.optionGroups)
      for (const option of group.choices)
        if (option.id === 'yulaf' || option.id === 'tek') option.available = false;
  });
  await refuseOnce(page, 422, 'INVALID_SELECTION', [
    { index: 0, productId: 'iced-latte', groupId: 'ek-shot', reason: 'CHOICE_UNAVAILABLE' },
    { index: 0, productId: 'iced-latte', groupId: 'sut-secimi', reason: 'CHOICE_UNAVAILABLE' },
  ]);
  const refreshed = menuRefetch(page);
  await placeOrder(page);
  await refreshed;
  const line = page.getByTestId('line-iced-latte');
  await expect(line).toHaveAttribute('data-issue', 'selection');
  // Refreshed in place: the bag stays open, nothing reloaded.
  await expect(page.getByRole('dialog', { name: 'Sepetim' })).toBeVisible();
  await expect(page.getByTestId('submit-order')).toBeDisabled();
  await line.getByTestId('edit-line').click();
  for (const [group, gone] of [
    ['sut-secimi', 'yulaf'],
    ['ek-shot', 'tek'],
  ] as const) {
    const fieldset = page.getByTestId('group-' + group);
    await expect(fieldset).toHaveAccessibleDescription(/Önceki seçiminiz artık geçerli değil/);
    await expect(choice(page, group, gone).getByRole('radio')).toBeDisabled();
    await expect(choice(page, group, gone).getByRole('radio')).not.toBeChecked();
    await expect(fieldset).toHaveAttribute('aria-invalid', 'true');
  }
  await choice(page, 'sut-secimi', 'laktozsuz').click();
  await choice(page, 'ek-shot', 'cift').click();
  await page.getByTestId('add-item').click();
  await expect(line).not.toHaveAttribute('data-issue');
  await expect(page.getByTestId('order-problem')).toHaveCount(0);
  const response = await placeOrder(page);
  expect(response.status()).toBe(201);
  expect(response.request().postDataJSON().items[0].selections).toEqual([
    { groupId: 'ek-shot', choiceIds: ['cift'] },
    { groupId: 'sut-secimi', choiceIds: ['laktozsuz'] },
  ]);
});

test('Sonradan eklenen zorunlu grup gösterilir ve seçilmeden gönderilemez', async ({ page }) => {
  await page.goto(at('salon-12'));
  const base = await basePrice(page, 'salon-12', 'iced-latte');
  await page.getByTestId('search').fill('iced latte');
  await page.getByTestId('quick-add-iced-latte').click();
  await page.getByTestId('view-cart').click();
  await page.getByTestId('payment-PAY_LATER').click();
  await patchMenu(page, 'salon-12', (item) => {
    if (item.id === 'iced-latte')
      item.optionGroups.push({
        id: 'boyut',
        name: 'Boyut',
        min: 1,
        max: 1,
        choices: [
          { id: 'kucuk', name: 'Küçük', priceDeltaMinor: 0, available: true },
          { id: 'buyuk', name: 'Büyük', priceDeltaMinor: 2000, available: true },
        ],
      });
  });
  await refuseOnce(page, 422, 'INVALID_SELECTION', [
    { index: 0, productId: 'iced-latte', groupId: 'boyut', reason: 'MIN_NOT_MET' },
  ]);
  const refreshed = menuRefetch(page);
  await placeOrder(page);
  await refreshed;
  const line = page.getByTestId('line-iced-latte');
  await expect(line).toHaveAttribute('data-issue', 'selection');
  await line.getByTestId('edit-line').click();
  const size = page.getByRole('radiogroup', { name: /Boyut.*Zorunlu/ });
  await expect(size).toBeVisible();
  await expect(page.getByTestId('add-item')).toHaveAttribute('aria-disabled', 'true');
  // aria-disabled keeps it pressable (Playwright treats it as disabled, hence force).
  await page.getByTestId('add-item').click({ force: true });
  await expect(page.getByRole('dialog', { name: 'Iced Latte' })).toBeVisible();
  await expect(size).toHaveAccessibleDescription(/Sepete eklemek için seçim yapın/);
  await expect(page.getByTestId('missing-options')).toContainText('Boyut');
  await choice(page, 'boyut', 'buyuk').click();
  await expect(page.getByTestId('item-price')).toContainText(tl(base + 2000));
  await page.getByTestId('add-item').click();
  await expect(line).not.toHaveAttribute('data-issue');
  await expect(line).toContainText('Boyut: Büyük (+₺20)');
  // The real API does not know the group; this answer stands for a server that does.
  let sent: unknown;
  await page.route(ordersPath, async (route) => {
    sent = route.request().postDataJSON();
    await route.fulfill({
      status: 201,
      json: {
        id: '00000000-0000-4000-8000-000000000001',
        state: 'AWAITING_STAFF',
        method: 'PAY_LATER',
        currency: 'TRY',
        totalMinor: 1,
        note: '',
        createdAt: new Date().toISOString(),
        items: [],
      },
    });
  });
  await page.getByTestId('submit-order').click();
  await expect(page.getByTestId('receipt')).toBeVisible();
  expect((sent as { items: { selections: unknown }[] }).items[0]?.selections).toEqual([
    { groupId: 'boyut', choiceIds: ['buyuk'] },
  ]);
});

test('ITEM_UNAVAILABLE sonrası ürün yeniden eklenemez', async ({ page }) => {
  await page.goto(at('salon-12'));
  await page.getByTestId('quick-add-iced-latte').click();
  await page.getByTestId('quick-add-espresso').click();
  await page.getByTestId('view-cart').click();
  await page.getByTestId('payment-PAY_LATER').click();
  await patchMenu(page, 'salon-12', (item) => {
    if (item.id === 'espresso') item.available = false;
  });
  await refuseOnce(page, 409, 'ITEM_UNAVAILABLE', [
    { index: 1, productId: 'espresso', reason: 'ITEM_UNAVAILABLE' },
  ]);
  const refreshed = menuRefetch(page);
  await placeOrder(page);
  await refreshed;
  await expect(page.getByTestId('line-espresso')).toHaveAttribute('data-issue', 'unavailable');
  await page.getByTestId('close-sheet').click();
  await page.getByTestId('search').fill('espresso');
  await expect(page.getByTestId('product-espresso')).toBeVisible();
  await expect(page.getByTestId('quick-add-espresso')).toHaveCount(0);
  await page.getByTestId('product-espresso').click();
  await expect(page.getByTestId('add-item')).toBeDisabled();
  await page.keyboard.press('Escape');
  await page.getByTestId('view-cart').click();
  await expect(page.locator('[data-testid="line-espresso"]')).toHaveCount(1);
  await page.getByTestId('line-espresso').getByRole('button', { name: 'Sepetten kaldır' }).click();
  const response = await placeOrder(page);
  expect(response.status()).toBe(201);
});

test('Ret sonrası menü alınamazsa misafire yenileme yolu gösterilir', async ({ page }) => {
  await page.goto(at('salon-12'));
  await page.getByTestId('quick-add-iced-latte').click();
  await page.getByTestId('view-cart').click();
  await page.getByTestId('payment-PAY_LATER').click();
  const menu = (url: URL) => url.pathname === api('salon-12', 'menu');
  await page.route(menu, (route) => route.abort('internetdisconnected'));
  await refuseOnce(page, 409, 'PRICE_CHANGED', [
    { index: 0, productId: 'iced-latte', reason: 'PRICE_CHANGED', currentUnitMinor: 1 },
  ]);
  await placeOrder(page);
  const refresh = page.getByRole('button', { name: 'Menüyü yenile' });
  await expect(refresh).toBeVisible();
  await expect(page.getByTestId('order-problem')).toContainText('Menüyü yenileyip');
  await page.unroute(menu);
  await refresh.click();
  await page.getByTestId('view-cart').click();
  const response = await placeOrder(page);
  expect(response.status()).toBe(201);
});

test('Menü yenilenince satıştan kalkan seçim sessizce gönderilmez, düzeltilir', async ({
  page,
  stack,
}) => {
  // Reloading renders the menu on the server again: it is changed in front of a storefront of
  // its own (stack.ts), which passes the order on to the real API.
  await page.goto(stack.origin + at('salon-12'));
  await openProduct(page, 'iced-latte', 'iced latte');
  await choice(page, 'sut-secimi', 'yulaf').click();
  await page.getByTestId('add-item').click();
  await expect(page.getByTestId('view-cart')).toBeVisible();
  stack.menu = (menu) => {
    for (const item of (menu as unknown as GuestMenu).sections.flatMap((s) => s.items))
      for (const group of item.optionGroups)
        for (const option of group.choices) if (option.id === 'yulaf') option.available = false;
    return menu;
  };
  await page.reload();
  await page.getByTestId('view-cart').click();
  const line = page.getByTestId('line-iced-latte');
  await expect(line).toHaveAttribute('data-issue', 'selection');
  await expect(page.getByTestId('submit-order')).toBeDisabled();
  await line.getByTestId('edit-line').click();
  await expect(choice(page, 'sut-secimi', 'yulaf').getByRole('radio')).toBeDisabled();
  const milk = page.getByRole('radiogroup', { name: 'Süt seçimi' });
  await expect(milk).toHaveAccessibleDescription(/Önceki seçiminiz artık geçerli değil/);
  await expect(milk.getByRole('radio', { name: 'Yok', exact: true })).toBeChecked();
  await choice(page, 'sut-secimi', 'laktozsuz').click();
  await page.getByTestId('add-item').click();
  await expect(line).not.toHaveAttribute('data-issue');
  await page.getByTestId('payment-PAY_LATER').click();
  const response = await placeOrder(page);
  expect(response.status()).toBe(201);
  expect(response.request().postDataJSON().items[0].selections).toEqual([
    { groupId: 'sut-secimi', choiceIds: ['laktozsuz'] },
  ]);
});

test('Seçim paneli dar ekranlarda taşmaz, gruplar ve seçenekler adlandırılmıştır', async ({
  page,
}, info) => {
  for (const width of [320, 768]) {
    await page.setViewportSize({ width, height: 720 });
    await page.goto(at('salon-12'));
    await page.getByTestId('search').fill('burger çeşitleri');
    await page.getByTestId('quick-add-burger-cesitleri-icecek').click();
    const dialog = page.getByRole('dialog', { name: 'Burger Çeşitleri + İçecek' });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('radiogroup', { name: 'Burger seçimi' })).toBeVisible();
    await expect(dialog.getByRole('radio', { name: /Meksikan Burger.*\+₺20/ })).toBeVisible();
    await choice(page, 'set-icecek', 'limonata').click();
    await fitsViewport(page);
    const overflowing = await dialog.evaluate((root) =>
      [...root.querySelectorAll('[data-testid^="choice-"]')].some(
        (label) => label.scrollWidth > label.clientWidth + 1,
      ),
    );
    expect(overflowing).toBe(false);
    await expect(page.getByTestId('add-item')).toBeInViewport();
    await page.screenshot({ path: info.outputPath('options-' + width + '.png') });
  }
});
