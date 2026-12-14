import { expect, type Page, type Request } from '@playwright/test';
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
