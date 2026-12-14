import { expect, test } from './fixtures';
import { panelApi } from './helpers';
import { createMemberContext, openOpsRoute, placeGuestOrder, setupOpsPoint } from './ops-helpers';

const SCREENS = [
  '/operasyon/istasyon',
  '/operasyon/servis',
  '/operasyon/gelen',
  '/operasyon/adisyonlar',
] as const;

test.describe('operations screens in one long session', () => {
  test('(k) moving between screens many times in one session stays live (streams are released)', async ({
    browser,
    ownerPage,
    baseURL,
    viewport,
    isMobile,
    hasTouch,
  }, info) => {
    test.setTimeout(90_000);
    const tag = `k-${info.project.name}-${Date.now().toString(36)}`;
    const pt = await setupOpsPoint(ownerPage, tag);
    const mgr = await createMemberContext(ownerPage, browser, 'MANAGER', tag, {
      baseURL,
      viewport,
      isMobile,
      hasTouch,
    });
    try {
      // The API allows 4 streams per session. Ten screens in a row only stay live if every
      // screen left behind released its stream through the edge and the panel proxy; no
      // sign-out in between.
      const conn = mgr.page.getByTestId('connection-status');
      for (let i = 0; i < 10; i++) {
        await openOpsRoute(mgr.page, SCREENS[i % SCREENS.length]!, pt.branchId);
        await expect(conn).toHaveAttribute('data-mode', 'live');
        await expect(conn).toContainText('Canlı');
      }
    } finally {
      await mgr.close();
    }
  });

  test('(l) switching branch never shows the previous branch tickets', async ({
    browser,
    ownerPage,
  }, info) => {
    test.setTimeout(90_000);
    const tag = `l-${info.project.name}-${Date.now().toString(36)}`;
    const ptA = await setupOpsPoint(ownerPage, `${tag}-a`, {
      ordering: { staffApproval: false },
      payment: { methods: ['PAY_LATER'] },
    });
    const ptB = await setupOpsPoint(ownerPage, `${tag}-b`, {
      ordering: { staffApproval: false },
      payment: { methods: ['PAY_LATER'] },
    });
    const guestCtx = await browser.newContext();
    const guestPage = await guestCtx.newPage();
    try {
      const orderA = await placeGuestOrder(guestPage, ptA.guestUrl);
      const orderB = await placeGuestOrder(guestPage, ptB.guestUrl);
      await openOpsRoute(ownerPage, '/operasyon/istasyon', ptA.branchId);
      const cardA = ownerPage.locator(`[data-round-id="${orderA.id}"]`);
      const cardB = ownerPage.locator(`[data-round-id="${orderB.id}"]`);
      await expect(cardA).toBeVisible();

      // Branch B's board answers slowly: until it does, A's tickets must already be gone.
      let release!: () => void;
      const held = new Promise<void>((resolve) => (release = resolve));
      await ownerPage.route(`**/api/admin/branches/${ptB.branchId}/board*`, async (route) => {
        await held;
        await route.continue().catch(() => {});
      });
      await ownerPage.getByTestId('ops-branch-select').selectOption(ptB.branchId);
      await expect(cardA).toHaveCount(0);
      await expect(cardB).toHaveCount(0);
      release();
      await expect(cardB).toBeVisible({ timeout: 10_000 });
      await expect(cardA).toHaveCount(0);
    } finally {
      await ownerPage.unrouteAll({ behavior: 'ignoreErrors' });
      await guestCtx.close();
    }
  });

  test('(m) a slow check detail never shows under another selected check', async ({
    ownerPage,
  }, info) => {
    const tag = `m-${info.project.name}-${Date.now().toString(36)}`;
    const pt = await setupOpsPoint(ownerPage, tag);
    // A second table in the same branch; both get a staff-opened visit.
    const second = await panelApi<{ id: string }>(ownerPage, 'POST', '/points', {
      body: {
        branchId: pt.branchId,
        areaId: pt.areaId,
        kind: 'TABLE',
        label: { tr: `E2E Masa ${tag}-2`, en: `E2E Table ${tag}-2` },
      },
    });
    expect(second.status).toBe(201);
    const visit = async (pointId: string) => {
      const res = await panelApi<{ id: string }>(ownerPage, 'POST', `/points/${pointId}/visits`, {
        body: { mode: 'STAFF' },
      });
      expect(res.status).toBe(201);
      return res.data.id;
    };
    const visitA = await visit(pt.pointId);
    const visitB = await visit(second.data.id);

    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let answeredA!: () => void;
    const doneA = new Promise<void>((resolve) => (answeredA = resolve));
    try {
      await openOpsRoute(ownerPage, '/operasyon/adisyonlar', pt.branchId);
      await ownerPage.route(`**/api/admin/visits/${visitA}`, async (route) => {
        await held;
        await route.continue().catch(() => {});
        answeredA();
      });
      // A is chosen, its detail is slow; B is chosen meanwhile and answers at once.
      await ownerPage.getByTestId(`visit-row-${visitA}`).click();
      await ownerPage.getByTestId(`visit-row-${visitB}`).click();
      const detail = ownerPage.getByTestId('visit-detail');
      await expect(detail).toHaveAttribute('data-visit-id', visitB);
      release();
      await doneA;
      // A's late answer is dropped: the detail and its actions still belong to B.
      await expect(detail).toHaveAttribute('data-visit-id', visitB);
      await expect(detail).toContainText(`E2E Masa ${tag}-2`);
      await ownerPage.getByTestId('close-visit-btn').click();
      await expect(ownerPage.getByTestId('reason-dialog-target')).toHaveText(
        `Etkilenecek: E2E Masa ${tag}-2 · 0 tur`,
      );
      await ownerPage.keyboard.press('Escape');
      await expect(ownerPage.getByTestId('reason-dialog-target')).toHaveCount(0);
    } finally {
      release();
      await ownerPage.unrouteAll({ behavior: 'ignoreErrors' });
      // Leave nothing open on the shared tenant.
      for (const id of [visitA, visitB]) {
        const v = await panelApi<{ visit: { version: number } }>(ownerPage, 'GET', `/visits/${id}`);
        await panelApi(ownerPage, 'POST', `/visits/${id}/close`, {
          ifMatch: v.data.visit.version,
          body: { reason: null, force: false },
        });
      }
    }
  });
});
