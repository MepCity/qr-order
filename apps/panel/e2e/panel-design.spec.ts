import type { Locator, Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { elementContrast } from './guest-pay-helpers';

async function waitForFonts(page: Page): Promise<void> {
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
}

async function resolveTokens(page: Page): Promise<{ accentStrong: string; paper: string }> {
  return page.evaluate(() => {
    const probe = document.createElement('span');
    probe.style.backgroundColor = 'var(--accent-strong)';
    probe.style.color = 'var(--paper)';
    document.body.appendChild(probe);
    const { backgroundColor: accentStrong, color: paper } = getComputedStyle(probe);
    probe.remove();
    return { accentStrong, paper };
  });
}

async function expectNoBoxShadows(page: Page, label: string): Promise<void> {
  const shadows = await page.evaluate(() => {
    const found: string[] = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT);
    let node: Node | null = walker.currentNode;
    while (node) {
      const el = node as Element;
      const bs = getComputedStyle(el).boxShadow;
      if (bs && bs !== 'none') found.push(`${el.tagName.toLowerCase()}: ${bs}`);
      node = walker.nextNode();
    }
    return found.slice(0, 10);
  });
  expect(shadows, `${label} must not use box-shadow`).toEqual([]);
}

async function expectNoOverflowAt360(page: Page, label: string): Promise<void> {
  const original = page.viewportSize();
  if (!original || original.width !== 360) await page.setViewportSize({ width: 360, height: 800 });
  try {
    const { scrollWidth, innerWidth } = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    }));
    expect(scrollWidth, `${label} overflow at 360px`).toBeLessThanOrEqual(innerWidth);
  } finally {
    if (original && original.width !== 360) await page.setViewportSize(original);
  }
}

async function expectHeaderNavTouchTargets(page: Page, label: string): Promise<void> {
  const small = await page.evaluate(() => {
    const issues: string[] = [];
    for (const el of document.querySelectorAll('header nav a, header nav button, header button')) {
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) continue;
      if (rect.height < 43.5) {
        issues.push(`${el.tagName.toLowerCase()} "${el.textContent?.trim()}" h=${rect.height}`);
      }
    }
    return issues;
  });
  expect(small, `${label} header nav controls >= 44px`).toEqual([]);
}

async function expectPrimaryButtonColors(page: Page, btn: Locator, label: string): Promise<void> {
  await expect(btn, `${label} primary button visible`).toBeVisible();
  const tokens = await resolveTokens(page);
  const actual = await btn.evaluate((el) => {
    const { backgroundColor: bg, color } = getComputedStyle(el);
    return { bg, color };
  });
  expect(actual.bg, `${label} primary bg == --accent-strong`).toBe(tokens.accentStrong);
  expect(actual.color, `${label} primary color == --paper`).toBe(tokens.paper);
}

