import { expect, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { seedRecord, signIn, waitForMailLink, type StorageState } from './fixtures';
import { createIsolatedPoint, panelApi, type IsolatedPoint } from './helpers';

const OPS_STORAGE_KEY = 'qr:panel:ops-device:v1';

export interface OpsPointSettings {
  readonly ordering?: { readonly staffApproval?: boolean };
  readonly payment?: {
    readonly methods?: readonly ('PAY_LATER' | 'ONLINE' | 'ROOM_CHARGE')[];
    readonly online?: boolean;
    readonly minAmountMinor?: number;
    readonly timeoutMinutes?: number;
  };
  readonly service?: { readonly callWaiter?: boolean };
  readonly visit?: { readonly mode?: 'AUTO' | 'STAFF' | 'STAY' };
}

export interface OpsCtxOptions {
  readonly baseURL?: string | undefined;
  readonly viewport?: { readonly width: number; readonly height: number } | null | undefined;
  readonly isMobile?: boolean | undefined;
  readonly hasTouch?: boolean | undefined;
}

export interface MemberSession {
  readonly ctx: BrowserContext;
  readonly page: Page;
  /**
   * Closes the context. No sign-out: the lab edge passes the browser's disconnect on, so the
   * API releases the session's streams like it would behind a real load balancer.
   */
  readonly close: () => Promise<void>;
}

/**
 * Creates an isolated branch/point bound to Luwi's Ataşehir menu and applies point-level settings.
 */
export async function setupOpsPoint(
  ownerPage: Page,
  tag: string,
  settings?: OpsPointSettings,
): Promise<IsolatedPoint> {
  const pt = await createIsolatedPoint(ownerPage, tag);
  const menuId = seedRecord().menus.luwi?.atasehir;
  expect(menuId).toBeTruthy();
  const bound = await panelApi(ownerPage, 'PUT', `/menu-bindings/point/${pt.pointId}`, {
    ifMatch: 0,
    body: { menuId },
  });
  expect(bound.status).toBe(200);

  if (settings) {
    const res = await panelApi(ownerPage, 'PUT', `/settings/point/${pt.pointId}`, {
      ifMatch: 0,
      body: settings,
    });
    expect(res.status).toBe(200);
  }
  return pt;
}

/** Pre-selects `branchId` in device storage, opens `route`, and waits until the SSE stream is live. */
export async function openOpsRoute(page: Page, route: string, branchId: string): Promise<void> {
  if (!page.url().startsWith('http')) await page.goto('/');
  await page.evaluate(
    ({ key, id }) => {
      localStorage.setItem(key, JSON.stringify({ branchId: id, stationId: null }));
    },
    { key: OPS_STORAGE_KEY, id: branchId },
  );
  await page.goto(route);
  await expect(page.getByTestId('ops-branch-select')).toHaveValue(branchId, { timeout: 10_000 });
  await expect(page.getByTestId('connection-status')).toHaveAttribute('data-mode', 'live', {
    timeout: 15_000,
  });
}

export interface PlacedGuestOrder {
  readonly id: string;
  readonly totalMinor: number;
  readonly items: readonly {
    readonly productId: string;
    readonly unitMinor: number;
    readonly quantity: number;
  }[];
}

/** Places a guest order on the storefront and returns the created round summary. */
export async function placeGuestOrder(
  guestPage: Page,
  guestUrl: string,
  options: {
    readonly products?: readonly string[];
    readonly payment?: 'PAY_LATER' | 'ONLINE' | 'ROOM_CHARGE';
    readonly navigate?: boolean;
  } = {},
): Promise<PlacedGuestOrder> {
  const products = options.products ?? ['iced-latte'];
  const payment = options.payment ?? 'PAY_LATER';
  if (options.navigate !== false) await guestPage.goto(guestUrl);
  for (const id of products) await guestPage.getByTestId(`quick-add-${id}`).click();
  await guestPage.getByTestId('view-cart').click();
  await guestPage.getByTestId(`payment-${payment}`).click();
  const resPromise = guestPage.waitForResponse(
    (r) => r.request().method() === 'POST' && new URL(r.url()).pathname.endsWith('/orders'),
  );
  await guestPage.getByTestId('submit-order').click();
  const res = await resPromise;
  expect(res.ok()).toBe(true);
  const body = (await res.json()) as PlacedGuestOrder;
  await expect(guestPage.getByTestId('receipt')).toBeVisible();
  return body;
}

// One signed-in member per role and worker: none of the operations tests needs a member of its
// own (they work on their own branch and point), and inviting, accepting and signing in again for
// every test cost seconds each. Every test still gets its own browser context.
const memberSessions = new Map<string, StorageState>();

/**
 * A browser context signed in as this worker's `STAFF` or `MANAGER` member (invited and signed
 * in on first use, `tag` naming it).
 */
export async function createMemberContext(
  ownerPage: Page,
  browser: Browser,
  role: 'STAFF' | 'MANAGER',
  tag: string,
  ctxOptions: OpsCtxOptions,
): Promise<MemberSession> {
  const options = {
    ...(ctxOptions.baseURL ? { baseURL: ctxOptions.baseURL } : {}),
    ...(ctxOptions.viewport ? { viewport: ctxOptions.viewport } : {}),
    ...(ctxOptions.isMobile !== undefined ? { isMobile: ctxOptions.isMobile } : {}),
    ...(ctxOptions.hasTouch !== undefined ? { hasTouch: ctxOptions.hasTouch } : {}),
  };
  const key = role + '|' + (ctxOptions.baseURL ?? '');
  const known = memberSessions.get(key);
  if (known) {
    const ctx = await browser.newContext({ ...options, storageState: known });
    const page = await ctx.newPage();
    await page.goto('/');
    return { ctx, page, close: () => ctx.close() };
  }
  const email = `${role.toLowerCase()}-${tag}@luwi.example`;
  const password = `${role}-Ops-Pass-9876!`;
  const invite = await panelApi(ownerPage, 'POST', '/invitations', { body: { email, role } });
  expect(invite.status).toBe(201);
  const link = await waitForMailLink('INVITATION', email);

  const ctx = await browser.newContext(options);
  const page = await ctx.newPage();
  await page.goto(link);
  await page.getByLabel(/Ad soyad|Full name/i).fill(`Test ${role}`);
  await page.getByLabel(/Parola|Password/i).fill(password);
  await page.getByRole('button', { name: /Hesap oluştur|Create account/i }).click();
  await expect(page.getByTestId('success-banner')).toBeVisible();
  await signIn(page, email, password);
  memberSessions.set(key, await ctx.storageState());

  return {
    ctx,
    page,
    close: () => ctx.close(),
  };
}

/**
 * The exact amount in minor units of a TRY price as Turkish formatting writes it (`₺1.234,50`,
 * `₺185`), so totals are compared to the cent instead of by a substring of the major part.
 */
export function minorFromTurkish(text: string): number {
  const number = text
    .replace(/[^\d.,-]/g, '')
    .replace(/\./g, '')
    .replace(',', '.');
  expect(number, `no amount in "${text}"`).toMatch(/^-?\d+(\.\d{1,2})?$/);
  return Math.round(Number(number) * 100);
}
