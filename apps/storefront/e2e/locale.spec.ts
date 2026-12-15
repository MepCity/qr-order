import type { Browser, Page, Request } from '@playwright/test';
import { expect, test } from './fixtures';
import { formatMoney } from '../src/i18n/format';
import { switchLanguage } from './language';
import type { Stack } from './stack';
import { api, at, token } from './points';

/*
 * The storefront's language comes from data: the branch's locales, the guest's explicit choice,
 * then the browser languages, then the branch default (docs/ceviri-katmani.md).
 */

function contextWith(browser: Browser, locale: string) {
  const { baseURL, viewport, isMobile, hasTouch } = test.info().project.use;
  // Optional properties are spread only when set: exactOptionalPropertyTypes rejects explicit undefined.
  return browser.newContext({
    locale,
    ...(baseURL !== undefined && { baseURL }),
    ...(viewport !== undefined && { viewport }),
    ...(isMobile !== undefined && { isMobile }),
    ...(hasTouch !== undefined && { hasTouch }),
  });
}

const isMenu = (alias: string) => (request: Request) =>
  new URL(request.url()).pathname === api(alias, 'menu');

/** Menu requests of the page, as `?locale=` values ('' when the API negotiates the header). */
function menuRequests(page: Page, alias: string) {
  const seen: string[] = [];
  page.on('request', (request) => {
    if (isMenu(alias)(request)) seen.push(new URL(request.url()).searchParams.get('locale') ?? '');
  });
  return seen;
}

const html = (page: Page) => page.locator('html');
const isMenuUrl = (alias: string) => (url: URL) => url.pathname === api(alias, 'menu');

/**
 * Simulates a branch with a third language and another currency: the storefront has no German
 * catalog, so its interface falls back to English while the content is German (the English
 * names stand in for German ones). The server renders the first menu, so the change is made in
 * front of a storefront of its own (stack.ts), for the server's and the browser's requests alike.
 */
function threeLanguages(stack: Stack) {
  stack.upstream = ({ search }) => {
    const query = new URLSearchParams(search);
    if (query.get('locale') === 'de') query.set('locale', 'en');
    return query;
  };
  stack.menu = (menu, { search }) => ({
    ...menu,
    locales: ['tr', 'en', 'de'],
    currency: 'EUR',
    ...(search.get('locale') === 'de' ? { locale: 'de' } : {}),
  });
}

test('Tarayıcı dili İngilizce ise menü İngilizce, desteklenmeyen dilde şube dilinde açılır', async ({
  browser,
}) => {
  const english = await contextWith(browser, 'en-GB');
  const page = await english.newPage();
  const requests = menuRequests(page, 'salon-12');
  await page.goto(at('salon-12'));
  await expect(page.getByTestId('product-klasik-burger')).toContainText('CLASSIC BURGER');
  await expect(html(page)).toHaveAttribute('lang', 'en');
  await expect(page.getByTestId('search')).toHaveAccessibleName('Search menu');
  await expect(page.getByTestId('point')).toHaveText('INDOOR • TABLE 12');
  const select = page.getByTestId('language');
  await expect(select).toHaveValue('en');
  await expect(select.locator('option')).toHaveText(['Türkçe', 'English']);
  await expect(select.locator('option[value="tr"]')).toHaveAttribute('lang', 'tr');
  // The server fetched the menu in the browser language; the browser asked for nothing.
  expect(requests).toEqual([]);
  await english.close();

  const german = await contextWith(browser, 'de-DE');
  const other = await german.newPage();
  await other.goto(at('salon-12'));
  await expect(other.getByTestId('product-klasik-burger')).toContainText('KLASİK BURGER');
  await expect(html(other)).toHaveAttribute('lang', 'tr');
  await expect(other.getByTestId('search')).toHaveAccessibleName('Menüde ara');
  await expect(other.getByTestId('point')).toHaveText('SALON • MASA 12');
  await german.close();
});

