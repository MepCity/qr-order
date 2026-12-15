import type { Browser, Page, Route } from '@playwright/test';
import { expect, test } from './fixtures';
import { switchLanguage } from './language';
import type { Answer, Seen } from './stack';
import { api, at, slot, token } from './points';

const ordersPath = '**' + api('salon-12', 'orders');
const isOrder = (url: string) => new URL(url).pathname === api('salon-12', 'orders');

/** Products whose required group has to be chosen before they can be added. */
const REQUIRED: Record<string, [group: string, choice: string]> = {
  'klasik-burger': ['pisirme-derecesi', 'orta'],
};

async function quickAdd(page: Page, ...ids: string[]) {
  for (const id of ids) {
    await page.getByTestId('search').fill('');
    const add = page.getByTestId('quick-add-' + id);
    await add.scrollIntoViewIfNeeded();
    await add.click();
    const required = REQUIRED[id];
    if (required) {
      // Quick add opens the options instead of adding without them.
      await page.getByTestId('choice-' + required.join('-')).click();
      await page.getByTestId('add-item').click();
      await expect(page.getByRole('dialog')).toBeHidden();
    }
  }
}

async function openBag(page: Page, code = 'salon-12', ...ids: string[]) {
  await page.goto(at(code));
  await quickAdd(page, ...(ids.length ? ids : ['iced-latte']));
  await page.getByTestId('view-cart').click();
  await expect(page.getByTestId('submit-order')).toBeVisible();
}

/** Lets the real API record the order, then drops the response on the way to the browser. */
async function loseFirstResponse(route: Route, seen: { key: string | null; id: string }[]) {
  const response = await route.fetch();
  const body = await response.json();
  seen.push({ key: await route.request().headerValue('idempotency-key'), id: body.id });
  if (seen.length === 1) await route.abort('connectionreset');
  else await route.fulfill({ response });
}

function newContext(browser: Browser) {
  const { baseURL, viewport, locale, isMobile, hasTouch } = test.info().project.use;
  // Optional properties are spread only when set: exactOptionalPropertyTypes rejects explicit undefined.
  return browser.newContext({
    ...(baseURL !== undefined && { baseURL }),
    ...(viewport !== undefined && { viewport }),
    ...(locale !== undefined && { locale }),
    ...(isMobile !== undefined && { isMobile }),
    ...(hasTouch !== undefined && { hasTouch }),
  });
}

test('Kök adres karşılama sayfasıdır ve sipariş sunmaz', async ({ page }) => {
  const api: string[] = [];
  page.on('request', (r) => {
    if (r.url().includes('/api/')) api.push(r.url());
  });
  await page.goto('/');
  const landing = page.getByTestId('landing');
  await expect(landing.getByRole('heading', { level: 1 })).toHaveText('Menü için QR kodunu okutun');
  await expect(landing).toContainText('Scan the QR code');
  await expect(page.getByRole('button')).toHaveCount(0);
  await expect(page.getByTestId('open-cart')).toHaveCount(0);
  await expect(page.getByTestId('submit-order')).toHaveCount(0);
  await expect(page.locator('[data-testid^="product-"]')).toHaveCount(0);
  await expect(page.locator('img')).toHaveCount(0);
  expect(api).toEqual([]);
  await page.goto(at('salon-12') + '/yok');
  await expect(page.getByTestId('not-found')).toContainText('Sayfa bulunamadı');
});

test('Sayfalar sıkı CSP altında ihlal olmadan çalışır', async ({ page }) => {
  await page.addInitScript(() => {
    const seen: string[] = [];
    (window as unknown as { cspViolations: string[] }).cspViolations = seen;
    document.addEventListener('securitypolicyviolation', (e) =>
      seen.push(e.violatedDirective + ' ' + e.blockedURI),
    );
  });
  const errors: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  for (const path of ['/', at('salon-12')]) {
    const response = await page.goto(path);
    const policy = (await response?.headerValue('content-security-policy')) ?? '';
    expect(policy).toContain("default-src 'self'");
    expect(policy).toMatch(/script-src 'self' 'nonce-[^']+' 'strict-dynamic'/);
    expect(policy).not.toContain('unsafe-inline');
    expect(await response?.headerValue('permissions-policy')).toContain('camera=()');
    expect(await response?.headerValue('strict-transport-security')).toContain('max-age=');
  }
  await page.getByTestId('product-iced-latte').click();
  await page.getByTestId('add-item').click();
  await page.getByTestId('view-cart').click();
  await page.getByTestId('submit-order').click();
  await expect(page.getByTestId('receipt')).toBeVisible();
  expect(
    await page.evaluate(() => (window as unknown as { cspViolations: string[] }).cspViolations),
  ).toEqual([]);
  expect(errors.filter((text) => /Content Security Policy|CSP/i.test(text))).toEqual([]);
});

