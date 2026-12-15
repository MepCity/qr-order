import type { APIRequestContext, Browser, BrowserContextOptions } from '@playwright/test';
import { formatMoney } from '../src/i18n/format';
import { expect, test } from './fixtures';
import { api, at, token } from './points';

/*
 * The guest page is rendered on the server (docs/sunucuda-cizim.md): its first HTML is the menu
 * in the guest's language, the browser does not fetch it again, and what the server could not
 * fetch is said in the right notice. Tests without JavaScript read the page as the server sent it.
 */

function contextWith(browser: Browser, locale: string, extra: BrowserContextOptions = {}) {
  const { baseURL, viewport, isMobile, hasTouch } = test.info().project.use;
  return browser.newContext({
    locale,
    ...(baseURL !== undefined && { baseURL }),
    ...(viewport !== undefined && { viewport }),
    ...(isMobile !== undefined && { isMobile }),
    ...(hasTouch !== undefined && { hasTouch }),
    ...extra,
  });
}

type ApiMenu = {
  brand: { name: string };
  branch: { name: string };
  point: { label: string };
  sections: {
    id: string;
    name: string;
    items: { id: string; name: string; priceMinor: number }[];
  }[];
};

async function apiMenu(request: APIRequestContext, alias: string, locale: string) {
  const response = await request.get(api(alias, 'menu') + '?locale=' + locale);
  expect(response.ok()).toBe(true);
  return (await response.json()) as ApiMenu;
}

const priceOf = (menu: ApiMenu, id: string) =>
  menu.sections.flatMap((section) => section.items).find((item) => item.id === id)!.priceMinor;

