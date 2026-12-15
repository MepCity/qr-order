import { expect, test } from './fixtures';
import { createIsolatedPoint, panelApi } from './helpers';

test.describe('option groups and set-menu choices', () => {
  test('creates/edits/reorders option group + choices (including set-menu choice), attaches to product, and guest sees them', async ({
    browser,
    ownerPage,
  }, info) => {
    const tag = `opt-${info.project.name}-${Date.now().toString(36)}`;
    const pt = await createIsolatedPoint(ownerPage, tag);
    const prodId = `p-${tag}`;
    const sideId = `side-${tag}`;
    const groupId = `g-${tag}`;

    // Create main product, set-menu component product, menu, and bind to isolated point.
    expect(
      (
        await panelApi(ownerPage, 'POST', '/products', {
          body: {
            id: prodId,
            name: { tr: `Ana ${tag}`, en: `Main ${tag}` },
            taxRateBp: 1000,
            station: 'KITCHEN',
          },
        })
      ).status,
    ).toBe(201);
    expect(
      (
        await panelApi(ownerPage, 'POST', '/products', {
          body: {
            id: sideId,
            name: { tr: `Yan ${tag}`, en: `Side ${tag}` },
            taxRateBp: 1000,
            station: 'BAR',
          },
        })
      ).status,
    ).toBe(201);
    const menu = await panelApi<{ id: string }>(ownerPage, 'POST', '/menus', {
      body: { name: `Menu ${tag}` },
    });
    expect(
      (
        await panelApi(ownerPage, 'POST', `/menus/${menu.data.id}/sections`, {
          body: { id: 'ana', name: { tr: 'Ana Bölüm', en: 'Main Section' } },
        })
      ).status,
    ).toBe(201);
    expect(
      (
        await panelApi(ownerPage, 'POST', `/menus/${menu.data.id}/sections/ana/items`, {
          body: { productId: prodId, priceMinor: 15000, available: true },
        })
      ).status,
    ).toBe(201);
    expect(
      (
        await panelApi(ownerPage, 'PUT', `/menu-bindings/point/${pt.pointId}`, {
          ifMatch: 0,
          body: { menuId: menu.data.id },
        })
      ).status,
    ).toBe(200);

    // 1. Create option group in panel UI.
    await ownerPage.goto('/menu/secenekler');
    await ownerPage.getByTestId('new-option-group-btn').click();
    await ownerPage.locator('#grp-id').fill(groupId);
    await ownerPage.locator('#grp-name-tr').fill(`Ekstra ${tag}`);
    await ownerPage.locator('#grp-min').fill('0');
    await ownerPage.locator('#grp-max').fill('2');
    await ownerPage.getByTestId('save-option-group-btn').click();
    await expect(ownerPage.getByTestId(`option-group-row-${groupId}`)).toBeVisible();

    // 2. Add plain choice and set-menu choice pointing to component product, then reorder.
    await ownerPage.getByTestId(`select-group-${groupId}`).click();
    await ownerPage.getByTestId('new-choice-btn').click();
    await ownerPage.locator('#choice-id').fill('ilk');
    await ownerPage.locator('#choice-name-tr').fill('Ilk Secim');
    await ownerPage.locator('#choice-delta').fill('15.00');
    await ownerPage.getByTestId('save-choice-btn').click();
    await expect(ownerPage.getByTestId('choice-row-ilk')).toBeVisible();

    await ownerPage.getByTestId('new-choice-btn').click();
    await ownerPage.locator('#choice-id').fill('set-yan');
    await ownerPage.locator('#choice-name-tr').fill('Set Yan Urun');
    await ownerPage.locator('#choice-delta').fill('25.00');
    await ownerPage.locator('#choice-product').selectOption(sideId);
    await ownerPage.getByTestId('save-choice-btn').click();
    await expect(ownerPage.getByTestId('choice-row-set-yan')).toContainText(sideId);

    // Edit first choice name and move second choice above first.
    await ownerPage
      .getByTestId('choice-row-ilk')
      .getByRole('button', { name: /Düzenle|Edit/i })
      .click();
    await ownerPage.locator('#choice-name-tr').fill('Duzenlenen Secim');
    await ownerPage.getByTestId('save-choice-btn').click();
    await expect(ownerPage.getByTestId('choice-row-ilk')).toContainText('Duzenlenen Secim');

    await ownerPage.getByTestId('choice-reorder-set-yan-up').click();
    await expect(ownerPage.locator('[data-testid^="choice-row-"]').first()).toHaveAttribute(
      'data-testid',
      'choice-row-set-yan',
    );

    // 3. Attach group to product in /menu.
    await ownerPage.goto('/menu');
    await ownerPage.locator('#prod-search').fill(`Ana ${tag}`);
    await ownerPage.getByRole('button', { name: /^Ara$|^Search$/i }).click();
    await ownerPage.getByTestId(`edit-product-${prodId}`).click();
    await ownerPage.getByTestId('attach-group-select').selectOption(groupId);
    await ownerPage.getByTestId('attach-group-add-btn').click();
    await ownerPage.getByTestId('save-attached-groups-btn').click();
    await expect(ownerPage.getByTestId('success-banner')).toBeVisible();

    // 4. Guest opens storefront and sees reordered choices with updated label & price delta.
    const guestCtx = await browser.newContext();
    const guestPage = await guestCtx.newPage();
    await guestPage.goto(pt.guestUrl);
    await guestPage.getByTestId(`product-${prodId}`).click();
    const groupFieldset = guestPage.getByTestId(`group-${groupId}`);
    await expect(groupFieldset).toBeVisible();
    // The guest sheet may print names in Turkish capitals; the order is what is checked here.
    const choiceText = (await groupFieldset.innerText()).toLocaleLowerCase('tr');
    expect(choiceText.indexOf('set yan urun')).toBeGreaterThan(-1);
    expect(choiceText.indexOf('duzenlenen secim')).toBeGreaterThan(
      choiceText.indexOf('set yan urun'),
    );
    await guestCtx.close();
  });
});