test('Accept-Language yoksa tarayıcı dilleri kullanılır, seçim çereze yazılmaz', async ({
  browser,
  stack,
}) => {
  const context = await contextWith(browser, 'en-GB');
  const page = await context.newPage();
  // The server fetches the page without the header (a proxy dropped it); the browser keeps it.
  await page.route(
    (url) => url.pathname.startsWith('/q/'),
    (route) => route.continue({ headers: { ...route.request().headers(), 'accept-language': '' } }),
  );
  await page.goto(stack.origin + at('salon-12'));
  await expect(page.getByTestId('product-klasik-burger')).toContainText('CLASSIC BURGER');
  // The server really saw no language (Node's fetch adds `*` itself); the browser negotiated.
  expect(stack.menus(token('salon-12'))[0]?.headers['accept-language'] ?? '*').toBe('*');
  await expect(html(page)).toHaveAttribute('lang', 'en');
  await expect(page.getByTestId('language')).toHaveValue('en');
  expect((await context.cookies()).some((c) => c.name === 'qr-locale')).toBe(false);
  await context.close();
});

test('Açık dil seçimi yeniden yüklemede korunur ve tarayıcı dilinin önüne geçer', async ({
  browser,
}) => {
  const context = await contextWith(browser, 'en-US');
  const page = await context.newPage();
  await page.goto(at('salon-12'));
  await expect(html(page)).toHaveAttribute('lang', 'en');
  await switchLanguage(page, 'tr');
  await expect(page.getByTestId('product-klasik-burger')).toContainText('KLASİK BURGER');
  const requests = menuRequests(page, 'salon-12');
  await page.reload();
  await expect(page.getByTestId('product-klasik-burger')).toContainText('KLASİK BURGER');
  await expect(html(page)).toHaveAttribute('lang', 'tr');
  await expect(page.getByTestId('language')).toHaveValue('tr');
  // The server read the stored choice from the cookie; the browser asked for nothing.
  expect(requests).toEqual([]);
  // Another point, a new tab: the choice is the guest's, not the point's.
  const second = await context.newPage();
  await second.goto(at('bahce-7'));
  await expect(second.getByTestId('search')).toHaveAccessibleName('Menüde ara');
  await expect(html(second)).toHaveAttribute('lang', 'tr');
  await context.close();
});

test('Dil değişiminde sepet, kategori ve arama korunur, içerik o dilde yeniden çekilir', async ({
  page,
}) => {
  const requests = menuRequests(page, 'salon-12');
  await page.goto(at('salon-12'));
  await expect(html(page)).toHaveAttribute('lang', 'tr');
  // A product with a paid option and one with a required option.
  await page.getByTestId('search').fill('iced latte');
  await page.getByTestId('product-iced-latte').click();
  await page.getByTestId('choice-sut-secimi-yulaf').click();
  await page.getByTestId('add-item').click();
  await page.getByTestId('search').fill('klasik');
  await page.getByTestId('quick-add-klasik-burger').click();
  await page.getByTestId('choice-pisirme-derecesi-orta').click();
  await page.getByTestId('add-item').click();
  await expect(page.getByTestId('view-cart')).toContainText('2');

  // The search survives the switch and runs over the new names.
  await page.getByTestId('search').fill('burger');
  await switchLanguage(page, 'en');
  await expect(page.getByTestId('search')).toHaveValue('burger');
  await expect(page.getByTestId('product-klasik-burger')).toContainText('CLASSIC BURGER');
  expect(requests).toEqual(['en']);

  // The active category survives the switch, under its name in the new language.
  await page.getByTestId('category-index').click();
  await page.getByTestId('category-soguk-kahveler').click();
  const current = page.locator('nav button[aria-current="true"]');
  await expect(current).toHaveText('ICED COFFEES');
  await expect(current).toHaveAccessibleName('Iced Coffees');
  await switchLanguage(page, 'tr');
  await expect(current).toHaveText('SOĞUK KAHVELER');
  await expect(current).toHaveAccessibleName('Soğuk Kahveler');
  // Every switch fetches the menu again, also back to a language shown before.
  await switchLanguage(page, 'en');
  expect(requests).toEqual(['en', 'tr', 'en']);
  await expect(current).toHaveText('ICED COFFEES');

  // The bag kept both lines and names them, options included, in the new language.
  await page.getByTestId('view-cart').click();
  await expect(page.getByRole('dialog', { name: 'My bag' })).toBeVisible();
  const latte = page.getByTestId('line-iced-latte');
  await expect(latte.getByTestId('chosen-options')).toHaveText('Milk: Oat milk (+₺50)');
  const burger = page.getByTestId('line-klasik-burger');
  await expect(burger).toContainText('Classic Burger');
  await expect(burger.getByTestId('chosen-options')).toContainText('Doneness');
  await page.getByTestId('close-sheet').click();
  await switchLanguage(page, 'tr');
  await page.getByTestId('view-cart').click();
  await expect(latte.getByTestId('chosen-options')).toHaveText('Süt seçimi: Yulaf sütü (+₺50)');
  await expect(burger).toContainText('Klasik Burger');
});

