import {
  checkAccessibility,
  e2eCredentials,
  expect,
  signIn,
  test,
  waitForMailLink,
} from './fixtures';

test.describe('authentication, tenant picker, invitations, STAFF role, and password reset', () => {
  test('rejects wrong password, supports sign in and sign out, and checks a11y', async ({
    page,
  }, info) => {
    const { luwi } = e2eCredentials().owners;
    await page.goto('/giris');
    await checkAccessibility(page, info.project.name + ' · sign in');

    // Use a distinct email for the wrong-password probe so it does not consume luwi's per-account quota.
    await page.getByLabel(/E-posta|Email/i).fill(`wrong-${info.project.name}@luwi.example`);
    await page.getByLabel(/Parola|Password/i).fill('wrong-password-1234');
    await page.getByTestId('signin-submit').click();
    await expect(page.getByTestId('error-banner')).toBeVisible();
    await expect(page).toHaveURL(/\/giris$/);

    await signIn(page, luwi.email, luwi.password);
    await checkAccessibility(page, info.project.name + ' · overview');

    await page.getByTestId('sign-out-btn').click();
    await expect(page).toHaveURL(/\/giris$/);

    await page.goto('/yapi');
    await expect(page).toHaveURL(/\/giris$/);
  });

  test('invitation accept (new STAFF account), read-only STAFF view, and password reset', async ({
    browser,
    ownerPage,
  }, info) => {
    const staffEmail = `staff-${info.project.name}-${Date.now()}@luwi.example`;
    const initialPassword = 'Staff-Initial-Pass-9876!';
    const resetPassword = 'Staff-Reset-Pass-5432!';

    // 1. OWNER invites new STAFF user.
    await ownerPage.goto('/personel');
    await checkAccessibility(ownerPage, info.project.name + ' · staff');

    await ownerPage.getByLabel(/E-posta|Email/i).fill(staffEmail);
    await ownerPage.getByLabel(/^Rol$|^Role$/i).selectOption('STAFF');
    await ownerPage.getByTestId('invite-submit-btn').click();
    await expect(ownerPage.getByTestId('success-banner')).toBeVisible();

    // 2. Worker delivers mail; open /davet#<token> in a fresh context and accept as new account.
    const inviteLink = await waitForMailLink('INVITATION', staffEmail);
    expect(inviteLink).toContain('/davet#');

    const staffCtx = await browser.newContext();
    const staffPage = await staffCtx.newPage();
    await staffPage.goto(inviteLink);
    // Token must be removed from the URL fragment immediately.
    await expect.poll(() => new URL(staffPage.url()).hash).toBe('');
    await staffPage.getByLabel(/Ad soyad|Full name/i).fill('Test Personel');
    await staffPage.getByLabel(/Parola|Password/i).fill(initialPassword);
    await staffPage.getByRole('button', { name: /Hesap oluştur|Create account/i }).click();
    await expect(staffPage.getByTestId('success-banner')).toBeVisible();

    // 3. Sign in as STAFF and prove read-only enforcement across screens.
    await signIn(staffPage, staffEmail, initialPassword);
    await expect(staffPage.getByTestId('read-only-banner')).toBeVisible();
    await expect(staffPage.getByRole('link', { name: /^Personel$|^Staff$/i })).toHaveCount(0);

    await staffPage.goto('/yapi');
    await expect(staffPage.getByTestId('new-brand-btn')).toHaveCount(0);

    await staffPage.goto('/menu');
    await expect(staffPage.getByTestId('new-product-btn')).toHaveCount(0);

    await staffPage.goto('/ayarlar');
    await expect(staffPage.getByTestId('settings-save-btn')).toHaveCount(0);

    await staffPage.goto('/personel');
    await expect(staffPage.getByTestId('error-banner')).toBeVisible();

    await staffPage.getByTestId('sign-out-btn').click();
    await expect(staffPage).toHaveURL(/\/giris$/);

    // 4. Password reset flow: request -> read mail log -> confirm -> old fails, new works.
    await staffPage.goto('/sifre-unuttum');
    await staffPage.getByLabel(/E-posta|Email/i).fill(staffEmail);
    await staffPage.getByRole('button', { name: /Sıfırlama|Send reset/i }).click();
    await expect(staffPage.getByTestId('success-banner')).toBeVisible();

    const resetLink = await waitForMailLink('PASSWORD_RESET', staffEmail);
    expect(resetLink).toContain('/sifre-sifirla#');

    await staffPage.goto(resetLink);
    await expect.poll(() => new URL(staffPage.url()).hash).toBe('');
    await staffPage.getByLabel(/^Yeni parola$|^New password$/i).fill(resetPassword);
    await staffPage.getByLabel(/tekrar|Confirm/i).fill(resetPassword);
    await staffPage.getByRole('button', { name: /güncelle|Update password/i }).click();
    await expect(staffPage.getByTestId('success-banner')).toBeVisible();

    // Old password rejected, new password accepted.
    await staffPage.goto('/giris');
    await staffPage.getByLabel(/E-posta|Email/i).fill(staffEmail);
    await staffPage.getByLabel(/Parola|Password/i).fill(initialPassword);
    await staffPage.getByTestId('signin-submit').click();
    await expect(staffPage.getByTestId('error-banner')).toBeVisible();

    await signIn(staffPage, staffEmail, resetPassword);
    await staffCtx.close();
  });

  test('existing account joins second tenant and uses the tenant picker', async ({
    browser,
    ownerPage,
  }, info) => {
    // Each project creates its own multi-tenant account, so mobile and desktop never depend on
    // what the other one left behind (the seeded owners are not changed).
    const { ornek } = e2eCredentials().owners;
    const email = `multi-${info.project.name}-${Date.now()}@ornek.example`;
    const password = 'Multi-Tenant-Pass-2468!';

    // 1. The Ornek owner invites a new account, which is created from the invitation.
    const ornekOwnerCtx = await browser.newContext();
    const ornekOwner = await ornekOwnerCtx.newPage();
    await signIn(ornekOwner, ornek.email, ornek.password);
    await ornekOwner.goto('/personel');
    await ornekOwner.getByLabel(/E-posta|Email/i).fill(email);
    await ornekOwner.getByLabel(/^Rol$|^Role$/i).selectOption('STAFF');
    await ornekOwner.getByTestId('invite-submit-btn').click();
    await expect(ornekOwner.getByTestId('success-banner')).toBeVisible();
    await ornekOwnerCtx.close();

    const userCtx = await browser.newContext();
    let user = await userCtx.newPage();
    await user.goto(await waitForMailLink('INVITATION', email));
    await expect.poll(() => new URL(user.url()).hash).toBe('');
    await user.getByLabel(/Ad soyad|Full name/i).fill('Multi Tenant');
    await user.getByLabel(/Parola|Password/i).fill(password);
    await user.getByRole('button', { name: /Hesap oluştur|Create account/i }).click();
    await expect(user.getByTestId('success-banner')).toBeVisible();

    // 2. The Luwi owner invites the same address; it joins with the existing account.
    await ownerPage.goto('/personel');
    await ownerPage.getByLabel(/E-posta|Email/i).fill(email);
    await ownerPage.getByLabel(/^Rol$|^Role$/i).selectOption('MANAGER');
    await ownerPage.getByTestId('invite-submit-btn').click();
    await expect(ownerPage.getByTestId('success-banner')).toBeVisible();

    // A new page: on the same /davet page only the fragment would change, without a navigation.
    await user.close();
    user = await userCtx.newPage();
    await user.goto(await waitForMailLink('INVITATION', email, 1));
    await expect.poll(() => new URL(user.url()).hash).toBe('');
    await user.getByLabel(/E-posta|Email/i).fill(email);
    await user.getByLabel(/Parola|Password/i).fill(password);
    await user.getByRole('button', { name: /Giriş yap|Sign in/i }).click();
    await user.getByRole('button', { name: /Mevcut hesabımla|Join with/i }).click();
    await expect(user.getByTestId('success-banner')).toBeVisible();
    await user.goto('/');
    await user.getByTestId('sign-out-btn').click();

    // 3. A fresh login for a multi-tenant account opens the tenant picker.
    await signIn(user, email, password);
    await expect(user.getByTestId('tenant-picker')).toBeVisible();
    await user.getByTestId('tenant-picker').getByRole('button', { name: /Luwi/i }).click();
    await expect(user.getByTestId('tenant-picker')).toHaveCount(0);
    await expect(user.getByRole('heading', { level: 1 })).toBeVisible();
    await userCtx.close();
  });
});
