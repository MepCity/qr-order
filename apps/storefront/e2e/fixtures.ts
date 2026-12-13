import { test as base, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { startStack, type Stack } from './stack';

export { expect } from '@playwright/test';

/*
 * Every spec imports `test` from here. It adds two things to every page a test opens:
 *
 * - A server-rendered page is complete before its scripts run, so a test could act on a button
 *   React has not hydrated yet. Navigations (goto, reload) therefore wait until the storefront is
 *   interactive. Pages of a context without JavaScript are left as the server sent them.
 * - Any hydration error or warning React reports fails the test.
 */

const HYDRATION =
  /hydrat|did not match|server rendered|Minified React error #(418|419|421|422|423|425)\b/i;

/** True once React has attached its handlers to the storefront's controls (or there are none). */
function interactive() {
  const control =
    document.querySelector('[data-testid="open-cart"]') ??
    document.querySelector('[data-testid="point-error"] button');
  return !control || Object.keys(control).some((key) => key.startsWith('__reactProps$'));
}

function guard(page: Page, problems: string[], scripts: boolean) {
  page.on('console', (message) => {
    if (['error', 'warning'].includes(message.type()) && HYDRATION.test(message.text()))
      problems.push(message.type() + ': ' + message.text());
  });
  page.on('pageerror', (error) => {
    if (HYDRATION.test(error.message)) problems.push('pageerror: ' + error.message);
  });
  if (!scripts) return;
  for (const name of ['goto', 'reload'] as const) {
    const navigate = page[name].bind(page) as (...args: unknown[]) => ReturnType<Page['goto']>;
    Object.assign(page, {
      [name]: async (...args: unknown[]) => {
        const response = await navigate(...args);
        await page.waitForFunction(interactive, undefined, { timeout: 15_000 });
        return response;
      },
    });
  }
}

function watch(context: BrowserContext, problems: string[], scripts = true) {
  for (const page of context.pages()) guard(page, problems, scripts);
  context.on('page', (page) => guard(page, problems, scripts));
}

export const test = base.extend<{ pageGuard: void; stack: Stack }, { serverStack: Stack }>({
  pageGuard: [
    async ({ context, browser }, use, info) => {
      const problems: string[] = [];
      watch(context, problems);
      // Contexts a test makes itself (another browser language, no JavaScript) are watched too.
      const newContext = browser.newContext.bind(browser);
      const patched: Browser['newContext'] = async (options) => {
        const made = await newContext(options);
        watch(made, problems, options?.javaScriptEnabled !== false);
        return made;
      };
      browser.newContext = patched;
      try {
        await use();
      } finally {
        browser.newContext = newContext;
      }
      if (problems.length && info.status === info.expectedStatus)
        throw new Error('React reported hydration problems:\n' + problems.join('\n'));
    },
    { auto: true },
  ],
  serverStack: [
    // eslint-disable-next-line no-empty-pattern
    async ({}, use) => {
      const stack = await startStack();
      await use(stack);
      await stack.stop();
    },
    { scope: 'worker', timeout: 60_000 },
  ],
  stack: async ({ serverStack }, use) => {
    serverStack.reset();
    await use(serverStack);
    serverStack.reset();
  },
});
