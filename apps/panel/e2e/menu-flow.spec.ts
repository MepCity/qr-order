import { expect, test } from './fixtures';
import { createIsolatedPoint, panelApi } from './helpers';

test.describe('menus, reorder, choice overrides, and bindings', () => {
  test('builds menu -> section -> items, reorders, overrides choice, and switches point binding', async ({
    browser,
    ownerPage,
  }, info) => {
    const tag = `mnu-${info.project.name}-${Date.now().toString(36)}`;
    const pt = await createIsolatedPoint(ownerPage, tag);
    const p1 = `p1-${tag}`;
    const p2 = `p2-${tag}`;
    const grp = `og-${tag}`;

    for (const [id, label] of [
      [p1, `Birinci ${tag}`],
      [p2, `Ikinci ${tag}`],
    ] as const) {
      expect(
        (
          await panelApi(ownerPage, 'POST', '/products', {
            body: { id, name: { tr: label }, taxRateBp: 1000, station: 'BAR' },
          })
        ).status,
      ).toBe(201);
    }
    expect(
      (
        await panelApi(ownerPage, 'POST', '/option-groups', {
          body: { id: grp, name: { tr: 'Boyut' }, min: 0, max: 1 },
        })
      ).status,
    ).toBe(201);
    expect(
      (
        await panelApi(ownerPage, 'POST', `/option-groups/${grp}/choices`, {
          body: { id: 'buyuk', name: { tr: 'Buyuk Boy' }, priceDeltaMinor: 1000, available: true },
        })
      ).status,
    ).toBe(201);
    expect(
      (
        await panelApi(ownerPage, 'PUT', `/products/${p1}/option-groups`, {
          ifMatch: 1,
          body: { groupIds: [grp] },
        })
      ).status,
    ).toBe(200);

    // Create Menu A via panel UI, add section + 2 items, reorder items, add choice override.
    await ownerPage.goto('/menu/menuler');
    await ownerPage.getByTestId('new-menu-btn').click();
    await ownerPage.locator('#menu-name').fill(`MenuA ${tag}`);
    await ownerPage.getByTestId('save-menu-btn').click();
    await expect(ownerPage.getByTestId('success-banner')).toBeVisible();

    await ownerPage.getByTestId('new-section-btn').click();
    await ownerPage.locator('#sec-id').fill('icecek');
    await ownerPage.locator('#sec-name-tr').fill('Icecekler');
    await ownerPage.getByTestId('save-section-btn').click();
    await expect(ownerPage.getByTestId('section-row-icecek')).toBeVisible();

    await ownerPage.getByTestId('add-menu-item-btn').click();
    await ownerPage.locator('#add-item-product').selectOption(p1);
    await ownerPage.locator('#add-item-price').fill('110.00');
    await ownerPage.getByTestId('add-menu-item-save-btn').click();
    await expect(ownerPage.getByTestId(`menu-item-${p1}`)).toBeVisible();

    await ownerPage.getByTestId('add-menu-item-btn').click();
    await ownerPage.locator('#add-item-product').selectOption(p2);
    await ownerPage.locator('#add-item-price').fill('220.00');
    await ownerPage.getByTestId('add-menu-item-save-btn').click();
    await expect(ownerPage.getByTestId(`menu-item-${p2}`)).toBeVisible();

    // Move p2 above p1 using the move-up button and mark p2 unavailable in Menu A.
    await ownerPage.getByTestId(`item-reorder-${p2}-up`).click();
    await expect(ownerPage.locator('[data-testid^="menu-item-"]').first()).toHaveAttribute(
      'data-testid',
      `menu-item-${p2}`,
    );
    await ownerPage.getByTestId(`edit-menu-item-${p2}`).click();
    await ownerPage.getByTestId('menu-item-edit-form').locator('input[type="checkbox"]').uncheck();
    await ownerPage.getByTestId('save-menu-item-btn').click();
    await expect(
      ownerPage.getByTestId('menu-items-panel').getByTestId('success-banner'),
    ).toBeVisible();

    // Override choice delta to 45.00 in Menu A.
    const ovPanel = ownerPage.getByTestId('menu-overrides-panel');
    await ovPanel.locator('#ov-group').selectOption(grp);
    await expect(ovPanel.locator('#ov-choice option[value="buyuk"]')).toHaveCount(1);
    await ovPanel.locator('#ov-choice').selectOption('buyuk');
    await ovPanel.locator('#ov-price').fill('45.00');
    await ovPanel.getByTestId('save-override-btn').click();
    await expect(ovPanel).toContainText('45.00');

    // Create Menu B (with only p1 at 330.00) via API for binding switch test.
    const menuB = await panelApi<{ id: string }>(ownerPage, 'POST', '/menus', {
      body: { name: `MenuB ${tag}` },
    });
    await panelApi(ownerPage, 'POST', `/menus/${menuB.data.id}/sections`, {
      body: { id: 'ozel', name: { tr: 'Ozel MenuB' } },
    });
    await panelApi(ownerPage, 'POST', `/menus/${menuB.data.id}/sections/ozel/items`, {
      body: { productId: p1, priceMinor: 33000, available: true },
    });

    // Bind Menu A to the point in /menu/baglar.
    await ownerPage.goto('/menu/baglar');
    const row = ownerPage.getByTestId(`binding-point:${pt.pointId}`);
    await row.locator('select').selectOption({ label: `MenuA ${tag}` });
    await row.getByRole('button', { name: /^Kaydet$|^Save$/i }).click();
    await expect(ownerPage.getByTestId('success-banner')).toBeVisible();

    // Guest sees Menu A: p2 before p1, prices 220 & 110, choice override +45.
    const guestCtx = await browser.newContext();
    const guestPage = await guestCtx.newPage();
    await guestPage.goto(pt.guestUrl);
    const bodyText = await guestPage.locator('#section-icecek').innerText();
    // The guest menu prints product names in Turkish capitals; the order is what is checked here.
    const second = `Ikinci ${tag}`.toLocaleLowerCase('tr');
    const first = `Birinci ${tag}`.toLocaleLowerCase('tr');
    const lowerBody = bodyText.toLocaleLowerCase('tr');
    expect(lowerBody.indexOf(second)).toBeGreaterThan(-1);
    expect(lowerBody.indexOf(first)).toBeGreaterThan(lowerBody.indexOf(second));
    expect(bodyText).toContain('220');
    await expect(guestPage.getByTestId(`product-${p2}`)).toHaveAttribute('data-unavailable', '');
    await guestPage.getByTestId(`product-${p1}`).click();
    await expect(guestPage.getByTestId(`group-${grp}`)).toContainText('45');

    // Switch point binding to Menu B and verify guest sees Menu B.
    await row.locator('select').selectOption({ label: `MenuB ${tag}` });
    await row.getByRole('button', { name: /^Kaydet$|^Save$/i }).click();
    await expect(ownerPage.getByTestId('success-banner')).toBeVisible();

    await guestPage.goto(pt.guestUrl);
    await expect(guestPage.locator('#section-ozel')).toContainText('330');
    await expect(guestPage.locator('#section-icecek')).toHaveCount(0);
    await guestCtx.close();
  });
});
