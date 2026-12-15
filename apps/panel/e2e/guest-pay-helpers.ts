import { expect, type Locator, type Page, type Request } from '@playwright/test';
import { minorFromTurkish } from './ops-helpers';
import { simulatorEnv } from './pay-helpers';

/** The body the storefront sent to start a payment, and the payment the API answered with. */
export interface StartedPayment {
  readonly status: number;
  readonly body: {
    readonly scope: string;
    readonly amountMinor?: number;
    readonly exact?: boolean;
    readonly roundId?: string;
  };
  readonly payment: { readonly id: string; readonly state: string; readonly message?: string };
}

function isStart(request: Request): boolean {
  return request.method() === 'POST' && /\/api\/v1\/q\/[^/]+\/payments$/.test(request.url());
}

/** Runs `action` and returns the payment start it caused (request body and answer). */
export async function captureStart(
  page: Page,
  action: () => Promise<void>,
): Promise<StartedPayment> {
  const response = page.waitForResponse((r) => isStart(r.request()), { timeout: 15_000 });
  await action();
  const res = await response;
  return {
    status: res.status(),
    body: res.request().postDataJSON() as StartedPayment['body'],
    payment: (await res.json()) as StartedPayment['payment'],
  };
}

/** Opens the bill sheet from the menu dock. */
export async function openBill(page: Page): Promise<void> {
  await expect(page.getByTestId('pay-bill-btn')).toBeVisible({ timeout: 15_000 });
  await page.getByTestId('pay-bill-btn').click();
  await expect(page.getByTestId('bill-panel')).toBeVisible();
}

/** The amount (minor units) the pay button shows and will send. */
export async function payButtonAmount(page: Page): Promise<number> {
  return Number(await page.getByTestId('bill-pay-submit').getAttribute('data-amount-minor'));
}

/**
 * Web-first: waits until the pay button shows (and will send) `amountMinor`; the bill is reread
 * in the background, so a single read could see the amount before it.
 */
export async function expectPayButtonAmount(page: Page, amountMinor: number): Promise<void> {
  await expect(page.getByTestId('bill-pay-submit')).toHaveAttribute(
    'data-amount-minor',
    String(amountMinor),
    { timeout: 10_000 },
  );
}

/** Web-first: waits until the element `testId` shows `amountMinor` (Turkish money text). */
export async function expectShownMinor(page: Page, testId: string, amountMinor: number) {
  await expect
    .poll(async () => minorFromTurkish(await page.getByTestId(testId).innerText()), {
      timeout: 10_000,
    })
    .toBe(amountMinor);
}

/** The simulator reference of the provider page the guest is on (`/pay/{ref}`). */
export function simulatorReference(page: Page): string {
  const { origin } = simulatorEnv();
  const url = new URL(page.url());
  expect(url.origin).toBe(origin);
  const ref = /^\/pay\/([A-Za-z0-9_-]+)$/.exec(url.pathname)?.[1];
  expect(ref, `not a simulator payment page: ${page.url()}`).toBeTruthy();
  return ref ?? '';
}

