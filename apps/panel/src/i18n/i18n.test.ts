import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createPanelI18n, languageName } from './index';
import { formatMoney } from './format';
import { panelLocaleCookie, storedPanelLocale } from './locale';
import {
  CATALOGS,
  guessUi,
  placeholders,
  resolveUi,
  translate,
  type Message,
  type MessageKey,
} from './messages';
import { tr } from './tr';

const texts = (message: Message) =>
  typeof message === 'string' ? [message] : Object.values(message);

describe('panel catalogs', () => {
  const keys = Object.keys(tr).sort();

  it('have identical keys, identical placeholders, and no empty strings', () => {
    expect(Object.keys(CATALOGS).sort()).toEqual(['en', 'tr']);
    for (const [locale, catalog] of Object.entries(CATALOGS)) {
      expect(Object.keys(catalog).sort(), locale).toEqual(keys);
      for (const key of keys as MessageKey[]) {
        const message = catalog[key];
        for (const text of texts(message)) expect(text.trim(), locale + ' ' + key).not.toBe('');
        expect(placeholders(message), locale + ' ' + key).toEqual(placeholders(tr[key]));
        if (typeof message !== 'string') expect(message.other, key).toBeTruthy();
      }
    }
  });

  it('use only plural forms supported by the catalog language', () => {
    for (const [locale, catalog] of Object.entries(CATALOGS)) {
      const forms: string[] = new Intl.PluralRules(locale).resolvedOptions().pluralCategories;
      for (const [key, message] of Object.entries(catalog))
        if (typeof message !== 'string')
          for (const form of Object.keys(message))
            expect(forms, locale + ' ' + key).toContain(form);
    }
  });

  it('resolves UI locale, cookies, money, and language names', () => {
    expect(resolveUi('tr-TR')).toBe('tr');
    expect(resolveUi('en-GB')).toBe('en');
    expect(resolveUi('de')).toBe('tr');
    expect(guessUi({ stored: 'en', browser: ['tr'] })).toBe('en');
    expect(guessUi({ browser: ['en-US'] })).toBe('en');
    expect(storedPanelLocale('qr-panel-locale=en')).toBe('en');
    expect(panelLocaleCookie('en', false)).toContain('qr-panel-locale=en');
    expect(translate('en', 'account.revokedOthers', { count: 1 })).toBe('Revoked 1 other session.');
    expect(translate('en', 'account.revokedOthers', { count: 3 })).toBe(
      'Revoked 3 other sessions.',
    );
    expect(formatMoney(22050, 'TRY', 'tr')).toBe('₺220,50');
    expect(createPanelI18n('en').money(1500, 'EUR')).toBe('€15');
    expect(languageName('tr')).toBe('Türkçe');
    expect(languageName('en')).toBe('English');
  });
});

describe('panel source i18n hygiene', () => {
  const srcDir = join(__dirname, '..');
  const walk = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) return walk(path);
      return /\.(ts|tsx)$/.test(entry.name) && !/\.test\.ts$/.test(entry.name) ? [path] : [];
    });
  const sources = walk(srcDir).map((path) => ({
    path: relative(srcDir, path),
    text: readFileSync(path, 'utf8'),
  }));
  const outsideI18n = (path: string) => !path.startsWith('i18n/');

  const banned: [RegExp, string, (path: string) => boolean][] = [
    [/\b(lang|locale|language|ui)\s*[!=]==?\s*['"][a-z]{2}/, 'language comparison', outsideI18n],
    [/['"](tr|en)['"]\s*\?/, 'language ternary', outsideI18n],
    [/\bt\(\s*'[^']*'\s*,\s*'/, 'two-language t()', outsideI18n],
    [
      /\{\s*['"]?[a-z]{2}(-[A-Z]{2})?['"]?\s*:\s*['"`][^{}]*\}\s*\[/,
      'lookup keyed by language',
      outsideI18n,
    ],
    [/\.startsWith\(\s*['"][a-z]{2}['"-]/, 'language prefix check', outsideI18n],
    [/[₺€£]|\bTL\b/, 'currency sign', outsideI18n],
    [/['"`][^'"`\n]*(\$\s?\d|\d\s?\$)[^'"`\n]*['"`]/, 'dollar amount', outsideI18n],
    [/new\s+Intl\.NumberFormat\(/, 'number format outside src/i18n', outsideI18n],
    [/\bnameEn\b/, 'second-language name field', () => true],
  ];

  it('has no inline bilingual text, hand-made money format, or second-language name fields', () => {
    const found = sources.flatMap(({ path, text }) =>
      banned
        .filter(([pattern, , applies]) => applies(path) && pattern.test(text))
        .map(([, what]) => path + ': ' + what),
    );
    expect(found).toEqual([]);
  });
});
