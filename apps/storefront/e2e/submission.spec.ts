import { request } from 'node:http';
import type { BrowserContext, Page } from '@playwright/test';
import { largestOrderBody, ORDER_BODY_LIMIT_BYTES, worstCaseJson } from '@qr/domain';
import { expect, test } from './fixtures';
import { switchLanguage } from './language';
import { api, at, slot } from './points';

/*
 * Order submission across tabs and at the edges of the order contract (docs/api.md): one draft
 * sent from two tabs, bodies near the size limit, a changed currency and refused notes.
 */

const ordersPath = '**' + api('salon-12', 'orders');
const isOrder = (url: string) => new URL(url).pathname === api('salon-12', 'orders');
const pendingKey = 'qr:pending:v5:' + slot('salon-12');

async function openBag(page: Page, note = '') {
  await page.goto(at('salon-12'));
  await page.getByTestId('quick-add-iced-latte').click();
  await page.getByTestId('view-cart').click();
  if (note) await page.getByTestId('order-note').fill(note);
}

/** A second tab opened from the first: the browser copies its tab storage, draft included. */
async function cloneTab(page: Page) {
  const popup = page.waitForEvent('popup');
  await page.evaluate(() => {
    window.open(location.href, '_blank');
  });
  const other = await popup;
  await other.waitForFunction(() => document.querySelector('[data-testid="view-cart"]'));
  return other;
}

/** Records the order ids the real API answers with and slows down opening sessions. */
async function observeOrders(context: BrowserContext) {
  const seen = { posts: 0, ids: [] as string[] };
  await context.route('**' + api('salon-12', 'sessions'), async (route) => {
    const response = await route.fetch();
    // Both tabs are past their checks before either session exists, as in the audit.
    await new Promise((resolve) => setTimeout(resolve, 1000));
    await route.fulfill({ response });
  });
  await context.route(ordersPath, async (route) => {
    seen.posts++;
    const response = await route.fetch();
    if (response.status() === 201) seen.ids.push((await response.json()).id);
    await route.fulfill({ response });
  });
  return seen;
}

async function sendFromBoth(page: Page, other: Page) {
  await Promise.all([page, other].map((p) => p.getByTestId('submit-order').click()));
  for (const p of [page, other]) await expect(p.getByTestId('receipt')).toBeVisible();
}

test('Kopyalanan taslak iki sekmeden aynı anda gönderilince tek sipariş oluşur', async ({
  page,
  context,
}) => {
  await openBag(page, 'Tek taslak');
  const other = await cloneTab(page);
  await other.getByTestId('view-cart').click();
  await expect(other.getByTestId('order-note')).toHaveValue('Tek taslak');
  const seen = await observeOrders(context);
  await sendFromBoth(page, other);
  expect(new Set(seen.ids).size).toBe(1);
  // The tab that waited read the outcome from storage instead of sending again.
  expect(seen.posts).toBe(1);
  const id = seen.ids[0]!.slice(0, 8).toUpperCase();
  for (const p of [page, other]) {
    await expect(p.getByTestId('receipt')).toContainText(id);
    await expect(p.getByTestId('receipt')).toContainText('Tek taslak');
  }
  // Both tabs start a new, empty draft; ordering the same again is a new order.
  await page.getByTestId('back-to-menu').click();
  await page.getByTestId('quick-add-iced-latte').click();
  await page.getByTestId('view-cart').click();
  await page.getByTestId('submit-order').click();
  await expect(page.getByTestId('receipt')).not.toContainText(id);
  expect(new Set(seen.ids).size).toBe(2);
});

test('Web Locks olmayan tarayıcıda da kopyalanan taslak tek sipariş olur', async ({
  page,
  context,
}) => {
  await context.addInitScript(() => {
    Object.defineProperty(Navigator.prototype, 'locks', { get: () => undefined });
  });
  await openBag(page, 'Kilitsiz');
  expect(await page.evaluate(() => 'locks' in navigator && navigator.locks)).toBeFalsy();
  const other = await cloneTab(page);
  const seen = await observeOrders(context);
  await other.getByTestId('view-cart').click();
  await sendFromBoth(page, other);
  expect(seen.ids.length).toBeGreaterThanOrEqual(1);
  expect(new Set(seen.ids).size).toBe(1);
  const id = seen.ids[0]!.slice(0, 8).toUpperCase();
  for (const p of [page, other]) await expect(p.getByTestId('receipt')).toContainText(id);
});

test('Kopya sekmede değişen taslak gönderilmiş sayılır, sepet kaybolmadan yeni sipariş olur', async ({
  page,
  context,
}) => {
  await openBag(page, 'İlk hali');
  const other = await cloneTab(page);
  const seen = await observeOrders(context);
  await page.getByTestId('submit-order').click();
  await expect(page.getByTestId('receipt')).toBeVisible();
  // The copy changed its draft before sending: it was already sent in another form.
  await other.getByTestId('view-cart').click();
  await other.getByTestId('order-note').fill('Değişmiş hali');
  await other.getByTestId('submit-order').click();
  const problem = other.getByTestId('order-problem');
  await expect(problem).toContainText('başka bir sekmede gönderildi');
  await expect(other.getByTestId('order-note')).toBeEnabled();
  await expect(other.getByTestId('order-note')).toHaveValue('Değişmiş hali');
  expect(seen.posts).toBe(1);
  await other.getByTestId('submit-order').click();
  await expect(other.getByTestId('receipt')).toContainText('Değişmiş hali');
  expect(new Set(seen.ids).size).toBe(2);
});