test('Aynı masada iki cihaz ayrı turlar halinde sipariş verir', async ({ browser }) => {
  const first = await newContext(browser);
  const second = await newContext(browser);
  try {
    const pages = [await first.newPage(), await second.newPage()];
    const ids: string[] = [];
    for (const [i, page] of pages.entries()) {
      await openBag(page, 'salon-12', i === 0 ? 'iced-latte' : 'klasik-burger');
      const response = page.waitForResponse(
        (r) => isOrder(r.url()) && r.request().method() === 'POST',
      );
      await page.getByTestId('submit-order').click();
      const result = await response;
      expect(result.status()).toBe(201);
      ids.push((await result.json()).id);
      await expect(page.getByTestId('receipt')).toContainText(
        i === 0 ? 'Iced Latte' : 'Klasik Burger',
      );
      await expect(page.getByTestId('receipt')).not.toContainText(
        i === 0 ? 'Klasik Burger' : 'Iced Latte',
      );
    }
    expect(new Set(ids).size).toBe(2);
  } finally {
    await first.close();
    await second.close();
  }
});

test('Bekleyen sipariş 401 alırsa sepet açık bir seçimle taslağa döner', async ({ page }) => {
  await openBag(page);
  await page.getByTestId('order-note').fill('Kurtarma');
  const keys: (string | null)[] = [];
  let calls = 0;
  await page.route(ordersPath, async (route) => {
    calls++;
    keys.push(await route.request().headerValue('idempotency-key'));
    if (calls === 1) await route.abort('connectionreset');
    else
      await route.fulfill({
        status: 401,
        json: { statusCode: 401, message: 'SESSION_INVALID' },
      });
  });
  const submit = page.getByTestId('submit-order');
  await submit.click();
  await expect(submit).toContainText('Tekrar dene');
  await submit.click();
  const problem = page.getByTestId('order-problem');
  await expect(problem).toContainText('personele sorun');
  await expect(submit).toHaveCount(0);
  // Nothing is re-sent with a new key until the guest decides.
  await page.waitForTimeout(300);
  expect(calls).toBe(2);
  await page.reload();
  await expect(submit).toContainText('Tekrar dene');
  await submit.click();
  await expect(page.getByTestId('keep-draft')).toBeVisible();
  expect(calls).toBe(3);
  expect(new Set(keys).size).toBe(1);

  await page.unroute(ordersPath);
  await page.getByTestId('keep-draft').click();
  await expect(problem).toContainText('taslak');
  await expect(page.getByTestId('line-iced-latte')).toBeVisible();
  await expect(page.getByTestId('order-note')).toBeEnabled();
  await expect(page.getByTestId('order-note')).toHaveValue('Kurtarma');
  await expect(submit).toContainText('Yeni sipariş olarak gönder');
  const posted = page.waitForRequest((r) => isOrder(r.url()) && r.method() === 'POST');
  await submit.click();
  const request = await posted;
  expect(await request.headerValue('idempotency-key')).not.toBe(keys[0]);
  await expect(page.getByTestId('receipt')).toContainText('Kurtarma');
});

test('Bekleyen sipariş yeni sekmede aynı anahtarla sürer ve ikinci sipariş oluşmaz', async ({
  context,
  page,
}) => {
  const seen: { key: string | null; id: string }[] = [];
  await context.route(ordersPath, (route) => loseFirstResponse(route, seen));
  await openBag(page, 'salon-12', 'iced-latte', 'klasik-burger');
  await page.getByTestId('submit-order').click();
  await expect(page.getByTestId('submit-order')).toContainText('Tekrar dene');
  expect(seen).toHaveLength(1);

  const rescan = await context.newPage();
  await rescan.goto(at('salon-12'));
  await expect(rescan.getByTestId('order-problem')).toContainText('aynı siparişi');
  await expect(rescan.getByTestId('line-iced-latte')).toBeVisible();
  // The attempt carries the line's options into the new tab.
  await expect(rescan.getByTestId('line-klasik-burger')).toContainText('Orta pişmiş');
  await expect(rescan.getByTestId('order-note')).toBeDisabled();
  await rescan.getByTestId('submit-order').click();
  await expect(rescan.getByTestId('receipt')).toBeVisible();
  expect(seen).toHaveLength(2);
  expect(seen[1]).toEqual(seen[0]);

  // The first tab still holds the same attempt. It finds it recorded by the other tab and shows
  // that order without sending again (docs/kararlar.md 13).
  await page.getByTestId('submit-order').click();
  await expect(page.getByTestId('receipt')).toContainText(seen[0]!.id.slice(0, 8).toUpperCase());
  expect(seen).toHaveLength(2);

  // Once resolved, a third tab starts with an empty, editable bag.
  const later = await context.newPage();
  await later.goto(at('salon-12'));
  await later.getByTestId('open-cart').click();
  await expect(later.getByText('Sepetiniz henüz boş.')).toBeVisible();
});