async function expectPageTitleBarlow(page: Page, label: string): Promise<void> {
  const h1 = page.locator('h1');
  await expect(h1).toHaveCount(1);
  await expect(h1).toBeVisible();
  const font = await h1.evaluate((el) => getComputedStyle(el).fontFamily);
  expect(font.replace(/^['"]/, ''), `${label} h1 font`).toMatch(/^Barlow Condensed/i);
}

/** Checks every visible badge and returns how many it checked, so a caller can refuse an empty pass. */
async function expectVisibleBadgesContrast(page: Page, label: string): Promise<number> {
  let checked = 0;
  const badges = page.locator(
    '[class*="badge"], [data-testid="connection-status"], [data-testid="active-tenant-badge"]',
  );
  const count = await badges.count();
  for (let i = 0; i < count; i++) {
    const badge = badges.nth(i);
    if (!(await badge.isVisible())) continue;
    const text = (await badge.textContent())?.trim() ?? '';
    if (!text) continue;
    expect(await elementContrast(badge), `${label} badge "${text}"`).toBeGreaterThanOrEqual(4.5);
    checked += 1;
  }
  return checked;
}

async function checkAuthedPageBaseline(
  page: Page,
  primaryBtn: Locator,
  label: string,
): Promise<number> {
  await expectPageTitleBarlow(page, label);
  await expectPrimaryButtonColors(page, primaryBtn, label);
  await expectHeaderNavTouchTargets(page, label);
  await expectNoBoxShadows(page, label);
  const badges = await expectVisibleBadgesContrast(page, label);
  await expectNoOverflowAt360(page, label);
  return badges;
}

test.describe('staff panel design system (T2, T3, T4)', () => {
  test('T4: login page typography, submit height, no box-shadow, and zero 360px overflow', async ({
    browser,
    baseURL,
    viewport,
  }, info) => {
    const ctx = await browser.newContext({
      ...(baseURL ? { baseURL } : {}),
      ...(viewport ? { viewport } : {}),
    });
    const page = await ctx.newPage();
    try {
      await page.goto('/giris');
      await waitForFonts(page);
      const label = `${info.project.name} · /giris`;
      await expectPageTitleBarlow(page, label);
      const submitBtn = page.getByTestId('signin-submit');
      await expectPrimaryButtonColors(page, submitBtn, label);
      expect((await submitBtn.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
      await expectNoBoxShadows(page, label);
      await expectNoOverflowAt360(page, label);
    } finally {
      await ctx.close();
    }
  });

  test('T2 & T3: overview, table list pages, and operations page follow design tokens and contrast', async ({
    ownerPage,
  }, info) => {
    let badgesChecked = 0;
    // 1. Overview (first page after login)
    await ownerPage.goto('/');
    await waitForFonts(ownerPage);
    const overviewLabel = `${info.project.name} · /`;
    badgesChecked += await checkAuthedPageBaseline(
      ownerPage,
      ownerPage.locator('main a[href="/operasyon"]'),
      overviewLabel,
    );
    const inactiveNav = ownerPage.locator('header nav a:not([aria-current="page"])').first();
    await expect(inactiveNav).toBeVisible();
    expect(await elementContrast(inactiveNav), `${overviewLabel} nav`).toBeGreaterThanOrEqual(4.5);
    const overviewMuted = ownerPage.locator('main [class*="muted"]').first();
    await expect(overviewMuted).toBeVisible();
    expect(await elementContrast(overviewMuted), `${overviewLabel} muted`).toBeGreaterThanOrEqual(
      4.5,
    );

    // 2. Menu products list table
    await ownerPage.goto('/menu');
    await waitForFonts(ownerPage);
    const menuLabel = `${info.project.name} · /menu`;
    await expect(ownerPage.locator('[data-testid^="product-row-"]').first()).toBeVisible({
      timeout: 15_000,
    });
    badgesChecked += await checkAuthedPageBaseline(
      ownerPage,
      ownerPage.getByTestId('new-product-btn'),
      menuLabel,
    );
    const menuTh = ownerPage.locator('table th').first();
    expect(await menuTh.evaluate((el) => getComputedStyle(el).textTransform)).toBe('uppercase');
    expect(await elementContrast(menuTh), `${menuLabel} th`).toBeGreaterThanOrEqual(4.5);
    const productName = ownerPage
      .locator('[data-testid^="product-row-"] td:first-child strong')
      .first();
    expect(await productName.evaluate((el) => getComputedStyle(el).textTransform)).toBe('none');

    // 3. Staff table (verifies staff name casing, muted note, and disabled button contrast)
    await ownerPage.goto('/personel');
    await waitForFonts(ownerPage);
    const staffLabel = `${info.project.name} · /personel`;
    await expect(ownerPage.locator('[data-testid^="member-row-"]').first()).toBeVisible({
      timeout: 15_000,
    });
    badgesChecked += await checkAuthedPageBaseline(
      ownerPage,
      ownerPage.getByTestId('invite-submit-btn'),
      staffLabel,
    );
    const staffTh = ownerPage.locator('table th').first();
    expect(await staffTh.evaluate((el) => getComputedStyle(el).textTransform)).toBe('uppercase');
    expect(await elementContrast(staffTh), `${staffLabel} th`).toBeGreaterThanOrEqual(4.5);
    const staffName = ownerPage
      .locator('[data-testid^="member-row-"] td:first-child strong')
      .first();
    expect(await staffName.evaluate((el) => getComputedStyle(el).textTransform)).toBe('none');
    const mutedNote = ownerPage.getByTestId('last-owner-note');
    await expect(mutedNote).toBeVisible();
    expect(await elementContrast(mutedNote), `${staffLabel} muted`).toBeGreaterThanOrEqual(4.5);
    const disabledBtn = ownerPage.locator('button:disabled').first();
    await expect(disabledBtn).toBeVisible();
    expect(await elementContrast(disabledBtn), `${staffLabel} disabled`).toBeGreaterThanOrEqual(3);

    // 4. Operations page (/operasyon/adisyonlar)
    await ownerPage.goto('/operasyon/adisyonlar');
    await waitForFonts(ownerPage);
    const opsLabel = `${info.project.name} · /operasyon/adisyonlar`;
    await expect(ownerPage.getByTestId('open-visit-btn')).toBeVisible({ timeout: 15_000 });
    await expect(ownerPage.getByTestId('connection-status')).toHaveAttribute('data-mode', 'live', {
      timeout: 15_000,
    });
    badgesChecked += await checkAuthedPageBaseline(
      ownerPage,
      ownerPage.getByTestId('open-visit-btn'),
      opsLabel,
    );
    // The badge contrast check must not pass with nothing to check.
    expect(badgesChecked, 'badges checked for contrast').toBeGreaterThan(0);
  });
});