test('Fiyatlar menünün para birimiyle Intl üzerinden yazılır, dil listesi veriden gelir', async ({
  page,
  stack,
}) => {
  threeLanguages(stack);
  await page.goto(stack.origin + at('salon-12'));
  const latte = page.getByTestId('product-iced-latte');
  await expect(latte).toBeVisible();
  await expect(latte).toContainText(/€\d/);
  await expect(latte).not.toContainText('₺');
  const select = page.getByTestId('language');
  await expect(select.locator('option')).toHaveText(['Türkçe', 'English', 'Deutsch']);
  await switchLanguage(page, 'de');
  await expect(page.getByTestId('search')).toHaveAccessibleName('Search menu');
  // The document is German; the interface around it is English and marked so, the content
  // inside keeps German, brand copy says which language it is in.
  await expect(html(page)).toHaveAttribute('lang', 'de');
  const root = page.locator('header').locator('xpath=..');
  await expect(root).toHaveAttribute('lang', 'en');
  await expect(latte.locator('[lang="de"]')).toHaveCount(1);
  await expect(page.getByTestId('point')).toHaveAttribute('lang', 'de');
  // The typed query is German; the control's name is the English interface text.
  await expect(page.getByTestId('search')).toHaveAttribute('lang', 'de');
  const tabs = page.locator('nav button[data-tab-id]');
  await expect(tabs.first().locator('[lang="de"]')).toHaveCount(1);
  await expect(page.locator('h1')).toHaveAttribute('lang', 'en');
  await expect(page.getByTestId('showcase').getByRole('heading', { level: 2 })).toHaveAttribute(
    'lang',
    'de',
  );
  await expect(page.getByTestId('showcase').locator('[lang="en"]').first()).toBeVisible();
  await page.getByTestId('category-index').click();
  await expect(page.getByTestId('category-all')).not.toHaveAttribute('lang', /./);
  await expect(page.getByTestId('category-soguk-kahveler')).toHaveAttribute('lang', 'de');
  await expect(page.getByTestId('category-soguk-kahveler').locator('small')).toHaveAttribute(
    'lang',
    'en',
  );
  await page.keyboard.press('Escape');
  await latte.click();
  const sheet = page.getByRole('dialog').locator('[lang="en"]').first();
  await expect(sheet).toContainText('Add to bag');
  await expect(page.getByRole('dialog').getByRole('heading', { level: 2 })).toHaveAttribute(
    'lang',
    'de',
  );
  await expect(page.getByTestId('group-sut-secimi').locator('legend [lang="de"]')).toHaveCount(1);
  await page.getByTestId('close-sheet').click();
  // German writes the sign after the amount, separated by a no-break space.
  await expect(latte).toContainText(/\d[\u00a0\u202f]€/);
});

test('İngilizce sipariş baştan sona verilir, seçenek adları ve fiş İngilizcedir', async ({
  browser,
}) => {
  const context = await contextWith(browser, 'en-US');
  const page = await context.newPage();
  await page.goto(at('salon-12'));
  const base = await page.request
    .get(api('salon-12', 'menu') + '?locale=en')
    .then((r) => r.json())
    .then(
      (menu: { sections: { items: { id: string; priceMinor: number }[] }[] }) =>
        menu.sections.flatMap((s) => s.items).find((i) => i.id === 'klasik-burger')!.priceMinor,
    );
  // Names differ between the languages: Klasik Burger, Pişirme derecesi, Orta pişmiş.
  await page.getByTestId('search').fill('classic burger');
  await expect(page.getByTestId('product-klasik-burger')).toContainText(
    formatMoney(base, 'TRY', 'en'),
  );
  await page.getByTestId('product-klasik-burger').click();
  const dialog = page.getByRole('dialog', { name: 'Classic Burger' });
  await expect(dialog.getByRole('radiogroup', { name: /Doneness.*Required/ })).toBeVisible();
  await page.getByTestId('choice-pisirme-derecesi-orta').click();
  await expect(page.getByTestId('item-price')).toHaveText(
    'Unit price with your choices: ' + formatMoney(base, 'TRY', 'en'),
  );
  await page.getByTestId('add-item').click();
  await page.getByTestId('view-cart').click();
  await page.getByTestId('payment-PAY_LATER').click();
  await expect(page.getByTestId('payment-PAY_LATER')).toContainText('Pay at the end');
  const response = page.waitForResponse(
    (r) =>
      new URL(r.url()).pathname === api('salon-12', 'orders') && r.request().method() === 'POST',
  );
  await page.getByTestId('submit-order').click();
  expect((await response).status()).toBe(201);
  const receipt = page.getByTestId('receipt');
  await expect(receipt).toContainText('Awaiting staff approval');
  // Stored in the branch language, shown in the guest's: the ids name today's English text.
  await expect(receipt).toContainText('Doneness: Medium');
  await expect(receipt).toContainText('Classic Burger');
  await expect(receipt).not.toContainText('Klasik');
  await expect(receipt).not.toContainText('pişmiş');
  await expect(receipt).toContainText(formatMoney(base, 'TRY', 'en'));
  await expect(receipt.locator('[lang="tr"]')).toHaveCount(0);
  await context.close();
});

