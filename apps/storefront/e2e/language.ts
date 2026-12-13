import { expect, type Page } from '@playwright/test';

/**
 * Chooses a language in the switcher (`locale`, or the other of Turkish and English) and waits
 * until the menu in that language is shown: the document language follows the menu.
 */
export async function switchLanguage(page: Page, locale?: string) {
  const select = page.getByTestId('language');
  const target = locale ?? ((await select.inputValue()) === 'tr' ? 'en' : 'tr');
  await select.selectOption(target);
  await expect(page.locator('html')).toHaveAttribute('lang', target);
  await expect(select).toHaveValue(target);
}