test('Bir sekmede sipariş beklerken diğer sekme kendi sepetini korur, o sonuçlanınca gönderir', async ({
  context,
  page,
}) => {
  const seen: { key: string | null; id: string }[] = [];
  const other = await context.newPage();
  await openBag(other);
  await context.route(ordersPath, (route) => loseFirstResponse(route, seen));
  await openBag(page, 'salon-12', 'klasik-burger');
  await page.getByTestId('submit-order').click();
  await expect(page.getByTestId('submit-order')).toContainText('Tekrar dene');
  // The other tab's own bag is a different order: it is kept, not replaced by the waiting one.
  await other.getByTestId('submit-order').click();
  await expect(other.getByTestId('order-problem')).toContainText('hâlâ onay bekliyor');
  await expect(other.getByTestId('line-iced-latte')).toBeVisible();
  await expect(other.getByTestId('line-klasik-burger')).toHaveCount(0);
  await expect(other.getByTestId('submit-order')).toBeEnabled();
  expect(seen).toHaveLength(1);
  // The waiting order is settled in its own tab, under its key ...
  await page.getByTestId('submit-order').click();
  await expect(page.getByTestId('receipt')).toBeVisible();
  expect(seen).toHaveLength(2);
  expect(seen[1]).toEqual(seen[0]);
  // ... and then the other bag goes out as its own order.
  await other.getByTestId('submit-order').click();
  await expect(other.getByTestId('receipt')).toBeVisible();
  expect(seen).toHaveLength(3);
  expect(seen[2]!.key).not.toBe(seen[0]!.key);
  expect(seen[2]!.id).not.toBe(seen[0]!.id);
});

test('POLICY_CHANGED bekleyen denemeyi bırakır ve menü yenilemesi ister', async ({ page }) => {
  await openBag(page);
  await page.route(ordersPath, (route) =>
    route.fulfill({ status: 409, json: { statusCode: 409, message: 'POLICY_CHANGED' } }),
  );
  await page.getByTestId('submit-order').click();
  await expect(page.getByTestId('order-problem')).toContainText('ödeme koşulları değişti');
  const refresh = page.getByRole('button', { name: 'Menüyü yenile' });
  await expect(refresh).toBeVisible();
  await page.unroute(ordersPath);
  await refresh.click();
  await page.getByTestId('open-cart').click();
  await expect(page.getByTestId('submit-order')).toContainText('Sipariş ver');
  await expect(page.getByTestId('order-note')).toBeEnabled();
  expect(
    await page.evaluate((key) => localStorage.getItem(key), 'qr:pending:v5:' + slot('salon-12')),
  ).toBeNull();
});

test('Tarayıcı depolamasında QR anahtarı geçmez; eski anahtarlar temizlenir', async ({ page }) => {
  const legacy = 'qr:pending:v2:' + token('salon-12');
  await page.goto(at('salon-12'));
  await page.evaluate((key) => localStorage.setItem(key, '{}'), legacy);
  await openBag(page);
  await page.route(ordersPath, (route) => route.abort('connectionreset'));
  await page.getByTestId('submit-order').click();
  await expect(page.getByTestId('order-problem')).toBeVisible();
  const stored = await page.evaluate(() => {
    const dump = (store: Storage) =>
      Array.from({ length: store.length }, (_, i) => store.key(i) ?? '').map(
        (key) => key + '=' + (store.getItem(key) ?? ''),
      );
    return [...dump(localStorage), ...dump(sessionStorage)];
  });
  expect(stored.some((entry) => entry.startsWith('qr:pending:v5:' + slot('salon-12')))).toBe(true);
  expect(stored.some((entry) => entry.startsWith('qr:cart:v5:' + slot('salon-12')))).toBe(true);
  for (const entry of stored) expect(entry.split('=')[0]).not.toContain(token('salon-12'));
  expect(stored.some((entry) => entry.startsWith(legacy))).toBe(false);
});

