import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { switchLanguage } from './language';
import { at } from './points';

// Range rectangles measure rendered text, including wrapped flex labels without their own element.
// Each rail button is checked in its own coordinate space. The rail is supposed to scroll.
async function checkText(page: Page, selector: string, stage: string) {
  const issues = await page.locator(selector).evaluateAll(async (groups) => {
    await document.fonts.ready;
    const errors = new Set<string>();
    const tolerance = 2;
    for (const group of groups) {
      const fragments: { text: string; rect: DOMRect; node: Node }[] = [];
      const walker = document.createTreeWalker(group, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const text = node.textContent?.trim();
        const parent = node.parentElement;
        if (!text || !parent || parent.closest('svg,textarea,[aria-hidden=true]')) continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        for (const rect of range.getClientRects()) {
          if (rect.width < 1 || rect.height < 1) continue;
          let checkY = true;
          for (let el: Element | null = parent; el; el = el.parentElement) {
            const style = getComputedStyle(el);
            const box = el.getBoundingClientRect();
            const clipX = ['clip', 'hidden'].includes(style.overflowX);
            const clipY = ['clip', 'hidden'].includes(style.overflowY);
            const control = el.matches('button, label, article, dialog');
            if (
              style.display !== 'inline' &&
              (control || clipX || el === group) &&
              (rect.left < box.left - tolerance || rect.right > box.right + tolerance)
            ) {
              errors.add(text + ' · horizontal overflow in ' + el.tagName);
            }
            if (['auto', 'scroll'].includes(style.overflowY)) checkY = false;
            if (
              checkY &&
              (clipY || control) &&
              (rect.top < box.top - tolerance || rect.bottom > box.bottom + tolerance)
            ) {
              errors.add(text + ' · vertical overflow in ' + el.tagName);
            }
            if (el === group) break;
          }
          const scroller = parent.closest('[data-scroll]');
          for (const previous of fragments) {
            if (
              previous.node === node ||
              previous.node.parentElement?.closest('[data-scroll]') !== scroller
            )
              continue;
            const other = previous.rect;
            const dx = Math.min(rect.right, other.right) - Math.max(rect.left, other.left);
            const dy = Math.min(rect.bottom, other.bottom) - Math.max(rect.top, other.top);
            if (dx > tolerance && dy > Math.min(rect.height, other.height) * 0.3) {
              errors.add(previous.text + ' × ' + text);
            }
          }
          fragments.push({ text, rect, node });
        }
      }
    }
    if (!groups.length) errors.add('Missing text groups');
    return [...errors].slice(0, 10);
  });
  expect.soft(issues, stage).toEqual([]);
}

for (const lang of ['tr', 'en']) {
  test(
    'Ürün, kategori ve ödeme yazıları kesilmez veya çakışmaz · ' + lang,
    async ({ context }, info) => {
      const widths = info.project.name === 'mobile' ? [320, 360, 390] : [768, 1440];
      for (const width of widths) {
        const page = await context.newPage();
        await page.setViewportSize({ width, height: width < 768 ? 680 : 900 });
        await page.goto(at('oda-204'));
        const product = page.getByTestId('product-karisik-tost-tabagi-fincan-cay');
        await expect(product).toBeVisible();
        if (lang === 'en' && (await page.locator('html').getAttribute('lang')) !== 'en') {
          await switchLanguage(page);
        }
        await expect(page.locator('html')).toHaveAttribute('lang', lang);
        const verify = (tag: string, roots = 'dialog[open]') =>
          checkText(page, roots, width + 'px · ' + tag);
        await verify('menu', 'header, h1, main h2, article, nav button[aria-pressed]');
        const clipped = await page.locator('nav button[aria-pressed]').evaluateAll((buttons) =>
          buttons
            .filter((button) => {
              const r = button.getBoundingClientRect();
              const rail = button.parentElement!.getBoundingClientRect();
              const visible = Math.min(r.right, rail.right) - Math.max(r.left, rail.left);
              return visible > 1 && visible < r.width - 1;
            })
            .map((button) => button.textContent),
        );
        expect(clipped).toEqual([]);
        await page.getByTestId('category-index').click();
        await expect(page.getByTestId('category-soguk-kahveler')).toBeVisible();
        await verify('categories');
        await page.keyboard.press('Escape');
        await product.click();
        await expect(page.getByTestId('add-item')).toBeVisible();
        await verify('detail');
        await page.getByTestId('add-item').click();
        const toast = page.getByTestId('added-item');
        await expect(toast.locator('strong')).toBeVisible();
        await verify('undo', '[data-testid="added-item"], [data-testid="view-cart"]');
        await page.getByTestId('view-cart').click();
        const room = page.getByTestId('payment-ROOM_CHARGE');
        await expect(room).toBeVisible();
        await verify('checkout');
        await room.click();
        const notice = page.getByRole('dialog').getByText(/^Demo (siparişi|only|order)/);
        await expect(notice).toBeInViewport({ ratio: 1 });
        await expect(page.getByTestId('submit-order')).toBeInViewport({ ratio: 1 });
        await expect(page.getByRole('dialog').getByRole('heading')).toBeInViewport({ ratio: 1 });
        await verify('selected payment');
        await page.close();
      }
    },
  );
}
