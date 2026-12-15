import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { api, at, slot, token } from './points';

const RETURN_CODE = 'F'.repeat(43);

/** Resolves CSS custom properties to their computed browser RGB values on the current page. */
async function resolveTokens(
  page: Page,
  names: readonly string[],
): Promise<Record<string, string>> {
  return page.evaluate((vars) => {
    const result: Record<string, string> = {};
    const probe = document.createElement('span');
    probe.style.position = 'fixed';
    probe.style.visibility = 'hidden';
    document.body.appendChild(probe);
    for (const name of vars) {
      probe.style.color = `var(${name})`;
      result[name] = getComputedStyle(probe).color;
    }
    probe.remove();
    return result;
  }, names);
}

async function placeSalonOrder(page: Page): Promise<{ id: string }> {
  await page.goto(at('salon-12'));
  await page.getByTestId('quick-add-iced-latte').click();
  await page.getByTestId('view-cart').click();
  await page.getByTestId('payment-PAY_LATER').click();
  const resPromise = page.waitForResponse(
    (r) =>
      new URL(r.url()).pathname === api('salon-12', 'orders') && r.request().method() === 'POST',
  );
  await page.getByTestId('submit-order').click();
  const res = await resPromise;
  expect(res.ok()).toBe(true);
  const body = (await res.json()) as { id: string };
  await expect(page.getByTestId('receipt')).toBeVisible();
  await page.getByTestId('back-to-menu').click();
  await expect(page.getByTestId('orders-pill')).toBeVisible();
  return body;
}

async function mockOnlineBill(page: Page, roundId: string, buyerFields: readonly string[] = []) {
  await page.route('**' + api('salon-12', 'bill'), (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        currency: 'TRY',
        online: true,
        buyerFields,
        minAmountMinor: 1000,
        own: [
          {
            roundId,
            number: 1,
            state: 'ACCEPTED',
            totalMinor: 18000,
            payableMinor: 18000,
            availableMinor: 18000,
            refundedMinor: 0,
          },
        ],
        ownPayableMinor: 18000,
        othersPayableMinor: 18000,
        tablePayableMinor: 36000,
        heldMinor: 0,
        ownAvailableMinor: 18000,
        tableAvailableMinor: 36000,
        customMinMinor: 1000,
        customMaxMinor: 36000,
        payments: [],
      }),
    }),
  );
}