test('Dil yüklenemezse eski dil ve sepet kalır, uyarı görünür', async ({ page }) => {
  await page.goto(at('salon-12'));
  await page.getByTestId('quick-add-iced-latte').click();
  await page.route(
    (url) => url.pathname === api('salon-12', 'menu') && url.searchParams.get('locale') === 'en',
    (route) => route.abort('internetdisconnected'),
  );
  await page.getByTestId('language').selectOption('en');
  await expect(page.getByTestId('language-failed')).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('lang', 'tr');
  await expect(page.getByTestId('language')).toHaveValue('tr');
  await expect(page.getByTestId('view-cart')).toBeVisible();
  // The failed language was not stored as the guest's choice.
  expect((await page.context().cookies()).some((c) => c.name === 'qr-locale')).toBe(false);
});

test('Dil her değişimde taze çekilir: geri dönüşte güncel fiyat görünür', async ({ page }) => {
  let bump = 0;
  await page.route(isMenuUrl('salon-12'), async (route) => {
    const response = await route.fetch();
    const menu = await response.json();
    for (const section of menu.sections)
      for (const item of section.items) if (item.id === 'iced-latte') item.priceMinor += bump;
    await route.fulfill({ response, json: menu });
  });
  const requests = menuRequests(page, 'salon-12');
  await page.goto(at('salon-12'));
  const latte = page.getByTestId('product-iced-latte');
  const base = await page.request
    .get(api('salon-12', 'menu') + '?locale=tr')
    .then((r) => r.json())
    .then(
      (menu: { sections: { items: { id: string; priceMinor: number }[] }[] }) =>
        menu.sections.flatMap((s) => s.items).find((i) => i.id === 'iced-latte')!.priceMinor,
    );
  await expect(latte).toContainText(formatMoney(base, 'TRY', 'tr'));
  await switchLanguage(page, 'en');
  // The price changes on the server while the guest reads the English menu.
  bump = 1000;
  await switchLanguage(page, 'tr');
  await expect(latte).toContainText(formatMoney(base + 1000, 'TRY', 'tr'));
  expect(requests).toEqual(['en', 'tr']);
});

test('Geciken dil yanıtı, arada sipariş reddiyle yapılan yenilemeyi bozmaz', async ({ page }) => {
  await page.goto(at('salon-12'));
  await page.getByTestId('quick-add-iced-latte').click();
  let release = () => {};
  const gate = new Promise<void>((resolve) => (release = resolve));
  const english = (url: URL) =>
    isMenuUrl('salon-12')(url) && url.searchParams.get('locale') === 'en';
  await page.route(english, async (route) => {
    const response = await route.fetch();
    await gate;
    await route.fulfill({ response });
  });
  const select = page.getByTestId('language');
  await select.selectOption('en');
  await expect(select).toHaveAttribute('aria-busy', 'true');
  await page.getByTestId('view-cart').click();
  await page.getByTestId('payment-PAY_LATER').click();
  await page.route(
    '**' + api('salon-12', 'orders'),
    (route) =>
      route.fulfill({
        status: 409,
        json: {
          statusCode: 409,
          message: 'PRICE_CHANGED',
          details: { items: [{ index: 0, productId: 'iced-latte', reason: 'PRICE_CHANGED' }] },
        },
      }),
    { times: 1 },
  );
  const refreshed = page.waitForResponse((r) => {
    const url = new URL(r.url());
    return isMenuUrl('salon-12')(url) && url.searchParams.get('locale') === 'tr';
  });
  await page.getByTestId('submit-order').click();
  await refreshed;
  await expect(page.getByTestId('order-problem')).toBeVisible();
  // The refresh superseded the switch: the selector shows the language on screen at once.
  await expect(select).not.toHaveAttribute('aria-busy', 'true');
  await expect(select).toHaveValue('tr');
  // The English answer arrives late and is dropped.
  const late = page.waitForResponse((r) => english(new URL(r.url())));
  release();
  await late;
  await page.waitForTimeout(500);
  await expect(html(page)).toHaveAttribute('lang', 'tr');
  await expect(select).toHaveValue('tr');
  await expect(page.getByRole('dialog', { name: 'Sepetim' })).toBeVisible();
  // The selector is not stuck: a new switch works.
  await page.unroute(english);
  await page.getByTestId('close-sheet').click();
  await switchLanguage(page, 'en');
  await expect(page.getByTestId('view-cart')).toBeVisible();
});

