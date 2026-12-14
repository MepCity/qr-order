import { seedBuriedFinding, seedEndedPayments, seedPendingPayment } from './db-seed';
import { expect, test } from './fixtures';
import { panelApi } from './helpers';
import { openOpsRoute } from './ops-helpers';
import { branchPayments, onlyPaymentId, setupOnlinePoint, uniqueTag } from './pay-helpers';

/** Opens a staff visit on `pointId` and returns its id. */
async function openStaffVisit(
  ownerPage: Parameters<typeof panelApi>[0],
  pointId: string,
): Promise<string> {
  const res = await panelApi<{ id: string }>(ownerPage, 'POST', `/points/${pointId}/visits`, {
    body: { mode: 'STAFF' },
  });
  expect(res.status).toBe(201);
  return res.data.id;
}

// G3 (16): the screens read what the API filters, so data past the first page still shows.
test.describe('Online payments — screens beyond the first page', () => {
  test('a branch with more than 100 payments still shows a visit’s payment under way', async ({
    ownerPage,
  }) => {
    test.setTimeout(90_000);
    const pt = await setupOnlinePoint(ownerPage, uniqueTag('pay-many'));
    const other = await panelApi<{ id: string }>(ownerPage, 'POST', '/points', {
      body: {
        branchId: pt.branchId,
        areaId: pt.areaId,
        kind: 'TABLE',
        label: { tr: `${pt.pointLabel} B`, en: `${pt.pointLabel} B` },
      },
    });
    expect(other.status).toBe(201);
    const visitId = await openStaffVisit(ownerPage, pt.pointId);
    const busyVisitId = await openStaffVisit(ownerPage, other.data.id);

    const pendingId = seedPendingPayment(pt.branchId, visitId, 2500);
    seedEndedPayments(pt.branchId, busyVisitId, 105);

    // The first 100 rows of the branch no longer reach this visit's payment...
    const firstPage = await branchPayments(ownerPage, pt.branchId, { limit: '100' });
    expect(firstPage.items).toHaveLength(100);
    expect(firstPage.items.some((p) => p.id === pendingId)).toBe(false);
    // ...the visit filter does, with the server's in-progress flag.
    const visitPage = await branchPayments(ownerPage, pt.branchId, { visitId });
    expect(visitPage.items.map((p) => [p.id, p.inProgress])).toEqual([[pendingId, true]]);

    await openOpsRoute(ownerPage, '/operasyon/adisyonlar', pt.branchId);
    const visitRead = ownerPage.waitForRequest((req) => {
      const url = new URL(req.url());
      return (
        url.pathname.endsWith(`/branches/${pt.branchId}/payments`) &&
        url.searchParams.has('visitId')
      );
    });
    await ownerPage.getByTestId(`visit-row-${visitId}`).click();
    const url = new URL((await visitRead).url());
    expect(url.searchParams.get('visitId')).toBe(visitId);
    await expect(ownerPage.getByTestId(`visit-payment-${pendingId}`)).toBeVisible({
      timeout: 15_000,
    });
    await expect(ownerPage.getByTestId(`visit-payment-in-progress-${pendingId}`)).toBeVisible();
    await expect(ownerPage.getByTestId('visit-payment-in-progress')).toBeVisible();
    await expect(
      ownerPage.locator('[data-testid="visit-online-payments"] li'),
      'only this visit’s payment, none of the 105 others',
    ).toHaveCount(1);
  });

  test('a payment’s finding beyond the first page of findings shows in its detail and its day', async ({
    ownerPage,
  }) => {
    test.setTimeout(90_000);
    const pt = await setupOnlinePoint(ownerPage, uniqueTag('pay-find'));
    const visitId = await openStaffVisit(ownerPage, pt.pointId);
    seedEndedPayments(pt.branchId, visitId, 1);
    const paymentId = await onlyPaymentId(ownerPage, pt.branchId);
    const findingId = seedBuriedFinding(pt.branchId, paymentId, 105);

    const tenantFindings = await panelApi<{ items: { id: string }[] }>(
      ownerPage,
      'GET',
      '/findings?limit=100',
    );
    expect(tenantFindings.status).toBe(200);
    expect(tenantFindings.data.items.some((f) => f.id === findingId)).toBe(false);

    await openOpsRoute(ownerPage, '/odemeler', pt.branchId);
    await ownerPage.getByTestId(`payment-row-${paymentId}`).click();
    await expect(ownerPage.getByTestId('payment-detail')).toHaveAttribute(
      'data-payment-id',
      paymentId,
    );
    const finding = ownerPage.getByTestId(`payment-finding-${findingId}`);
    await expect(finding).toBeVisible({ timeout: 15_000 });
    await expect(finding).toHaveAttribute('data-finding-kind', 'STATE_MISMATCH');
    await expect(finding).toContainText('Durum uyuşmazlığı');

    // The day-end screen lists the branch's findings of the day only (server-side filter).
    await ownerPage.goto('/gun-sonu');
    await ownerPage.getByTestId('day-end-branch-select').selectOption(pt.branchId);
    await expect(ownerPage.getByTestId(`finding-row-${findingId}`)).toBeVisible({
      timeout: 15_000,
    });
    await expect(ownerPage.locator('[data-testid^="finding-row-"]')).toHaveCount(1);
  });
});
