import {
  checkAccessibility,
  e2eCredentials,
  expect,
  seedRecord,
  test,
  waitForMailLink,
} from './fixtures';

test.describe('staff role/revoke, LAST_OWNER, audit viewer, keyboard create, and 360px overflow', () => {
  test('changes staff role, revokes member, surfaces LAST_OWNER, and shows actions in audit viewer', async ({
    browser,
    ownerPage,
  }, info) => {
    const { luwi } = e2eCredentials().owners;
    const email = `audit-staff-${info.project.name}-${Date.now()}@luwi.example`;

    // 1. Invite a new STAFF member via /personel.
    await ownerPage.goto('/personel');
    await expect(ownerPage.getByTestId('last-owner-note')).toContainText(
      /son etkin sahibi|last active owner/i,
    );
    await ownerPage.locator('#invite-email').fill(email);
    await ownerPage.locator('#invite-role').selectOption('STAFF');
    await ownerPage.getByTestId('invite-submit-btn').click();
    await expect(ownerPage.getByTestId('success-banner')).toBeVisible();

    // 2. Accept the invitation in a fresh context so the member becomes active.
    const inviteLink = await waitForMailLink('INVITATION', email);
    const inviteeCtx = await browser.newContext();
    const inviteePage = await inviteeCtx.newPage();
    await inviteePage.goto(inviteLink);
    await expect.poll(() => new URL(inviteePage.url()).hash).toBe('');
    await inviteePage.getByLabel(/Ad soyad|Full name/i).fill('Rol Test');
    await inviteePage.getByLabel(/Parola|Password/i).fill('Role-Test-Pass-9876!');
    await inviteePage.getByRole('button', { name: /Hesap oluştur|Create account/i }).click();
    await expect(inviteePage.getByTestId('success-banner')).toBeVisible();
    await inviteeCtx.close();

    // 3. Reload /personel, change role STAFF -> MANAGER, then revoke via ConfirmDialog.
    await ownerPage.reload();
    const row = ownerPage.getByTestId(`member-row-${email}`);
    await expect(row).toBeVisible();
    await row.locator('select').selectOption('MANAGER');
    await expect(ownerPage.getByTestId('success-banner')).toBeVisible();

    await ownerPage.getByTestId(`revoke-member-${email}`).click();
    await expect(ownerPage.getByTestId('confirm-dialog')).toBeVisible();
    await ownerPage.getByTestId('confirm-dialog-accept').click();
    await expect(row).toHaveCount(0);

    // Owner row still shows sole-owner guard message and stays disabled.
    const ownerRow = ownerPage.getByTestId(`member-row-${luwi.email}`);
    await expect(ownerRow.locator('select')).toBeDisabled();
    await expect(ownerRow.getByTestId('last-owner-note')).toBeVisible();

    // 4. Open /denetim (Audit viewer) and verify rows for memberships & invitations appear.
    await ownerPage.goto('/denetim');
    await checkAccessibility(ownerPage, `${info.project.name} · audit`);
    await expect(ownerPage.getByTestId('audit-table')).toBeVisible();

    await ownerPage.locator('#audit-entity').selectOption('memberships');
    await ownerPage.getByTestId('audit-filter-submit').click();
    const table = ownerPage.getByTestId('audit-table');
    await expect(table).toContainText('STAFF → MANAGER');
    await expect(table).toContainText('revoked_at');
  });

  test('completes a keyboard-only brand create flow and verifies zero overflow across all routes', async ({
    browser,
    ownerPage,
  }, info) => {
    const brandName = `KbBrand ${info.project.name} ${Date.now()}`;
    await ownerPage.goto('/yapi');

    // Focus "New brand" button and drive the entire create flow via keyboard only.
    const newBtn = ownerPage.getByTestId('new-brand-btn');
    await newBtn.focus();
    await ownerPage.keyboard.press('Enter');
    await expect(ownerPage.locator('#brand-name')).toBeVisible();

    await ownerPage.locator('#brand-name').focus();
    await ownerPage.keyboard.type(brandName);
    await ownerPage.keyboard.press('Tab');
    await ownerPage.keyboard.press('Enter');
    await expect(ownerPage.locator('section', { hasText: brandName })).toBeVisible();

    // Verify every authenticated route has zero horizontal overflow and passes baseline a11y.
    const salon = seedRecord().points['salon-12']!;
    const authedRoutes = [
      '/',
      '/yapi',
      `/yapi/nokta/${salon.pointId}`,
      '/ayarlar',
      '/menu',
      '/menu/secenekler',
      '/menu/menuler',
      '/menu/baglar',
      '/personel',
      '/denetim',
      '/hesap',
    ];
    for (const route of authedRoutes) {
      await ownerPage.goto(route);
      await expect(ownerPage.locator('h1')).toBeVisible();
      await expect(ownerPage.getByText(/^Yükleniyor…$|^Loading…$/)).toHaveCount(0);
      await checkAccessibility(ownerPage, `${info.project.name} · ${route}`);
      const overflow = await ownerPage.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      );
      expect(overflow, `${info.project.name} overflow on ${route}`).toBeLessThanOrEqual(2);
    }

    // Also verify unauthenticated routes at this viewport.
    const anonCtx = await browser.newContext({
      baseURL: new URL(ownerPage.url()).origin,
      viewport: ownerPage.viewportSize(),
    });
    const anonPage = await anonCtx.newPage();
    for (const route of ['/giris', '/sifre-unuttum']) {
      await anonPage.goto(route);
      await checkAccessibility(anonPage, `${info.project.name} · ${route}`);
      const overflow = await anonPage.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      );
      expect(overflow, `${info.project.name} overflow on ${route}`).toBeLessThanOrEqual(2);
    }
    await anonCtx.close();
  });
});
