import { readFileSync } from 'node:fs';
import { checkAccessibility, expect, seedRecord, test, webOrigin } from './fixtures';

test.describe('structure, QR links, guest price change (T10), OPEN_VISITS, and 412 conflicts', () => {
  test('creates brand -> branch -> area -> point -> QR link, guest opens it, revoke breaks it', async ({
    browser,
    ownerPage,
  }, info) => {
    const suffix = `${info.project.name}-${Date.now()}`;
    const brandName = `Test Brand ${suffix}`;
    const branchName = `Test Branch ${suffix}`;
    const areaName = `Test Area ${suffix}`;
    const pointLabelTr = `Masa E2E ${suffix}`;

    await ownerPage.goto('/yapi');
    await checkAccessibility(ownerPage, info.project.name + ' · structure');

    // Create Brand
    await ownerPage.getByTestId('new-brand-btn').click();
    await ownerPage.locator('#brand-name').fill(brandName);
    await ownerPage.getByRole('button', { name: /^Kaydet$|^Save$/i }).click();
    const brandSection = ownerPage.locator('section', { hasText: brandName });
    await expect(brandSection).toBeVisible();

    // Create Branch under Brand
    await brandSection.getByRole('button', { name: /Yeni şube|New branch/i }).click();
    await ownerPage.locator('#branch-name').fill(branchName);
    await ownerPage.getByRole('button', { name: /^Kaydet$|^Save$/i }).click();
    const branchBlock = brandSection.locator('[data-testid^="branch-"]', { hasText: branchName });
    await expect(branchBlock).toBeVisible();

    // Create Area under Branch
    await branchBlock.getByRole('button', { name: /Yeni alan|New area/i }).click();
    await ownerPage.locator('#area-name').fill(areaName);
    await ownerPage.getByRole('button', { name: /^Kaydet$|^Save$/i }).click();
    const areaBlock = branchBlock.locator('[data-testid^="area-"]', { hasText: areaName });
    await expect(areaBlock).toBeVisible();

    // Create Service Point under Area
    await areaBlock.getByRole('button', { name: /Yeni servis noktası|New service point/i }).click();
    await ownerPage.locator('#point-label-tr').fill(pointLabelTr);
    await ownerPage.locator('#point-label-en').fill(`Table E2E ${suffix}`);
    await ownerPage.getByRole('button', { name: /^Kaydet$|^Save$/i }).click();
    const pointLink = ownerPage.getByRole('link', { name: pointLabelTr });
    await expect(pointLink).toBeVisible();
    const pointHref = await pointLink.getAttribute('href');
    expect(pointHref).toMatch(/^\/yapi\/nokta\//);

    // Bind an existing menu to the new branch so the guest sees a live menu
    await ownerPage.goto('/menu/baglar');
    const branchBindingRow = ownerPage.locator('tr', { hasText: branchName });
    await expect(branchBindingRow).toBeVisible();
    const menuSelect = branchBindingRow.locator('select');
    const firstMenuValue = await menuSelect.locator('option').nth(1).getAttribute('value');
    expect(firstMenuValue).toBeTruthy();
    await menuSelect.selectOption(firstMenuValue);
    await branchBindingRow.getByRole('button', { name: /^Kaydet$|^Save$/i }).click();
    await expect(ownerPage.getByTestId('success-banner')).toBeVisible();

    // Open Point Detail, create QR link, verify SVG + raw link shown once
    await ownerPage.goto(pointHref!);
    await ownerPage.getByTestId('create-qr-btn').click();
    await expect(ownerPage.getByTestId('created-qr-box')).toBeVisible();
    const guestUrl = await ownerPage.getByTestId('created-qr-url').inputValue();
    expect(guestUrl).toMatch(
      new RegExp('^' + webOrigin().replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '/q/'),
    );
    await expect(ownerPage.getByTestId('qr-svg').locator('path')).toHaveAttribute('d', /^M\d+/);

    // If Chrome ships native BarcodeDetector (e.g. macOS Vision), verify the rendered SVG scans to guestUrl.
    const detected = await ownerPage.evaluate(async () => {
      const ctor = (
        window as {
          BarcodeDetector?: new (opts: { formats: string[] }) => {
            detect: (src: ImageBitmapSource) => Promise<{ rawValue: string }[]>;
          };
        }
      ).BarcodeDetector;
      if (!ctor) return null;
      const svgEl = document.querySelector('[data-testid="qr-svg"]');
      if (!svgEl) return null;
      const xml = new XMLSerializer().serializeToString(svgEl);
      const blob = new Blob([xml], { type: 'image/svg+xml;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      try {
        const img = new Image();
        img.src = url;
        await img.decode();
        const canvas = document.createElement('canvas');
        canvas.width = 360;
        canvas.height = 360;
        const ctx = canvas.getContext('2d')!;
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, 360, 360);
        ctx.drawImage(img, 0, 0, 360, 360);
        const results = await new ctor({ formats: ['qr_code'] }).detect(canvas);
        return results[0]?.rawValue ?? '';
      } catch {
        return null;
      } finally {
        URL.revokeObjectURL(url);
      }
    });
    if (detected !== null) {
      expect(detected).toBe(guestUrl);
    }

    // Guest opens the newly created QR link on the storefront origin
    const guestCtx = await browser.newContext();
    const guestPage = await guestCtx.newPage();
    await guestPage.goto(guestUrl);
    await expect(guestPage).toHaveTitle(new RegExp(branchName));
    await expect(guestPage.locator('body')).toContainText(pointLabelTr);
    await expect(guestPage.getByTestId('point-error')).toHaveCount(0);

    // Revoke the QR link in the panel and verify the guest gets not-found
    const revokeBtn = ownerPage.locator('[data-testid^="revoke-qr-"]').first();
    await revokeBtn.click();
    await expect(ownerPage.getByTestId('created-qr-box')).toHaveCount(0);

    const revokedResponse = await guestPage.goto(guestUrl);
    expect(revokedResponse?.status()).toBe(404);
    await expect(guestPage.getByTestId('point-error')).toBeVisible();
    await guestCtx.close();
  });

  test('refuses archiving a point with an open visit (OPEN_VISITS)', async ({
    browser,
    ownerPage,
  }) => {
    const seed = seedRecord();
    const salon = seed.points['salon-12']!;

    // Open a visit on salon-12 through the guest API (POST /sessions).
    const guestCtx = await browser.newContext();
    const guestPage = await guestCtx.newPage();
    await guestPage.goto(webOrigin() + '/q/' + salon.token);
    const sessionStatus = await guestPage.evaluate(async (token) => {
      const res = await fetch(`/api/v1/q/${token}/sessions`, { method: 'POST' });
      return res.status;
    }, salon.token);
    expect(sessionStatus).toBe(201);
    await guestCtx.close();

    // Attempting to archive salon-12 in the panel must show OPEN_VISITS.
    await ownerPage.goto('/yapi/nokta/' + salon.pointId);
    await ownerPage.getByTestId('point-archive-btn').click();
    await expect(ownerPage.getByTestId('error-banner')).toContainText(/açık ziyaret|open visits/i);
  });

  test('edits a product price in the panel and proves a guest open cart gets PRICE_CHANGED (T10)', async ({
    browser,
    ownerPage,
  }) => {
    const seed = seedRecord();
    const salon = seed.points['salon-12']!;

    // 1. Guest opens salon-12, adds iced-latte to bag, opens checkout and picks PAY_LATER.
    const guestCtx = await browser.newContext();
    const guestPage = await guestCtx.newPage();
    await guestPage.goto(webOrigin() + '/q/' + salon.token);
    await guestPage.getByTestId('quick-add-iced-latte').click();
    await guestPage.getByTestId('view-cart').click();
    await guestPage.getByTestId('payment-PAY_LATER').click();
    await expect(guestPage.getByTestId('submit-order')).toBeVisible();

    // 2. Staff opens /menu/menuler in the panel, finds iced-latte in Luwi Atasehir menu, and raises its price.
    await ownerPage.goto('/menu/menuler');
    const atasehirMenuId = seed.menus.luwi?.atasehir ?? Object.values(seed.menus.luwi ?? {})[0]!;
    await ownerPage.getByTestId(`select-menu-${atasehirMenuId}`).click();
    await ownerPage.getByTestId('select-section-soguk-kahveler').click();
    await expect(ownerPage.getByTestId('menu-item-iced-latte')).toBeVisible();
    await ownerPage.getByTestId('edit-menu-item-iced-latte').click();
    const priceInput = ownerPage.getByTestId('edit-item-price-input');
    const currentPrice = Number.parseFloat(await priceInput.inputValue());
    const nextPrice = (currentPrice + 10).toFixed(2);
    await priceInput.fill(nextPrice);
    await ownerPage.getByTestId('save-menu-item-btn').click();
    await expect(ownerPage.getByTestId('success-banner')).toBeVisible();

    // 3. Guest submits with the stale cart price -> PRICE_CHANGED -> re-confirms -> receipt appears!
    await guestPage.getByTestId('submit-order').click();
    const acceptBtn = guestPage.getByTestId('accept-prices');
    await expect(acceptBtn).toBeVisible();
    await acceptBtn.click();
    await guestPage.getByTestId('submit-order').click();
    await expect(guestPage.getByTestId('receipt')).toBeVisible();
    await guestCtx.close();
  });

  test('handles 412 conflict when two browser contexts edit the same product', async ({
    browser,
    ownerAuth,
  }, info) => {
    const baseURL =
      process.env.QR_PANEL_ORIGIN || 'http://127.0.0.1:' + (process.env.QR_PANEL_PORT || '3182');
    const ctxA = await browser.newContext({ baseURL, storageState: ownerAuth });
    const ctxB = await browser.newContext({ baseURL, storageState: ownerAuth });
    const pageA = await ctxA.newPage();
    const pageB = await ctxB.newPage();

    await Promise.all([pageA.goto('/menu'), pageB.goto('/menu')]);

    // Both contexts open the same product editor (holding the same ETag version).
    await pageA.getByTestId('edit-product-iced-latte').click();
    await pageB.getByTestId('edit-product-iced-latte').click();
    await expect(pageA.getByTestId('product-editor')).toBeVisible();
    await expect(pageB.getByTestId('product-editor')).toBeVisible();

    // Context A saves first.
    await pageA.locator('#prod-desc-tr').fill(`Guncel A ${info.project.name} ${Date.now()}`);
    await pageA.getByTestId('product-save-btn').click();
    await expect(pageA.getByTestId('success-banner')).toBeVisible();

    // Context B submits with the stale version -> 412 banner shows what changed!
    await pageB.locator('#prod-desc-tr').fill(`Taslak B ${info.project.name}`);
    await pageB.getByTestId('product-save-btn').click();
    await expect(pageB.getByTestId('conflict-banner')).toBeVisible();
    await expect(pageB.getByTestId('conflict-banner')).toContainText('Guncel A');

    await ctxA.close();
    await ctxB.close();
  });

  test('checks settings, account, a11y, and verifies API proxy chain logs client=proxy', async ({
    ownerPage,
  }, info) => {
    for (const [path, name] of [
      ['/ayarlar', 'settings'],
      ['/menu', 'products'],
      ['/menu/secenekler', 'options'],
      ['/menu/menuler', 'menus'],
      ['/menu/baglar', 'bindings'],
      ['/hesap', 'account'],
    ] as const) {
      await ownerPage.goto(path);
      await checkAccessibility(ownerPage, `${info.project.name} · ${name}`);
    }

    const logFile = process.env.QR_API_LOG;
    if (logFile) {
      const adminLines = readFileSync(logFile, 'utf8')
        .split('\n')
        .filter((line) => line.startsWith('{'))
        .map((line) => JSON.parse(line) as { route?: string; client?: string })
        .filter((line) => line.route?.startsWith('/v1/admin/'));
      expect(adminLines.length).toBeGreaterThan(0);
      expect(new Set(adminLines.map((l) => l.client))).toEqual(new Set(['proxy']));
    }
  });
});
