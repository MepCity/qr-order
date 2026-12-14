import { expect, test } from './fixtures';
import { createIsolatedPoint, panelApi } from './helpers';

test.describe('domain limits/rules and point settings inheritance', () => {
  test('surfaces MENU_BOUND, PARENT_ARCHIVED, and OPTION_LIMIT messages in the panel', async ({
    ownerPage,
  }, info) => {
    const tag = `lim-${info.project.name}-${Date.now().toString(36)}`;
    const pt = await createIsolatedPoint(ownerPage, tag);

    // 1. MENU_BOUND: bind a fresh menu to pt, then try to archive it in /menu/menuler.
    const menu = await panelApi<{ id: string }>(ownerPage, 'POST', '/menus', {
      body: { name: `Bound ${tag}` },
    });
    expect(menu.status).toBe(201);
    expect(
      (
        await panelApi(ownerPage, 'PUT', `/menu-bindings/point/${pt.pointId}`, {
          ifMatch: 0,
          body: { menuId: menu.data.id },
        })
      ).status,
    ).toBe(200);

    await ownerPage.goto('/menu/menuler');
    await ownerPage.getByTestId(`archive-menu-${menu.data.id}`).click();
    await expect(ownerPage.getByTestId('error-banner')).toContainText(
      /bağlı menü arşivlenemez|bound to a branch/i,
    );

    // 2. PARENT_ARCHIVED: archive the point and its area, then try to restore the point in /yapi.
    const pointGet = await panelApi<{ version: number }>(ownerPage, 'GET', `/points/${pt.pointId}`);
    expect(
      (
        await panelApi(ownerPage, 'POST', `/points/${pt.pointId}/archive`, {
          ifMatch: pointGet.data.version,
        })
      ).status,
    ).toBe(200);
    const areaGet = await panelApi<{ version: number }>(ownerPage, 'GET', `/areas/${pt.areaId}`);
    expect(
      (
        await panelApi(ownerPage, 'POST', `/areas/${pt.areaId}/archive`, {
          ifMatch: areaGet.data.version,
        })
      ).status,
    ).toBe(200);

    await ownerPage.goto('/yapi');
    await ownerPage.locator('#structure-archived').selectOption('include');
    const archivedPointRow = ownerPage.getByTestId(`point-row-${pt.pointId}`);
    await expect(archivedPointRow).toBeVisible();
    await archivedPointRow.getByRole('button', { name: /Arşivden çıkar|Restore/i }).click();
    await expect(ownerPage.getByTestId('error-banner')).toContainText(
      /Üst kayıt arşivli|archived parent/i,
    );

    // 3. OPTION_LIMIT: attach two groups whose combined max exceeds 20 selections.
    const prodId = `lim-p-${tag}`;
    const g1 = `lg1-${tag}`;
    const g2 = `lg2-${tag}`;
    expect(
      (
        await panelApi(ownerPage, 'POST', '/products', {
          body: { id: prodId, name: { tr: `Limit ${tag}` }, taxRateBp: 1000, station: 'BAR' },
        })
      ).status,
    ).toBe(201);
    for (const gid of [g1, g2]) {
      expect(
        (
          await panelApi(ownerPage, 'POST', '/option-groups', {
            body: { id: gid, name: { tr: gid }, min: 0, max: 12 },
          })
        ).status,
      ).toBe(201);
    }

    await ownerPage.goto('/menu');
    await ownerPage.locator('#prod-search').fill(`Limit ${tag}`);
    await ownerPage.getByRole('button', { name: /^Ara$|^Search$/i }).click();
    await ownerPage.getByTestId(`edit-product-${prodId}`).click();
    await ownerPage.getByTestId('attach-group-select').selectOption(g1);
    await ownerPage.getByTestId('attach-group-add-btn').click();
    await ownerPage.getByTestId('attach-group-select').selectOption(g2);
    await ownerPage.getByTestId('attach-group-add-btn').click();
    await ownerPage.getByTestId('save-attached-groups-btn').click();
    await expect(ownerPage.getByTestId('error-banner')).toContainText(
      /Seçenek sınırı|Option limit/i,
    );
  });

  test('shows inherited settings, disables notes and restricts payment at a point, and guest sees changes', async ({
    browser,
    ownerPage,
  }, info) => {
    const tag = `set-${info.project.name}-${Date.now().toString(36)}`;
    const pt = await createIsolatedPoint(ownerPage, tag);
    const prodId = `sp-${tag}`;

    // Bind a simple menu with one product to pt so the guest can open checkout.
    const menu = await panelApi<{ id: string }>(ownerPage, 'POST', '/menus', {
      body: { name: `SetMenu ${tag}` },
    });
    await panelApi(ownerPage, 'POST', '/products', {
      body: { id: prodId, name: { tr: `Kahve ${tag}` }, taxRateBp: 1000, station: 'BAR' },
    });
    await panelApi(ownerPage, 'POST', `/menus/${menu.data.id}/sections`, {
      body: { id: 'sec', name: { tr: 'Kahveler' } },
    });
    await panelApi(ownerPage, 'POST', `/menus/${menu.data.id}/sections/sec/items`, {
      body: { productId: prodId, priceMinor: 12000, available: true },
    });
    await panelApi(ownerPage, 'PUT', `/menu-bindings/point/${pt.pointId}`, {
      ifMatch: 0,
      body: { menuId: menu.data.id },
    });

    // Open /ayarlar for the isolated point: untouched settings must show as inherited.
    await ownerPage.goto('/ayarlar');
    await ownerPage.locator('#settings-scope').selectOption('point');
    await ownerPage.locator('#settings-node').selectOption(pt.pointId);
    await expect(ownerPage.getByTestId('effective-source-notes')).toContainText(
      /Devralınan|Inherited/i,
    );
    await expect(ownerPage.getByTestId('effective-source-visitMode')).toContainText(
      /Devralınan|Inherited/i,
    );

    // Disable notes and restrict payment methods to PAY_LATER at this point.
    await ownerPage.locator('#set-notes').selectOption('false');
    await ownerPage.getByLabel(/Bu düzeyde belirle|Override at this scope/i).check();
    await ownerPage.getByLabel(/Kalkarken öde|Pay later/i).check();
    await ownerPage.getByTestId('settings-save-btn').click();
    await expect(ownerPage.getByTestId('success-banner')).toBeVisible();

    // Notes & paymentMethods are now local; visitMode remains inherited.
    await expect(ownerPage.getByTestId('effective-source-notes')).toContainText(
      /Bu düzeyde|Set at this scope/i,
    );
    await expect(ownerPage.getByTestId('effective-source-visitMode')).toContainText(
      /Devralınan|Inherited/i,
    );

    // Guest opens storefront: notes textarea is absent, only PAY_LATER payment option is shown.
    const guestCtx = await browser.newContext();
    const guestPage = await guestCtx.newPage();
    await guestPage.goto(pt.guestUrl);
    await guestPage.getByTestId(`quick-add-${prodId}`).click();
    await guestPage.getByTestId('view-cart').click();
    await expect(guestPage.locator('textarea')).toHaveCount(0);
    await expect(guestPage.getByTestId('payment-PAY_LATER')).toBeVisible();
    await expect(guestPage.getByTestId('payment-ONLINE')).toHaveCount(0);
    await guestCtx.close();
  });
});
