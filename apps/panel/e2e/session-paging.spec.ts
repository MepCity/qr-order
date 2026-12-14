import { e2eCredentials, expect, signIn, test } from './fixtures';
import { panelApi } from './helpers';

test.describe('session cookie as the browser sees it, and loading more rows', () => {
  test('the staff session cookie is HttpOnly, SameSite=Lax, host-only and cleared on sign-out', async ({
    browser,
  }) => {
    const { ornek } = e2eCredentials().owners;
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    const login = page.waitForResponse(
      (response) =>
        response.url().endsWith('/api/admin/auth/login') && response.request().method() === 'POST',
    );
    await signIn(page, ornek.email, ornek.password);
    const setCookie = (await (await login).headerValue('set-cookie')) ?? '';
    // The lab runs plain http on loopback, so the API uses its local insecure cookie (no Secure,
    // no __Host- prefix); everything else is as in production.
    expect(setCookie).toMatch(/^qr-staff=[^;]+; Path=\/; Max-Age=2592000; HttpOnly; SameSite=Lax$/);

    const panelHost = new URL(page.url()).hostname;
    const cookies = await ctx.cookies();
    expect(cookies.map((c) => c.name)).toEqual(['qr-staff']);
    const [session] = cookies;
    expect(session).toMatchObject({
      domain: panelHost,
      path: '/',
      httpOnly: true,
      sameSite: 'Lax',
      secure: false,
    });
    const days = ((session?.expires ?? 0) * 1000 - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(29);
    expect(days).toBeLessThanOrEqual(30);
    // Scripts on the page never see it.
    expect(await page.evaluate(() => document.cookie)).not.toContain('qr-staff');

    await page.getByTestId('sign-out-btn').click();
    await expect(page).toHaveURL(/\/giris$/);
    expect(await ctx.cookies()).toEqual([]);
    await ctx.close();
  });

  test('the audit log loads the next page below the rows already shown', async ({ ownerPage }) => {
    await ownerPage.goto('/');
    const brand = await panelApi<{ id: string; version: number }>(ownerPage, 'POST', '/brands', {
      body: { name: `Paging ${Date.now()}`, theme: 'default' },
    });
    expect(brand.status).toBe(201);
    // One create and 51 renames: 52 audit rows for this brand, one more than a page holds twice.
    let version = brand.data.version;
    for (let i = 1; i <= 51; i++) {
      const renamed = await panelApi<{ version: number }>(
        ownerPage,
        'PATCH',
        `/brands/${brand.data.id}`,
        { body: { name: `Paging rename ${i}` }, ifMatch: version },
      );
      expect(renamed.status).toBe(200);
      version = renamed.data.version;
    }

    await ownerPage.goto('/denetim');
    await ownerPage.locator('#audit-entity-id').fill(brand.data.id);
    // The unfiltered log also shows 50 rows, so wait for the filtered page before counting.
    const filtered = ownerPage.waitForResponse(
      (response) =>
        response.url().includes('/api/admin/audit?') &&
        response.url().includes('entityId=' + brand.data.id),
    );
    await ownerPage.getByTestId('audit-filter-submit').click();
    expect((await filtered).status()).toBe(200);
    const rows = ownerPage.locator('[data-testid^="audit-row-"]');
    await expect(rows.filter({ hasText: brand.data.id })).toHaveCount(50);
    await expect(rows).toHaveCount(50);
    const firstPage = await rows.evaluateAll((list) => list.map((row) => row.dataset.testid));

    await ownerPage.getByTestId('load-more-btn').click();
    await expect(rows.filter({ hasText: brand.data.id })).toHaveCount(52);
    await expect(rows).toHaveCount(52);
    const all = await rows.evaluateAll((list) => list.map((row) => row.dataset.testid));
    expect(all.slice(0, 50)).toEqual(firstPage);
    expect(new Set(all).size).toBe(52);
    await expect(ownerPage.getByTestId('load-more-btn')).toHaveCount(0);
  });
});
