import { checkAccessibility, expect, test } from './fixtures';
import { createMemberContext, openOpsRoute, placeGuestOrder, setupOpsPoint } from './ops-helpers';

test.describe('operations keyboard controls, stations CRUD, and accessibility', () => {
  test('(k) keyboard-only accept and advance, stations CRUD, and a11y + no overflow across all new routes', async ({
    browser,
    ownerPage,
    baseURL,
    viewport,
    isMobile,
    hasTouch,
  }, info) => {
    const tag = `k-${info.project.name}-${Date.now().toString(36)}`;
    const pt = await setupOpsPoint(ownerPage, tag, {
      ordering: { staffApproval: true },
      payment: { methods: ['PAY_LATER'] },
    });

    const mgr = await createMemberContext(ownerPage, browser, 'MANAGER', tag, {
      baseURL,
      viewport,
      isMobile,
      hasTouch,
    });
    const guestCtx = await browser.newContext();
    const guestPage = await guestCtx.newPage();
    try {
      const { id: roundId } = await placeGuestOrder(guestPage, pt.guestUrl);

      // Keyboard-only accept on /operasyon/gelen.
      await openOpsRoute(mgr.page, '/operasyon/gelen', pt.branchId);
      const acceptBtn = mgr.page.getByTestId(`accept-round-${roundId}`);
      await expect(acceptBtn).toBeVisible({ timeout: 5_000 });
      await checkAccessibility(mgr.page, `${info.project.name} · /operasyon/gelen`);

      await acceptBtn.focus();
      await expect(acceptBtn).toBeFocused();
      await mgr.page.keyboard.press('Enter');
      await expect(mgr.page.getByTestId(`inbox-round-${roundId}`)).toHaveCount(0);

      // Keyboard-only advance on /operasyon/istasyon.
      await openOpsRoute(mgr.page, '/operasyon/istasyon', pt.branchId);
      const advanceBtn = mgr.page
        .getByTestId('board-col-NEW')
        .locator('[data-testid^="advance-ticket-"]')
        .first();
      await expect(advanceBtn).toBeVisible();
      await checkAccessibility(mgr.page, `${info.project.name} · /operasyon/istasyon`);

      await advanceBtn.focus();
      await expect(advanceBtn).toBeFocused();
      await mgr.page.keyboard.press('Enter');
      await expect(
        mgr.page
          .getByTestId('board-col-IN_PROGRESS')
          .locator('[data-testid^="ticket-card-"]')
          .first(),
      ).toBeVisible();

      // Accessibility + zero horizontal overflow on pass board and checks.
      await openOpsRoute(mgr.page, '/operasyon/servis', pt.branchId);
      await checkAccessibility(mgr.page, `${info.project.name} · /operasyon/servis`);

      await openOpsRoute(mgr.page, '/operasyon/adisyonlar', pt.branchId);
      await checkAccessibility(mgr.page, `${info.project.name} · /operasyon/adisyonlar`);

      // Stations management under structure + a11y + create/archive.
      await mgr.page.goto('/yapi/istasyonlar');
      const branchSelect = mgr.page.getByTestId('stations-branch-select');
      await expect(branchSelect).toBeVisible();
      await expect
        .poll(() => branchSelect.locator(`option[value="${pt.branchId}"]`).count(), {
          timeout: 10_000,
        })
        .toBe(1);
      await branchSelect.selectOption(pt.branchId);
      await checkAccessibility(mgr.page, `${info.project.name} · /yapi/istasyonlar`);

      await mgr.page.getByTestId('new-station-name').fill('Pastane');
      await mgr.page.getByTestId('create-station-btn').click();
      const createdRow = mgr.page.locator('tr', { hasText: 'Pastane' });
      await expect(createdRow).toBeVisible();
      await createdRow.getByRole('button', { name: /Arşivle|Archive/i }).click();
      await expect(createdRow).toContainText(/Arşivli|Archived/i);
    } finally {
      await guestCtx.close();
      await mgr.close();
    }
  });
});