test('Dil seçici yalnız klavyeyle üç dil arasında gezilir, odak kontrolde kalır', async ({
  page,
  stack,
}) => {
  threeLanguages(stack);
  await page.goto(stack.origin + at('salon-12'));
  const select = page.getByTestId('language');
  await expect(select.locator('option')).toHaveText(['Türkçe', 'English', 'Deutsch']);
  // English answers only after German was chosen: the second change comes while the first is
  // still loading, as when arrow keys commit every step (Windows, Linux).
  let release = () => {};
  const gate = new Promise<void>((resolve) => (release = resolve));
  await page.route(
    (url) => isMenuUrl('salon-12')(url) && url.searchParams.get('locale') === 'en',
    async (route) => {
      await gate;
      await route.fallback();
    },
  );
  await select.focus();
  // Typing a language's first letter moves the closed select to it on every platform (arrow
  // keys open the list on macOS). Type-ahead joins letters typed within a second, hence the waits.
  await page.keyboard.press('e');
  await expect(select).toHaveAttribute('aria-busy', 'true');
  await page.waitForTimeout(1100);
  await page.keyboard.press('d');
  release();
  await expect(select).toBeFocused();
  await expect(html(page)).toHaveAttribute('lang', 'de');
  await expect(select).toHaveValue('de');
  await expect(select).toBeFocused();
  await expect(select).not.toHaveAttribute('aria-busy', 'true');
  // Announced politely, in the language now shown (its interface catalog is English).
  await expect(page.getByTestId('language-status')).toHaveText('Menu language: Deutsch');
  await page.waitForTimeout(1100);
  await page.keyboard.press('t');
  await expect(html(page)).toHaveAttribute('lang', 'tr');
  await expect(page.getByTestId('language-status')).toHaveText('Menü dili: Türkçe');
  await expect(select).toBeFocused();
});

test('Dil değişse de yanıtı kaybolan sipariş aynı anahtar ve gövdeyle tekrarlanır', async ({
  page,
}) => {
  await page.goto(at('salon-12'));
  await page.getByTestId('quick-add-iced-latte').click();
  await page.getByTestId('view-cart').click();
  await page.getByTestId('payment-PAY_LATER').click();
  const attempts: { key: string | null; body: string | null }[] = [];
  await page.route('**' + api('salon-12', 'orders'), async (route) => {
    const response = await route.fetch();
    attempts.push({
      key: await route.request().headerValue('idempotency-key'),
      body: route.request().postData(),
    });
    // The server recorded the order; only the browser loses the first answer.
    if (attempts.length === 1) await route.abort('connectionreset');
    else await route.fulfill({ response });
  });
  await page.getByTestId('submit-order').click();
  await expect(page.getByTestId('submit-order')).toContainText('Tekrar dene');
  await page.getByTestId('close-sheet').click();
  await switchLanguage(page, 'en');
  await page.getByTestId('view-cart').click();
  await expect(page.getByTestId('submit-order')).toContainText('Retry');
  await page.getByTestId('submit-order').click();
  await expect(page.getByTestId('receipt')).toBeVisible();
  expect(attempts).toHaveLength(2);
  expect(attempts[0]?.key).toBeTruthy();
  // Byte for byte the same request: the language never reaches the order.
  expect(attempts[1]).toEqual(attempts[0]);
});