test('413 kesin rettir: sepet düzenlemeye döner, hiçbir şey kaybolmaz', async ({ page }) => {
  await openBag(page, 'Büyük sepet');
  await page.route(ordersPath, (route) =>
    route.fulfill({ status: 413, json: { statusCode: 413, message: 'PAYLOAD_TOO_LARGE' } }),
  );
  await page.getByTestId('submit-order').click();
  await expect(page.getByTestId('order-problem')).toContainText('çok büyük');
  await expect(page.getByTestId('order-note')).toBeEnabled();
  await expect(page.getByTestId('order-note')).toHaveValue('Büyük sepet');
  await expect(page.getByTestId('line-iced-latte')).toBeVisible();
  await expect(page.getByTestId('submit-order')).toContainText('Sipariş ver');
  expect(await page.evaluate((key) => localStorage.getItem(key), pendingKey)).toBeNull();
});

test('Sonucu belirsiz denemenin tekrarı 413 alırsa bekleyen sipariş korunur', async ({ page }) => {
  await openBag(page);
  let calls = 0;
  await page.route(ordersPath, async (route) => {
    calls++;
    if (calls === 1) await route.abort('connectionreset');
    else
      await route.fulfill({ status: 413, json: { statusCode: 413, message: 'PAYLOAD_TOO_LARGE' } });
  });
  const submit = page.getByTestId('submit-order');
  await submit.click();
  await expect(submit).toContainText('Tekrar dene');
  await submit.click();
  // The first attempt may have been recorded: the guest decides, with staff, as after a 401.
  await expect(page.getByTestId('keep-draft')).toBeVisible();
  await expect(page.getByTestId('order-problem')).toContainText('personele sorun');
  expect(await page.evaluate((key) => localStorage.getItem(key), pendingKey)).not.toBeNull();
  expect(calls).toBe(2);
});

test('En büyük geçerli gövde vekilden geçer, sınırı aşan gövde 413 alır', async ({
  page,
  baseURL,
}) => {
  const path = api('salon-12', 'orders');
  const post = (data: string) =>
    page.request.post(path, {
      data,
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': crypto.randomUUID() },
    });
  // Schema-valid, so the API reaches the session check: the body was not cut off on the way.
  for (const largest of [JSON.stringify(largestOrderBody()), worstCaseJson(largestOrderBody())]) {
    const accepted = await post(largest);
    expect(await accepted.json()).toEqual({ statusCode: 401, message: 'SESSION_REQUIRED' });
  }
  const tooLarge = { statusCode: 413, message: 'PAYLOAD_TOO_LARGE' };
  // Just over the limit, and far over what the web server buffers (which it would cut short).
  for (const size of [ORDER_BODY_LIMIT_BYTES, 4 * ORDER_BODY_LIMIT_BYTES]) {
    const over = await post(JSON.stringify({ ...largestOrderBody(), note: 'x'.repeat(size) }));
    expect(over.status()).toBe(413);
    expect(await over.json()).toEqual(tooLarge);
  }
  // Sent in chunks, without a declared length.
  const chunked = await new Promise<{ status: number; body: string }>((resolve, reject) => {
    const sending = request(
      new URL(path, baseURL),
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': crypto.randomUUID() },
      },
      (response) => {
        let body = '';
        response.setEncoding('utf8');
        response.on('data', (chunk: string) => (body += chunk));
        response.on('end', () => resolve({ status: response.statusCode ?? 0, body }));
      },
    );
    sending.on('error', reject);
    const piece = 'x'.repeat(64 * 1024);
    for (let sent = 0; sent <= 4 * ORDER_BODY_LIMIT_BYTES; sent += piece.length)
      sending.write(piece);
    sending.end();
  });
  expect(chunked.status).toBe(413);
  expect(JSON.parse(chunked.body)).toEqual(tooLarge);
});

test('Para birimi değişirse sipariş durur, menü yenilenir ve sepet yeniden onaylanır', async ({
  page,
}) => {
  await openBag(page, 'Kur');
  const bodies: Record<string, unknown>[] = [];
  let refused = false;
  await page.route(ordersPath, async (route) => {
    bodies.push(route.request().postDataJSON());
    if (!refused) {
      refused = true;
      await route.fulfill({ status: 409, json: { statusCode: 409, message: 'CURRENCY_CHANGED' } });
    } else
      await route.fulfill({ status: 409, json: { statusCode: 409, message: 'POLICY_CHANGED' } });
  });
  // The branch now prices in euros: the refreshed menu says so.
  await page.route('**' + api('salon-12', 'menu') + '*', async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), currency: 'EUR' } });
  });
  await page.getByTestId('submit-order').click();
  const problem = page.getByTestId('order-problem');
  await expect(problem).toContainText('para birimi değişti');
  await expect(page.getByTestId('submit-order')).toContainText('€');
  await expect(page.getByTestId('order-note')).toHaveValue('Kur');
  await expect(page.getByTestId('line-iced-latte')).toBeVisible();
  expect(await page.evaluate((key) => localStorage.getItem(key), pendingKey)).toBeNull();
  await page.getByTestId('submit-order').click();
  await expect.poll(() => bodies.length).toBe(2);
  expect(bodies.map((b) => b.currency)).toEqual(['TRY', 'EUR']);
});