test('T2: siparişler panelinde durum etiketi, 44px düğmeler ve yatay taşma yok', async ({
  page,
}) => {
  const { id } = await placeSalonOrder(page);
  await page.getByTestId('orders-pill').click();
  const panel = page.getByTestId('guest-orders-panel');
  await expect(panel).toBeVisible();
  const statusTag = page.getByTestId(`guest-round-status-${id}`);
  await expect(statusTag).toBeVisible();
  const withdrawBtn = page.getByTestId(`withdraw-round-${id}`);
  await expect(withdrawBtn).toBeVisible();

  await page.evaluate(() => document.fonts.ready);
  const tagStyle = await statusTag.evaluate((el) => {
    const cs = getComputedStyle(el);
    return { borderRadius: cs.borderRadius, fontFamily: cs.fontFamily };
  });
  expect(tagStyle.borderRadius).toBe('3px');
  expect(tagStyle.fontFamily.replace(/^['"]/, '')).toMatch(/^Barlow Condensed/i);

  const checkSheetButtons = async () => {
    const sizes = await page.locator('dialog[open] button:visible').evaluateAll((buttons) =>
      buttons.map((b) => {
        const rect = b.getBoundingClientRect();
        return {
          testId: b.getAttribute('data-testid') ?? b.textContent?.trim() ?? '',
          width: rect.width,
          height: rect.height,
        };
      }),
    );
    expect(sizes.length).toBeGreaterThanOrEqual(2);
    for (const s of sizes) {
      expect(s.width, `${s.testId} width`).toBeGreaterThanOrEqual(44);
      expect(s.height, `${s.testId} height`).toBeGreaterThanOrEqual(44);
    }
  };

  await checkSheetButtons();
  await withdrawBtn.click();
  await expect(page.getByTestId('withdraw-confirm-box')).toBeVisible();
  await checkSheetButtons();

  const overflow = await panel.evaluate((el) => {
    const dialog = el.closest('dialog');
    return {
      panelOverflow: el.scrollWidth - el.clientWidth,
      dialogOverflow: dialog ? dialog.scrollWidth - dialog.clientWidth : 0,
    };
  });
  expect(overflow.panelOverflow).toBeLessThanOrEqual(1);
  expect(overflow.dialogOverflow).toBeLessThanOrEqual(1);
});

test('T3: yüzen çubuk renkleri tokenlarla eşleşir ve 320px genişlikte sepet çubuğuyla çakışmaz', async ({
  page,
}) => {
  let roundId = 'pending-round';
  await page.route('**' + api('salon-12', 'bill'), (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        currency: 'TRY',
        online: true,
        buyerFields: [],
        minAmountMinor: 1000,
        own: [
          {
            roundId,
            number: 1,
            state: 'ACCEPTED',
            totalMinor: 18000,
            payableMinor: 18000,
            availableMinor: 18000,
            refundedMinor: 0,
          },
        ],
        ownPayableMinor: 18000,
        othersPayableMinor: 0,
        tablePayableMinor: 18000,
        heldMinor: 0,
        ownAvailableMinor: 18000,
        tableAvailableMinor: 18000,
        customMinMinor: 1000,
        customMaxMinor: 18000,
        payments: [],
      }),
    }),
  );

  const placed = await placeSalonOrder(page);
  roundId = placed.id;
  const ordersBtn = page.getByTestId('orders-pill');
  const payBtn = page.getByTestId('pay-bill-btn');
  await expect(ordersBtn).toBeVisible();
  await expect(payBtn).toBeVisible();

  const tokens = await resolveTokens(page, ['--ink', '--accent-strong', '--paper']);
  const ordersStyle = await ordersBtn.evaluate((el) => {
    const cs = getComputedStyle(el);
    return { bg: cs.backgroundColor, color: cs.color };
  });
  const payStyle = await payBtn.evaluate((el) => {
    const cs = getComputedStyle(el);
    return { bg: cs.backgroundColor, color: cs.color };
  });
  expect(ordersStyle.bg).toBe(tokens['--ink']);
  expect(ordersStyle.color).toBe(tokens['--paper']);
  expect(payStyle.bg).toBe(tokens['--accent-strong']);
  expect(payStyle.color).toBe(tokens['--paper']);

  await page.setViewportSize({ width: 320, height: 680 });
  await page.getByTestId('quick-add-iced-latte').click();
  const cartBar = page.getByTestId('view-cart');
  const dock = page.getByTestId('orders-dock');
  await expect(cartBar).toBeVisible();
  await expect(dock).toBeVisible();

  const dockBox = await dock.boundingBox();
  const cartBox = await cartBar.boundingBox();
  expect(dockBox).not.toBeNull();
  expect(cartBox).not.toBeNull();
  const intersects =
    dockBox!.x < cartBox!.x + cartBox!.width &&
    dockBox!.x + dockBox!.width > cartBox!.x &&
    dockBox!.y < cartBox!.y + cartBox!.height &&
    dockBox!.y + dockBox!.height > cartBox!.y;
  expect(intersects).toBe(false);

  const docOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(docOverflow).toBeLessThanOrEqual(1);
});

test('T4: hesap panelinde kapsam seçimi, alan boyutları ve ödeme düğmesi kontrastı doğrudur', async ({
  page,
}) => {
  const { id } = await placeSalonOrder(page);
  await mockOnlineBill(page, id, ['name', 'email']);
  await page.reload();
  await expect(page.getByTestId('pay-bill-btn')).toBeVisible();
  await page.getByTestId('pay-bill-btn').click();
  await expect(page.getByTestId('bill-panel')).toBeVisible();

  const tokens = await resolveTokens(page, ['--accent-strong', '--paper']);
  const scopes = ['bill-scope-own', 'bill-scope-table', 'bill-scope-custom'] as const;

  for (const active of scopes) {
    await page.getByTestId(active).check();
    for (const candidate of scopes) {
      const radio = page.getByTestId(candidate);
      if (candidate === active) await expect(radio).toBeChecked();
      else await expect(radio).not.toBeChecked();
      const borderColor = await radio.evaluate((el) => {
        const label = el.closest('label');
        return label ? getComputedStyle(label).borderTopColor : '';
      });
      if (candidate === active) expect(borderColor).toBe(tokens['--accent-strong']);
      else expect(borderColor).not.toBe(tokens['--accent-strong']);
    }
  }

  await page.getByTestId('bill-split-toggle').click();
  await expect(page.getByTestId('bill-split-people')).toBeVisible();
  const inputMetrics = await page
    .locator('[data-testid="bill-panel"] input:not([type="radio"]):not([type="checkbox"])')
    .evaluateAll((inputs) =>
      inputs.map((el) => ({
        testId: el.getAttribute('data-testid') ?? '',
        height: el.getBoundingClientRect().height,
        fontSize: Number.parseFloat(getComputedStyle(el).fontSize),
      })),
    );
  expect(inputMetrics.length).toBeGreaterThanOrEqual(4);
  for (const m of inputMetrics) {
    expect(m.height, `${m.testId} height`).toBeGreaterThanOrEqual(44);
    expect(m.fontSize, `${m.testId} fontSize`).toBeGreaterThanOrEqual(16);
  }

  const payBtn = page.getByTestId('bill-pay-submit');
  const payStyle = await payBtn.evaluate((el) => {
    const cs = getComputedStyle(el);
    return { bg: cs.backgroundColor, color: cs.color };
  });
  expect(payStyle.bg).toBe(tokens['--accent-strong']);
  expect(payStyle.color).toBe(tokens['--paper']);
});