test('429 menüde sınırlı ve gecikmeli yeniden denenir, sonra yoğunluk mesajı çıkar', async ({
  page,
  stack,
}) => {
  // The page is rendered by a storefront of its own: its menu request is the server's.
  const menuPath = '/v1/q/' + token('bahce-7') + '/menu';
  const limit = (request: Seen): Answer | undefined =>
    request.path === menuPath
      ? {
          status: 429,
          headers: { 'Retry-After': '1' },
          json: { statusCode: 429, message: 'RATE_LIMITED' },
        }
      : undefined;
  stack.answer = limit;
  await page.goto(stack.origin + at('bahce-7'));
  const problem = page.getByTestId('point-error');
  // The server tried once and says so at once; the browser retries after Retry-After.
  await expect(problem).toContainText('çok yoğunuz');
  // Tried once by the server and retried at most twice by the browser, then left to the guest.
  await expect.poll(() => stack.menus(token('bahce-7')).length, { timeout: 15_000 }).toBe(3);
  await page.waitForTimeout(2500);
  expect(stack.menus(token('bahce-7'))).toHaveLength(3);
  await expect(problem).toContainText('çok yoğunuz');

  // Recovers by itself when the limit clears between retries.
  let first = true;
  stack.answer = (request) => {
    if (!first || request.path !== menuPath) return undefined;
    first = false;
    return limit(request);
  };
  await page.getByRole('button', { name: 'Tekrar dene' }).click();
  await expect(page.getByTestId('quick-add-iced-latte')).toBeVisible({ timeout: 15_000 });
});

test('429 siparişte bekleyen denemeyi korur ve misafire yoğunluğu söyler', async ({ page }) => {
  await openBag(page);
  await page.route(ordersPath, (route) =>
    route.fulfill({
      status: 429,
      headers: { 'Retry-After': '3' },
      json: { statusCode: 429, message: 'RATE_LIMITED' },
    }),
  );
  await page.getByTestId('submit-order').click();
  await expect(page.getByTestId('order-problem')).toContainText('çok yoğunuz');
  await expect(page.getByTestId('submit-order')).toContainText('Tekrar dene');
  await page.unroute(ordersPath);
  const response = page.waitForResponse((r) => isOrder(r.url()) && r.request().method() === 'POST');
  await page.getByTestId('submit-order').click();
  expect((await response).ok()).toBe(true);
  await expect(page.getByTestId('receipt')).toBeVisible();
});

test('ITEM_UNAVAILABLE ayrıntısı yalnız ilgili satırı işaretler', async ({ page }) => {
  await openBag(page, 'salon-12', 'iced-latte', 'espresso');
  await page.route(ordersPath, (route) =>
    route.fulfill({
      status: 409,
      json: {
        statusCode: 409,
        message: 'ITEM_UNAVAILABLE',
        details: { items: [{ productId: 'espresso', reason: 'ITEM_UNAVAILABLE' }] },
      },
    }),
  );
  const submit = page.getByTestId('submit-order');
  await submit.click();
  const espresso = page.getByTestId('line-espresso');
  const latte = page.getByTestId('line-iced-latte');
  await expect(espresso).toHaveAttribute('data-issue', 'unavailable');
  await expect(espresso).toContainText('Tükendi');
  await expect(latte).not.toHaveAttribute('data-issue');
  await expect(latte).not.toContainText('Tükendi');
  await expect(submit).toBeDisabled();
  await page.unroute(ordersPath);
  await espresso.getByRole('button', { name: 'Sepetten kaldır' }).click();
  await expect(submit).toBeEnabled();
  const response = page.waitForResponse((r) => isOrder(r.url()) && r.request().method() === 'POST');
  await submit.click();
  expect((await (await response).json()).items).toMatchObject([{ productId: 'iced-latte' }]);
  await expect(page.getByTestId('receipt')).toBeVisible();
});

test('ITEM_UNAVAILABLE ayrıntısız gelirse menü yenilemesi istenir', async ({ page }) => {
  await openBag(page);
  await page.route(ordersPath, (route) =>
    route.fulfill({ status: 409, json: { statusCode: 409, message: 'ITEM_UNAVAILABLE' } }),
  );
  await page.getByTestId('submit-order').click();
  await expect(page.getByRole('button', { name: 'Menüyü yenile' })).toBeVisible();
  await expect(page.getByTestId('line-iced-latte')).not.toHaveAttribute('data-issue');
});