/** Rewrites every menu the browser fetches for salon-12 from now on. */
async function rewriteMenu(page: Page, change: (menu: Record<string, unknown>) => unknown) {
  await page.route('**' + api('salon-12', 'menu') + '*', async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: change(await response.json()) });
  });
}

test('Notlar kapatılırsa notlu satırlar ve sipariş notu gösterilir, silinince sipariş gider', async ({
  page,
}) => {
  await page.goto(at('salon-12'));
  await page.getByTestId('search').fill('iced latte');
  await page.getByTestId('product-iced-latte').click();
  await page.getByTestId('item-note').fill('Az buzlu');
  await page.getByTestId('add-item').click();
  await page.getByTestId('view-cart').click();
  await page.getByTestId('order-note').fill('Birlikte');
  await page.route(
    ordersPath,
    (route) => route.fulfill({ status: 422, json: { statusCode: 422, message: 'NOTES_DISABLED' } }),
    { times: 1 },
  );
  await rewriteMenu(page, (menu) => {
    const settings = menu.settings as { ordering: Record<string, unknown> };
    return { ...menu, settings: { ...settings, ordering: { ...settings.ordering, notes: false } } };
  });
  const submit = page.getByTestId('submit-order');
  await submit.click();
  await expect(page.getByTestId('order-problem')).toContainText('not almıyor');
  // Nothing is dropped silently: the guest sees which notes stand in the way.
  const line = page.getByTestId('line-iced-latte');
  await expect(line).toHaveAttribute('data-issue', 'note');
  await expect(line).toContainText('Az buzlu');
  await expect(line.getByTestId('line-note-refused')).toBeVisible();
  await expect(page.getByTestId('order-note-refused')).toBeVisible();
  await expect(page.getByTestId('order-note')).toHaveValue('Birlikte');
  await expect(submit).toBeDisabled();
  await page.getByTestId('order-note').fill('');
  await expect(page.getByTestId('order-note-refused')).toHaveCount(0);
  await expect(submit).toBeDisabled();
  await line.getByTestId('edit-line').click();
  await page.getByTestId('item-note').fill('');
  await page.getByTestId('add-item').click();
  await expect(line).not.toHaveAttribute('data-issue');
  // A point without notes shows no note field once the draft has none.
  await expect(page.getByTestId('order-note')).toHaveCount(0);
  const response = page.waitForResponse((r) => isOrder(r.url()) && r.request().method() === 'POST');
  await submit.click();
  expect((await response).status()).toBe(201);
  expect((await response).request().postDataJSON()).toMatchObject({
    note: '',
    items: [{ productId: 'iced-latte', note: '' }],
  });
  await expect(page.getByTestId('receipt')).toBeVisible();
});

test('Bekleyen sipariş, menüdeki seçenek fiyatı değişse de gönderildiği fiyatlarla görünür', async ({
  page,
}) => {
  await page.goto(at('salon-12'));
  await page.getByTestId('search').fill('iced latte');
  await page.getByTestId('product-iced-latte').click();
  await page.getByTestId('choice-sut-secimi-yulaf').click();
  await page.getByTestId('add-item').click();
  await page.getByTestId('view-cart').click();
  const options = page.getByTestId('line-iced-latte').getByTestId('chosen-options');
  await expect(options).toContainText('50');
  await page.route(ordersPath, (route) => route.abort('connectionreset'), { times: 1 });
  await page.getByTestId('submit-order').click();
  await expect(page.getByTestId('submit-order')).toContainText('Tekrar dene');
  // The menu now asks more for oat milk; the waiting attempt still sends the old price.
  await rewriteMenu(page, (menu) =>
    JSON.parse(
      JSON.stringify(menu, (key, value) =>
        key === 'choices' && Array.isArray(value)
          ? value.map((c: { id: string }) =>
              c.id === 'yulaf' ? { ...c, priceDeltaMinor: 9000 } : c,
            )
          : value,
      ),
    ),
  );
  await page.getByTestId('close-sheet').click();
  await switchLanguage(page, 'en');
  await page.getByTestId('view-cart').click();
  await expect(page.getByTestId('submit-order')).toBeVisible();
  await expect(options).toContainText('50');
  await expect(options).not.toContainText('90');
  // The retry sends exactly what was shown: the price confirmed before the menu changed.
  const response = page.waitForResponse((r) => isOrder(r.url()) && r.request().method() === 'POST');
  await page.getByTestId('submit-order').click();
  expect((await response).status()).toBe(201);
  await expect(page.getByTestId('receipt')).toBeVisible();
});