async function control(method: string, path: string, body?: unknown): Promise<unknown> {
  const { origin, controlToken } = simulatorEnv();
  const res = await fetch(origin + path, {
    method,
    headers: { 'content-type': 'application/json', 'x-sim-control': controlToken },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  expect(res.status, `${method} ${path}`).toBe(200);
  return res.json();
}

/** The simulator merchant behind a session (the account the lab configured for the tenant). */
export async function merchantOfSession(reference: string): Promise<string> {
  const session = (await control('GET', `/control/sessions/${reference}`)) as {
    merchantId: string;
  };
  return session.merchantId;
}

/**
 * Makes the merchant's provider answers slow, so the payments service cannot open a session and
 * the payment stays CREATED. The browser tests run one at a time (playwright.config: workers 1),
 * so no other test sees it; callers reset it to 0 in `finally`.
 */
export async function setMerchantDelay(merchantId: string, delayMs: number): Promise<void> {
  await control('PUT', `/control/merchants/${merchantId}/behaviour`, { delayMs, listDelayMs: 0 });
}

/** Records every request of `page` whose path starts with `prefix`; read with requestHeaders. */
export function recordRequests(page: Page, prefix: string): Request[] {
  const seen: Request[] = [];
  page.on('request', (request) => {
    if (new URL(request.url()).pathname.startsWith(prefix)) seen.push(request);
  });
  return seen;
}

/** Method, URL and all headers (Authorization included) of recorded requests. */
export function requestHeaders(
  requests: readonly Request[],
): Promise<{ method: string; url: string; headers: Record<string, string> }[]> {
  return Promise.all(
    requests.map(async (r) => ({
      method: r.method(),
      url: r.url(),
      headers: await r.allHeaders(),
    })),
  );
}

/**
 * WCAG contrast ratio of an element's computed text color against its painted background.
 * When `requireOwnBackground` is true, a transparent background on the element itself fails (0);
 * otherwise transparent backgrounds composite over ancestor backgrounds down to white.
 */
export async function elementContrast(
  locator: Locator,
  options: { readonly requireOwnBackground?: boolean } = {},
): Promise<number> {
  return locator.evaluate((el, requireOwnBackground) => {
    const parseRgba = (value: string): [number, number, number, number] => {
      const n = value.match(/[\d.]+/g)?.map(Number) ?? [];
      if (value.startsWith('color(srgb')) {
        return [(n[0] ?? 0) * 255, (n[1] ?? 0) * 255, (n[2] ?? 0) * 255, n[3] ?? 1];
      }
      return [n[0] ?? 0, n[1] ?? 0, n[2] ?? 0, n[3] ?? 1];
    };
    const over = (
      fg: [number, number, number, number],
      bg: [number, number, number, number],
    ): [number, number, number, number] => {
      const a = fg[3];
      return [
        fg[0] * a + bg[0] * (1 - a),
        fg[1] * a + bg[1] * (1 - a),
        fg[2] * a + bg[2] * (1 - a),
        1,
      ];
    };
    const lum = ([r, g, b]: [number, number, number, number]) => {
      const lin = (c: number) =>
        c / 255 <= 0.03928 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4;
      return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
    };

    const style = getComputedStyle(el);
    const ownBg = parseRgba(style.backgroundColor);
    if (requireOwnBackground && ownBg[3] < 1) return 0;

    const layers: [number, number, number, number][] = [];
    let cur: Element | null = el;
    while (cur) {
      const bg = parseRgba(getComputedStyle(cur).backgroundColor);
      if (bg[3] > 0) layers.push(bg);
      if (bg[3] >= 1) break;
      cur = cur.parentElement;
    }
    let effectiveBg: [number, number, number, number] = [255, 255, 255, 1];
    for (let i = layers.length - 1; i >= 0; i--) {
      effectiveBg = over(layers[i]!, effectiveBg);
    }

    const rawFg = parseRgba(style.color);
    const opacity = Number.parseFloat(style.opacity);
    const fgAlpha = Number.isFinite(opacity) ? rawFg[3] * opacity : rawFg[3];
    const effectiveFg = over([rawFg[0], rawFg[1], rawFg[2], fgAlpha], effectiveBg);
    const [a, b] = [lum(effectiveFg), lum(effectiveBg)];
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  }, options.requireOwnBackground ?? false);
}

/** WCAG contrast ratio of a button's own text and background, as the browser painted them. */
async function buttonContrast(page: Page, testId: string): Promise<number> {
  return elementContrast(page.getByTestId(testId), { requireOwnBackground: true });
}

/**
 * The "pay the bill" buttons, on the menu dock and inside the "my orders" sheet, carry an opaque
 * fill of their own and text readable on it (WCAG AA, 4.5:1). Inside the sheet the theme's reset
 * once left light text on a transparent button over the white sheet (M-2).
 */
export async function expectReadablePayButtons(page: Page): Promise<void> {
  await expect(page.getByTestId('pay-bill-btn')).toBeVisible({ timeout: 15_000 });
  expect(await buttonContrast(page, 'pay-bill-btn')).toBeGreaterThanOrEqual(4.5);
  await page.getByTestId('orders-pill').click();
  await expect(page.getByTestId('orders-pay-bill-btn')).toBeVisible();
  expect(await buttonContrast(page, 'orders-pay-bill-btn')).toBeGreaterThanOrEqual(4.5);
  await page.getByTestId('back-to-menu').click();
  await expect(page.getByTestId('guest-orders-panel')).toBeHidden();
}