test('Dil değişiminde sepetteki ürünler, notlar ve tutar korunur', async ({ page }) => {
  await page.goto(at('salon-12'));
  await page.getByTestId('product-klasik-burger').click();
  await page.getByTestId('choice-pisirme-derecesi-orta').click();
  await page.getByTestId('item-note').fill('Soğansız');
  await page.getByRole('button', { name: 'Artır' }).click();
  await page.getByTestId('add-item').click();
  await quickAdd(page, 'iced-latte');
  const lines = page.locator('[data-testid^="line-"]');
  const check = async (burger: string, bag: string) => {
    await page.getByTestId('view-cart').click();
    await expect(page.getByRole('dialog').getByRole('heading', { name: bag })).toBeVisible();
    await expect(lines).toHaveCount(2);
    await expect(lines.nth(0)).toHaveAttribute('data-testid', 'line-klasik-burger');
    await expect(lines.nth(0)).toContainText(burger);
    await expect(lines.nth(0)).toContainText('Soğansız');
    await expect(lines.nth(0)).toContainText(burger === 'Klasik Burger' ? 'Orta pişmiş' : 'Medium');
    await expect(lines.nth(0).getByRole('group')).toContainText('2');
    await expect(lines.nth(1)).toContainText('Iced Latte');
    await expect(lines.nth(1).getByRole('group')).toContainText('1');
    await expect(page.getByTestId('submit-order')).toContainText('920');
    await page.getByTestId('close-sheet').click();
  };
  await check('Klasik Burger', 'Sepetim');
  await switchLanguage(page);
  await check('Classic Burger', 'My bag');
  await page.reload();
  await check('Classic Burger', 'My bag');
  await switchLanguage(page);
  await check('Klasik Burger', 'Sepetim');
});

test('Tükenen ürün klavyeyle açılır, ayrıntısı okunur ama sipariş edilemez', async ({
  page,
  stack,
}) => {
  // No sample product is sold out, so the menu reports what the API sends when every drink of
  // the set has run out: the set cannot be ordered. The server renders the page, so the menu is
  // changed where it fetches it, in front of a storefront of its own.
  stack.menu = (menu) => {
    for (const item of menu.sections.flatMap((section) => section.items))
      if (item.id === 'cajun-tavuk-icecek') {
        item.available = false;
        for (const group of item.optionGroups)
          for (const choice of group.choices) choice.available = false;
      }
    return menu;
  };
  await page.goto(stack.origin + at('salon-12'));
  await expect(page.getByTestId('quick-add-cajun-tavuk-icecek')).toHaveCount(0);
  const sold = page.getByTestId('product-cajun-tavuk-icecek');
  await sold.focus();
  await expect(sold).toBeFocused();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Cajun Tavuk + İçecek' });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('Şu anda tükendi.');
  await expect(dialog.getByTestId('add-item')).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(sold).toBeFocused();
  await expect(page.getByTestId('view-cart')).toHaveCount(0);
});

test('Görseli olmayan ürün listede, pencerede ve sepette görselsiz düzgün görünür', async ({
  page,
}, info) => {
  await page.goto('/');
  await page.screenshot({ path: info.outputPath('landing.png') });
  await page.goto(at('salon-12'));
  await page.getByTestId('search').fill('double espresso');
  const product = page.getByTestId('product-double-espresso');
  await expect(product).toContainText('DOUBLE ESPRESSO');
  await expect(product.locator('img')).toHaveCount(0);
  await page.screenshot({ path: info.outputPath('no-photo-list.png') });
  await product.click();
  const dialog = page.getByRole('dialog', { name: 'Double Espresso' });
  await expect(dialog.getByRole('heading', { name: 'Double Espresso' })).toBeVisible();
  await expect(dialog.locator('img')).toHaveCount(0);
  await page.screenshot({ path: info.outputPath('no-photo-detail.png') });
  await dialog.getByTestId('add-item').click();
  await page.getByTestId('view-cart').click();
  const line = page.getByTestId('line-double-espresso');
  await expect(line.locator('img')).toHaveCount(0);
  await expect(line.locator('svg').first()).toBeVisible();
  const broken = await page.evaluate(() =>
    [...document.images].filter((img) => img.complete && img.naturalWidth === 0).map((i) => i.src),
  );
  expect(broken).toEqual([]);
});
