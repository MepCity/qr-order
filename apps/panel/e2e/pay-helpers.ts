import { closeSync, mkdirSync, openSync, rmSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { OWNER_STATE_DIR } from './global-teardown';
import { panelApi, type IsolatedPoint } from './helpers';
import { setupOpsPoint, type OpsPointSettings } from './ops-helpers';

export interface SimulatorEnv {
  readonly origin: string;
  readonly controlToken: string;
}

export function simulatorEnv(): SimulatorEnv {
  const origin = process.env.QR_SIMULATOR_ORIGIN;
  const controlToken = process.env.QR_SIMULATOR_CONTROL_TOKEN;
  if (!origin || !controlToken) {
    throw new Error('QR_SIMULATOR_ORIGIN and QR_SIMULATOR_CONTROL_TOKEN must be set by lab.mjs');
  }
  return { origin, controlToken };
}

export async function createSimulatorMerchant(): Promise<{
  readonly merchantId: string;
  readonly secret: string;
}> {
  const { origin, controlToken } = simulatorEnv();
  const res = await fetch(`${origin}/control/merchants`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-sim-control': controlToken,
    },
    body: JSON.stringify({}),
  });
  expect(res.status).toBe(201);
  return (await res.json()) as { merchantId: string; secret: string };
}

export function setupOnlinePoint(
  ownerPage: Page,
  tag: string,
  extra?: OpsPointSettings,
): Promise<IsolatedPoint> {
  return setupOpsPoint(ownerPage, tag, {
    ordering: { staffApproval: false, ...extra?.ordering },
    payment: {
      methods: extra?.payment?.methods ?? ['PAY_LATER'],
      online: true,
      minAmountMinor: extra?.payment?.minAmountMinor ?? 1000,
      timeoutMinutes: extra?.payment?.timeoutMinutes ?? 15,
    },
    ...(extra?.service ? { service: extra.service } : {}),
    ...(extra?.visit ? { visit: extra.visit } : {}),
  });
}

export async function openGuestContext(
  browser: Browser,
  viewport: { readonly width: number; readonly height: number } | null | undefined,
  isMobile: boolean | undefined,
  hasTouch: boolean | undefined,
): Promise<{ readonly ctx: BrowserContext; readonly page: Page }> {
  const ctx = await browser.newContext({
    locale: 'tr-TR',
    ...(viewport ? { viewport } : {}),
    ...(isMobile !== undefined ? { isMobile } : {}),
    ...(hasTouch !== undefined ? { hasTouch } : {}),
  });
  const page = await ctx.newPage();
  return { ctx, page };
}

/**
 * Waits for the guest page to land on the simulator hosted page, checks that neither URL nor
 * document.referrer leaks `forbiddenToken`, clicks the requested scenario, and waits for `/odeme/`.
 */
export async function completeOnSimulator(
  guestPage: Page,
  scenario: string,
  forbiddenToken?: string,
): Promise<string> {
  const { origin } = simulatorEnv();
  await guestPage.waitForURL((u) => u.origin === origin && u.pathname.startsWith('/pay/'), {
    timeout: 15_000,
  });
  if (forbiddenToken) {
    expect(guestPage.url()).not.toContain(forbiddenToken);
    const referrer = await guestPage.evaluate(() => document.referrer);
    expect(referrer).not.toContain(forbiddenToken);
  }
  const btn = guestPage.locator(`button[name="scenario"][value="${scenario}"]`);
  await expect(btn).toBeVisible({ timeout: 10_000 });
  await btn.click();
  await guestPage.waitForURL((u) => u.pathname.startsWith('/odeme/'), { timeout: 15_000 });
  if (forbiddenToken) {
    expect(guestPage.url()).not.toContain(forbiddenToken);
  }
  return guestPage.url();
}

export function uniqueTag(prefix: string): string {
  return `${prefix}-${Date.now().toString(36).slice(-5)}-${Math.random().toString(36).slice(2, 5)}`;
}

export interface E2eRoundDetail {
  readonly id: string;
  readonly version: number;
  readonly lines: readonly { readonly position: number; readonly totalMinor: number }[];
  readonly tickets: readonly { readonly id: string; readonly version: number }[];
}

