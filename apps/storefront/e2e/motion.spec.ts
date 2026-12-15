import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { at } from './points';

// The config reduces motion globally; these tests need the animated paths to actually run.
test.use({ reducedMotion: 'no-preference' });

const nextFrames = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );

test('Hareket serbestken vitrin görseli kaydırmayla dönüşür', async ({ page }) => {
  await page.goto(at('salon-12'));
  await page.evaluate(() => window.scrollTo(0, 200));
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
  await nextFrames(page);
  const image = page.locator('[data-testid="showcase"] img');
  await expect.poll(() => image.evaluate((el) => getComputedStyle(el).transform)).not.toBe('none');
});

test('Hareket serbestken kategori sekmesine tıklamak bölüme kaydırır ve sekmeyi etkin yapar', async ({
  page,
}) => {
  await page.goto(at('salon-12'));
  const section = page.locator('section[data-category-id]').nth(3);
  const id = await section.getAttribute('data-category-id');
  expect(id).toBeTruthy();
  const tab = page.locator(`nav button[data-tab-id="${id}"]`);
  await tab.click();
  await expect(tab).toHaveAttribute('aria-current', 'true');
  await expect
    .poll(async () => {
      const box = await section.boundingBox();
      const height = page.viewportSize()?.height ?? 0;
      return box !== null && box.y >= 0 && box.y < height;
    })
    .toBe(true);
});

test('Hareket serbestken son ürün azaltılınca sepet çubuğu kayarak çıkar ve sonra kalkar', async ({
  page,
}) => {
  await page.goto(at('salon-12'));
  const bar = page.getByTestId('view-cart');
  await page.getByTestId('quick-add-espresso').click();
  await expect(bar).toHaveCount(1);
  await page.getByTestId('quick-remove-espresso').click();
  // The slide-out is still running right after the click.
  await expect(bar).toHaveCount(1);
  await expect(bar).toHaveCount(0);
});