test('T5: ödeme dönüş sayfası her durumda tek h1, gölgesiz ve 320px taşmasızdır', async ({
  page,
}) => {
  await placeSalonOrder(page);
  const qrToken = token('salon-12');
  const slotKey = slot('salon-12');

  for (const status of ['CAPTURED', 'FAILED', 'EXPIRED', 'PENDING'] as const) {
    await page.unroute(`**/api/v1/pay/${RETURN_CODE}`);
    await page.route(`**/api/v1/pay/${RETURN_CODE}`, (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          id: 'pay-1',
          version: 1,
          state: status,
          amountMinor: 18000,
          currency: 'TRY',
          expiresAt: new Date(Date.now() + 600_000).toISOString(),
        }),
      }),
    );

    await page.addInitScript(
      ({ code, entry }) => {
        sessionStorage.setItem('qr:pay-return:v1:' + code, JSON.stringify(entry));
      },
      {
        code: RETURN_CODE,
        entry: {
          qrToken,
          slot: slotKey,
          expiresAt: Date.now() + 600_000,
          prepaidRoundId: null,
        },
      },
    );

    await page.setViewportSize({ width: 320, height: 680 });
    await page.goto(`/odeme/${RETURN_CODE}`);
    const section = page.getByTestId('pay-return-page').locator('section');
    await expect(section).toHaveAttribute('data-payment-state', status);
    await page.evaluate(() => document.fonts.ready);

    const h1 = page.locator('h1');
    await expect(h1).toHaveCount(1);
    const fontFamily = await h1.evaluate((el) => getComputedStyle(el).fontFamily);
    expect(fontFamily.replace(/^['"]/, '')).toMatch(/^Barlow Condensed/i);

    const shadows = await page.evaluate(() =>
      [...document.querySelectorAll('*')]
        .filter((el) => getComputedStyle(el).boxShadow !== 'none')
        .map((el) => el.tagName + ':' + getComputedStyle(el).boxShadow),
    );
    expect(shadows).toEqual([]);

    const primaryLink = page.getByTestId('pay-return-back-to-menu');
    await expect(primaryLink).toBeVisible();
    const linkBox = await primaryLink.boundingBox();
    expect(linkBox).not.toBeNull();
    expect(linkBox!.height).toBeGreaterThanOrEqual(44);

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(1);
  }
});

test('T6: durum sayfaları tek h1 içerir ve sola yaslı sütunda gösterilir', async ({ page }) => {
  for (const path of ['/', '/q/invalid', at('salon-12') + '/yok']) {
    await page.goto(path);
    const h1 = page.locator('h1');
    await expect(h1).toHaveCount(1);
    const alignment = await h1.evaluate((el) => {
      const main = el.closest('main');
      const mainStyle = main ? getComputedStyle(main) : null;
      return {
        textAlign: getComputedStyle(el).textAlign,
        h1Left: el.getBoundingClientRect().left,
        mainLeft: main ? main.getBoundingClientRect().left : 0,
        paddingLeft: mainStyle ? Number.parseFloat(mainStyle.paddingLeft) : 0,
      };
    });
    expect(['start', 'left']).toContain(alignment.textAlign);
    expect(
      Math.abs(alignment.h1Left - (alignment.mainLeft + alignment.paddingLeft)),
    ).toBeLessThanOrEqual(1);
  }
});

test('T7: azaltılmış harekette siparişler ve hesap panelleri çalışan animasyon başlatmaz', async ({
  page,
}) => {
  const { id } = await placeSalonOrder(page);
  await mockOnlineBill(page, id);
  await page.reload();
  await expect(page.getByTestId('orders-pill')).toBeVisible();
  await expect(page.getByTestId('pay-bill-btn')).toBeVisible();

  const runningAnimations = () =>
    page.evaluate(
      () =>
        new Promise<number>((resolve) =>
          requestAnimationFrame(() =>
            requestAnimationFrame(() =>
              resolve(document.getAnimations().filter((a) => a.playState === 'running').length),
            ),
          ),
        ),
    );

  await page.getByTestId('orders-pill').click();
  await expect(page.getByTestId('guest-orders-panel')).toBeVisible();
  expect(await runningAnimations()).toBe(0);
  await page.getByTestId('close-sheet').click();

  await page.getByTestId('pay-bill-btn').click();
  await expect(page.getByTestId('bill-panel')).toBeVisible();
  expect(await runningAnimations()).toBe(0);
});
