import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import {
  test as base,
  expect,
  type Browser,
  type BrowserContext,
  type Page,
} from '@playwright/test';

import { OWNER_STATE_DIR } from './global-teardown';

export { expect } from '@playwright/test';

const HYDRATION =
  /hydrat|did not match|server rendered|Minified React error #(418|419|421|422|423|425)\b/i;

function guard(page: Page, problems: string[]) {
  page.on('console', (message) => {
    if (['error', 'warning'].includes(message.type()) && HYDRATION.test(message.text())) {
      problems.push(message.type() + ': ' + message.text());
    }
  });
  page.on('pageerror', (error) => {
    if (HYDRATION.test(error.message)) problems.push('pageerror: ' + error.message);
  });
}

function watch(context: BrowserContext, problems: string[]) {
  for (const page of context.pages()) guard(page, problems);
  context.on('page', (page) => guard(page, problems));
}

export type StorageState = Awaited<ReturnType<BrowserContext['storageState']>>;

export const test = base.extend<{ pageGuard: void; ownerPage: Page }, { ownerAuth: StorageState }>({
  pageGuard: [
    async ({ context, browser }, use, info) => {
      const problems: string[] = [];
      watch(context, problems);
      const newContext = browser.newContext.bind(browser);
      const patched: Browser['newContext'] = async (options) => {
        const made = await newContext(options);
        watch(made, problems);
        return made;
      };
      browser.newContext = patched;
      try {
        await use();
      } finally {
        browser.newContext = newContext;
      }
      if (problems.length && info.status === info.expectedStatus) {
        throw new Error('React reported hydration problems:\n' + problems.join('\n'));
      }
    },
    { auto: true },
  ],
  // Signs in once per lab run (cached by QR_PANEL_ORIGIN) so mobile and desktop projects share
  // one real HttpOnly session and stay well inside the API's 5/min per-account login limit.
  // global-teardown.ts deletes the cache when the run ends.
  ownerAuth: [
    async ({ browser }, use) => {
      const { luwi } = e2eCredentials().owners;
      const baseURL =
        process.env.QR_PANEL_ORIGIN || 'http://127.0.0.1:' + (process.env.QR_PANEL_PORT || '3182');
      const cacheKey = baseURL.replace(/[^a-z0-9]/gi, '_');
      const cachePath = resolve(OWNER_STATE_DIR, `owner-${cacheKey}.json`);
      let state: StorageState;
      if (existsSync(cachePath)) {
        state = JSON.parse(readFileSync(cachePath, 'utf8')) as StorageState;
      } else {
        const ctx = await browser.newContext({ baseURL });
        const page = await ctx.newPage();
        await signIn(page, luwi.email, luwi.password);
        state = await ctx.storageState();
        await ctx.close();
        mkdirSync(dirname(cachePath), { recursive: true });
        writeFileSync(cachePath, JSON.stringify(state), { mode: 0o600 });
      }
      await use(state);
    },
    { scope: 'worker' },
  ],
  ownerPage: async ({ browser, ownerAuth, baseURL, viewport, isMobile, hasTouch }, use) => {
    const ctx = await browser.newContext({
      ...(baseURL ? { baseURL } : {}),
      ...(viewport ? { viewport } : {}),
      isMobile,
      hasTouch,
      storageState: ownerAuth,
    });
    const page = await ctx.newPage();
    await use(page);
    await ctx.close();
  },
});

export interface PanelE2eCredentials {
  readonly owners: {
    readonly luwi: { readonly email: string; readonly password: string; readonly tenantId: string };
    readonly ornek: {
      readonly email: string;
      readonly password: string;
      readonly tenantId: string;
    };
  };
}

export interface SeedRecord {
  readonly tenants: Readonly<Record<string, string>>;
  readonly menus: Readonly<Record<string, Readonly<Record<string, string>>>>;
  readonly points: Readonly<
    Record<
      string,
      {
        readonly token: string;
        readonly tenant: string;
        readonly tenantId: string;
        readonly pointId: string;
        readonly linkId: string;
        readonly label: string;
      }
    >
  >;
}

export function e2eCredentials(): PanelE2eCredentials {
  const file = process.env.QR_PANEL_E2E_FILE;
  if (!file) throw new Error('QR_PANEL_E2E_FILE is required (run via pnpm verify:e2e).');
  return JSON.parse(readFileSync(file, 'utf8')) as PanelE2eCredentials;
}