/** Reads a round's current detail (version + lines) via GET /branches/:id/visits + GET /visits/:id. */
export async function findRoundDetail(
  ownerPage: Page,
  branchId: string,
  roundId: string,
): Promise<E2eRoundDetail> {
  const visitsRes = await panelApi<{ visits: { id: string }[] }>(
    ownerPage,
    'GET',
    `/branches/${branchId}/visits`,
  );
  expect(visitsRes.status).toBe(200);
  for (const v of visitsRes.data.visits) {
    const detail = await panelApi<{ rounds: E2eRoundDetail[] }>(
      ownerPage,
      'GET',
      `/visits/${v.id}`,
    );
    expect(detail.status).toBe(200);
    const match = detail.data.rounds.find((r) => r.id === roundId);
    if (match) return match;
  }
  throw new Error(`Round ${roundId} not found in branch ${branchId}`);
}

/**
 * The guest pays the whole bill online and the simulator captures it; `scenario` is what the
 * guest picks on the simulator's page (every capturing one: SUCCESS, REFUND_UNKNOWN_…).
 */
export async function payWholeBillOnline(
  guestPage: Page,
  qrToken: string,
  scenario = 'SUCCESS',
): Promise<void> {
  await expect(guestPage.getByTestId('pay-bill-btn')).toBeVisible({ timeout: 15_000 });
  await guestPage.getByTestId('pay-bill-btn').click();
  await guestPage.getByTestId('bill-pay-submit').click();
  await completeOnSimulator(guestPage, scenario, qrToken);
  await expect(guestPage.getByTestId('pay-return-page').locator('section')).toHaveAttribute(
    'data-payment-state',
    'CAPTURED',
    { timeout: 15_000 },
  );
}

export interface E2ePaymentsPage {
  readonly items: readonly {
    readonly id: string;
    readonly visitId: string;
    readonly state: string;
    readonly inProgress: boolean;
  }[];
  readonly nextCursor: string | null;
  readonly day: string | null;
  readonly currentBusinessDay: string;
}

/** Reads a branch's payments list (the panel's own API route) with `query`. */
export async function branchPayments(
  ownerPage: Page,
  branchId: string,
  query: Readonly<Record<string, string>> = {},
): Promise<E2ePaymentsPage> {
  const qs = new URLSearchParams(query).toString();
  const res = await panelApi<E2ePaymentsPage>(
    ownerPage,
    'GET',
    `/branches/${branchId}/payments${qs ? `?${qs}` : ''}`,
  );
  expect(res.status).toBe(200);
  return res.data;
}

/** The id of the one payment of an isolated branch (fails if there is not exactly one). */
export async function onlyPaymentId(ownerPage: Page, branchId: string): Promise<string> {
  const page = await branchPayments(ownerPage, branchId);
  expect(page.items).toHaveLength(1);
  return page.items[0]!.id;
}

/** Voids line `index` of a round through its ticket and returns the voided line's total. */
export async function voidRoundLine(
  ownerPage: Page,
  branchId: string,
  roundId: string,
  index: number,
  reason: string,
): Promise<number> {
  const round = await findRoundDetail(ownerPage, branchId, roundId);
  const line = round.lines[index]!;
  const ticket = round.tickets[0]!;
  const res = await panelApi(
    ownerPage,
    'POST',
    `/tickets/${ticket.id}/items/${line.position + 1}/void`,
    {
      ifMatch: ticket.version,
      body: { reason },
    },
  );
  expect(res.status).toBe(200);
  return line.totalMinor;
}

/**
 * Runs `fn` while holding a lock file shared by every Playwright worker and project of this
 * checkout, so tests that change one tenant's payment account never run at the same time.
 */
export async function withFileLock<T>(name: string, fn: () => Promise<T>): Promise<T> {
  const path = resolve(OWNER_STATE_DIR, `${name}.lock`);
  mkdirSync(OWNER_STATE_DIR, { recursive: true });
  const deadline = Date.now() + 120_000;
  for (;;) {
    try {
      closeSync(openSync(path, 'wx'));
      break;
    } catch {
      // A lock left by a run that crashed is older than any test holding it.
      const age = Date.now() - (statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? Date.now());
      if (age > 180_000) rmSync(path, { force: true });
      if (Date.now() > deadline) throw new Error(`lock ${name} not released`);
      await new Promise((r) => setTimeout(r, 250));
    }
  }
  try {
    return await fn();
  } finally {
    rmSync(path, { force: true });
  }
}