for (const [browserLocale, cookie, lang, burger, category, point] of [
  ['en-GB', undefined, 'en', 'CLASSIC BURGER', 'ICED COFFEES', 'INDOOR • TABLE 12'],
  // The branch has no German: its own language, Turkish.
  ['de-DE', undefined, 'tr', 'KLASİK BURGER', 'SOĞUK KAHVELER', 'SALON • MASA 12'],
  // The stored choice wins over the browser language.
  ['tr-TR', 'en', 'en', 'CLASSIC BURGER', 'ICED COFFEES', 'INDOOR • TABLE 12'],
] as const) {
  test(
    'Betik olmadan ilk HTML menüdür: ' + browserLocale + (cookie ? ' + seçim ' + cookie : ''),
    async ({ browser, request }) => {
      const menu = await apiMenu(request, 'salon-12', lang);
      const venue = menu.brand.name + ' · ' + menu.branch.name;
      const context = await contextWith(browser, browserLocale, { javaScriptEnabled: false });
      if (cookie)
        await context.addCookies([
          { name: 'qr-locale', value: cookie, url: test.info().project.use.baseURL ?? '' },
        ]);
      const page = await context.newPage();
      const response = await page.goto(at('salon-12'));
      expect(response?.status()).toBe(200);
      expect(await response?.headerValue('cache-control')).toContain('no-store');
      // Language, title and robots are in the HTML as sent, before any script.
      await expect(page.locator('html')).toHaveAttribute('lang', lang);
      await expect(page).toHaveTitle(venue + ' · ' + (lang === 'en' ? 'Menu' : 'Menü'));
      await expect(page.locator('meta[name="robots"]')).toHaveAttribute(
        'content',
        /noindex, nofollow/,
      );
      await expect(page.locator('meta[property^="og:"]')).toHaveCount(0);
      expect(await page.locator('head').innerHTML()).not.toContain(token('salon-12'));
      await expect(page.locator('footer')).toContainText(venue);
      await expect(page.getByTestId('point')).toHaveText(point);
      const burgerItem = page.getByTestId('product-klasik-burger');
      await expect(burgerItem).toContainText(burger);
      await expect(burgerItem).toContainText(
        formatMoney(priceOf(menu, 'klasik-burger'), 'TRY', lang),
      );
      await expect(page.locator('#section-soguk-kahveler h2')).toHaveText(category);
      expect(await page.locator('main section[id] h2').count()).toBe(menu.sections.length);
      // Every category can be reached by a plain link without scripts.
      const link = page.locator('noscript nav a[href="#section-soguk-kahveler"]');
      await expect(link).toHaveText(category);
      await link.click();
      await expect(page).toHaveURL(/#section-soguk-kahveler$/);
      await expect(page.locator('#section-soguk-kahveler h2')).toBeInViewport();
      await context.close();
    },
  );
}

test('Tarayıcı ilk menüyü istemez, sayfa sunucunun menüsüyle etkileşimli olur', async ({
  page,
}) => {
  const requests: string[] = [];
  page.on('request', (r) => {
    if (new URL(r.url()).pathname.startsWith('/api/')) requests.push(r.url());
  });
  const response = await page.goto(at('salon-12'));
  expect(await response?.text()).toMatch(/<html lang="tr"/);
  await page.getByTestId('quick-add-iced-latte').click();
  await expect(page.getByTestId('view-cart')).toBeVisible();
  await page.waitForTimeout(500);
  expect(requests).toEqual([]);
});

test('Farklı noktalar ve işletmeler art arda veya aynı anda açılınca birbirinin menüsünü görmez', async ({
  page,
  request,
}) => {
  const aliases = ['salon-12', 'kadikoy-5', 'diger-1'] as const;
  const menus = await Promise.all(aliases.map((alias) => apiMenu(request, alias, 'tr')));
  const labels = menus.map((menu) => menu.point.label);
  expect(new Set(labels).size).toBe(aliases.length);
  // One after the other in the same tab.
  for (const [i, alias] of aliases.entries()) {
    await page.goto(at(alias));
    // The label is upper-cased for display; compare case-insensitively.
    expect((await page.getByTestId('point').textContent())?.toLocaleLowerCase('tr')).toBe(
      labels[i]!.toLocaleLowerCase('tr'),
    );
    const venue = menus[i]!.brand.name + ' · ' + menus[i]!.branch.name;
    await expect(page).toHaveTitle(venue + ' · Menü');
  }
  // The same product at its own price per branch (Kadıköy sells espresso dearer).
  expect(priceOf(menus[1]!, 'espresso')).not.toBe(priceOf(menus[0]!, 'espresso'));
  // Many at once: every page carries its own point and price, never another's.
  const pages = await Promise.all(
    Array.from({ length: 9 }, async (_, n) => {
      const i = n % aliases.length;
      const response = await request.get(at(aliases[i]!), {
        headers: { 'accept-language': 'tr-TR' },
      });
      return { i, html: await response.text() };
    }),
  );
  for (const { i, html } of pages) {
    const shown = /data-testid="point"[^>]*>([^<]*)</.exec(html)?.[1];
    expect(shown?.toLocaleLowerCase('tr')).toBe(labels[i]!.toLocaleLowerCase('tr'));
    const venue = menus[i]!.brand.name + ' · ' + menus[i]!.branch.name;
    expect(html).toContain('<title>' + venue + ' · Menü</title>');
  }
});

test.describe('the server fetch, seen from the API', () => {
  test('exactly one menu request reaches the API on first load', async ({ page, stack }) => {
    await page.goto(stack.origin + at('bahce-7'));
    await expect(page.getByTestId('quick-add-iced-latte')).toBeVisible();
    await page.waitForTimeout(1000);
    const menus = stack.menus(token('bahce-7'));
    expect(menus).toHaveLength(1);
    expect(menus[0]?.search.size).toBe(0);
    expect(menus[0]?.headers['accept-language']).toMatch(/^tr-TR/);
  });

  test('rate limited and unreachable API render their notices without scripts', async ({
    browser,
    stack,
  }) => {
    const menuPath = '/v1/q/' + token('salon-12') + '/menu';
    const context = await contextWith(browser, 'tr-TR', { javaScriptEnabled: false });
    const page = await context.newPage();
    stack.answer = (request) =>
      request.path === menuPath
        ? { status: 429, headers: { 'Retry-After': '5' }, json: { statusCode: 429 } }
        : undefined;
    let response = await page.goto(stack.origin + at('salon-12'));
    expect(response?.status()).toBe(200);
    await expect(page.getByTestId('point-error')).toHaveAttribute('data-problem', 'busy');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Şu anda çok yoğunuz');
    for (const answer of ['drop', { status: 503, json: {} }, { status: 200, json: {} }] as const) {
      stack.answer = (request) => (request.path === menuPath ? answer : undefined);
      response = await page.goto(stack.origin + at('salon-12'));
      await expect(page.getByTestId('point-error')).toHaveAttribute('data-problem', 'unavailable');
      await expect(page.getByRole('heading', { level: 1 })).toHaveText('Menüye ulaşılamıyor');
      expect(await response?.text()).not.toMatch(/Error:|at [\w.]+ \(/);
    }
    // An unknown point is a 404.
    stack.answer = (request) =>
      request.path === menuPath ? { status: 404, json: { statusCode: 404 } } : undefined;
    response = await page.goto(stack.origin + at('salon-12'));
    expect(response?.status()).toBe(404);
    await context.close();
  });

  test('a slow API streams the loading notice first, then the menu, in the same response', async ({
    page,
    stack,
  }) => {
    stack.delay = 2500;
    await page.goto(stack.origin + at('salon-12'), { waitUntil: 'commit' });
    await expect(page.getByTestId('menu-loading')).toBeVisible();
    await expect(page.getByTestId('product-iced-latte')).toBeVisible({ timeout: 10_000 });
    await expect(page.locator('html')).toHaveAttribute('lang', 'tr');
    await page.getByTestId('quick-add-iced-latte').click();
    await expect(page.getByTestId('view-cart')).toBeVisible();
    expect(stack.menus(token('salon-12'))).toHaveLength(1);
  });

  test('a late unknown point answers 200 and says so once scripts run', async ({ page, stack }) => {
    const menuPath = '/v1/q/' + token('salon-12') + '/menu';
    stack.delay = 1500;
    stack.answer = (request) =>
      request.path === menuPath ? { status: 404, json: { statusCode: 404 } } : undefined;
    // The budget has passed, so the status was already sent as 200.
    const response = await page.goto(stack.origin + at('salon-12'));
    expect(response?.status()).toBe(200);
    await expect(page.getByTestId('point-error')).toHaveAttribute('data-problem', 'invalid');
    await expect(page.getByTestId('point-error').locator('button')).toHaveCount(0);
  });

  test('a late API failure says unavailable and the retry recovers', async ({ page, stack }) => {
    const menuPath = '/v1/q/' + token('salon-12') + '/menu';
    stack.delay = 1500;
    stack.answer = (request) => (request.path === menuPath ? { status: 503, json: {} } : undefined);
    const response = await page.goto(stack.origin + at('salon-12'));
    expect(response?.status()).toBe(200);
    await expect(page.getByTestId('point-error')).toHaveAttribute('data-problem', 'unavailable');
    stack.answer = undefined;
    stack.delay = 0;
    await page.getByTestId('point-error').getByRole('button').click();
    await expect(page.getByTestId('product-iced-latte')).toBeVisible();
  });
});