export function seedRecord(): SeedRecord {
  const file = process.env.QR_SEED_FILE;
  if (!file) throw new Error('QR_SEED_FILE is required (run via pnpm verify:e2e).');
  return JSON.parse(readFileSync(file, 'utf8')) as SeedRecord;
}

export function webOrigin(): string {
  const origin = process.env.QR_WEB_ORIGIN;
  if (!origin) throw new Error('QR_WEB_ORIGIN is required (run via pnpm verify:e2e).');
  return origin;
}

export interface MailEntry {
  readonly event: string;
  readonly kind?: 'INVITATION' | 'PASSWORD_RESET';
  readonly to?: string;
  readonly link?: string;
}

/** Polls the lab worker mail log until a dev_mail entry matching `kind` and `to` appears. */
export async function waitForMailLink(
  kind: 'INVITATION' | 'PASSWORD_RESET',
  to: string,
  afterCount = 0,
): Promise<string> {
  const logFile = process.env.QR_MAIL_LOG;
  if (!logFile) throw new Error('QR_MAIL_LOG is required (run via pnpm verify:e2e).');
  const wanted = to.toLowerCase();
  let found = '';
  await expect
    .poll(
      () => {
        const entries = readFileSync(logFile, 'utf8')
          .split('\n')
          .filter((line) => line.startsWith('{'))
          .map((line) => JSON.parse(line) as MailEntry)
          .filter((e) => e.event === 'dev_mail' && e.kind === kind && e.to === wanted && e.link);
        if (entries.length > afterCount) {
          found = entries[entries.length - 1]?.link ?? '';
          return true;
        }
        return false;
      },
      { timeout: 15_000, intervals: [200, 300, 500] },
    )
    .toBe(true);
  return found;
}

export async function signIn(page: Page, email: string, password: string): Promise<void> {
  await page.goto('/giris');
  await page.getByLabel(/E-posta|Email/i).fill(email);
  await page.getByLabel(/Parola|Password/i).fill(password);
  await page.getByTestId('signin-submit').click();
  await expect(page).not.toHaveURL(/\/giris$/);
  await expect(page.getByTestId('sign-out-btn')).toBeVisible();
}

/**
 * Axe-free baseline accessibility and layout check (same approach as storefront typography specs):
 * verifies landmarks, single h1, accessible names for visible controls, and zero horizontal overflow.
 */
export async function checkAccessibility(page: Page, label: string): Promise<void> {
  const issues = await page.evaluate(() => {
    const errors: string[] = [];
    if (!document.documentElement.lang) errors.push('Missing <html lang>');
    if (!document.querySelector('main')) errors.push('Missing <main> landmark');
    const h1Count = document.querySelectorAll('h1').length;
    if (h1Count !== 1) errors.push(`Expected 1 <h1>, found ${h1Count}`);
    if (document.documentElement.scrollWidth > window.innerWidth + 2) {
      errors.push(
        `Horizontal overflow: scrollWidth=${document.documentElement.scrollWidth} > innerWidth=${window.innerWidth}`,
      );
    }
    const controls = document.querySelectorAll('button, a, input, select, textarea');
    for (const el of controls) {
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      if (el.getAttribute('aria-hidden') === 'true') continue;
      const ariaLabel = el.getAttribute('aria-label')?.trim();
      const labelledBy = el.getAttribute('aria-labelledby');
      const id = el.getAttribute('id');
      const linkedLabel = id ? document.querySelector(`label[for="${CSS.escape(id)}"]`) : null;
      const wrappingLabel = el.closest('label');
      const text = el.textContent?.trim();
      const hasName = Boolean(
        ariaLabel ||
        (labelledBy && document.getElementById(labelledBy)?.textContent?.trim()) ||
        linkedLabel?.textContent?.trim() ||
        wrappingLabel?.textContent?.trim() ||
        ((el.tagName === 'BUTTON' || el.tagName === 'A') && text),
      );
      if (!hasName) {
        errors.push(`Unnamed control: <${el.tagName.toLowerCase()}>`);
      }
    }
    return errors.slice(0, 10);
  });
  expect(issues, label).toEqual([]);
}
