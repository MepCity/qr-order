import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createI18n, languageName, pickLabel } from '.';
import { formatMoney, minorDigits } from './format';
import {
  localeCookie,
  matchLocale,
  negotiateLocale,
  parseAcceptLanguage,
  preferenceList,
  storedLocale,
} from './locale';
import {
  CATALOGS,
  guessUi,
  placeholders,
  resolveUi,
  translate,
  translateParts,
  type Message,
  type MessageKey,
} from './messages';
import { ApiError } from '../components/cart';
import { classifyFailure } from '../components/submission';
import { en } from './en';
import { tr } from './tr';

const texts = (message: Message) =>
  typeof message === 'string' ? [message] : Object.values(message);

describe('catalogs', () => {
  const keys = Object.keys(tr).sort();

  it('have the same keys, the same placeholders and no empty text', () => {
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

  it('use only plural forms their language has; `other` covers the rest', () => {
    for (const [locale, catalog] of Object.entries(CATALOGS)) {
      const forms: string[] = new Intl.PluralRules(locale).resolvedOptions().pluralCategories;
      for (const [key, message] of Object.entries(catalog))
        if (typeof message !== 'string')
          for (const form of Object.keys(message))
            expect(forms, locale + ' ' + key).toContain(form);
    }
  });
});

describe('translateParts', () => {
  it("puts elements where the placeholders are, in the language's word order", () => {
    const group = { el: 'group' };
    const choice = { el: 'choice' };
    expect(translateParts('en', 'options.lineWithDelta', { group, choice, price: '€5' })).toEqual([
      group,
      ': ',
      choice,
      ' (+',
      '€5',
      ')',
    ]);
    expect(translateParts('tr', 'product.quickAdd', { name: group })).toEqual([
      group,
      ' sepete ekle',
    ]);
    expect(translateParts('en', 'product.quickAdd', { name: group })).toEqual([
      'Add ',
      group,
      ' to bag',
    ]);
    expect(translateParts('en', 'menu.results', { count: 1 })).toEqual(['1', ' result']);
  });
});

describe('translate', () => {
  it('replaces parameters and formats numbers for the language', () => {
    expect(translate('tr', 'product.quickAdd', { name: 'Latte' })).toBe('Latte sepete ekle');
    expect(translate('en', 'product.quickAdd', { name: 'Latte' })).toBe('Add Latte to bag');
    expect(translate('en', 'options.requiredRange', { min: 1, max: 3 })).toBe(
      'Required, at least 1, up to 3',
    );
    expect(translate('tr', 'menu.results', { count: 1234 })).toBe('1.234 sonuç');
    expect(translate('en', 'menu.results', { count: 1234 })).toBe('1,234 results');
    // A missing parameter stays visible instead of turning into "undefined".
    expect(translate('en', 'product.quickAdd')).toBe('Add {name} to bag');
  });

  it('chooses plural forms with Intl.PluralRules', () => {
    expect(translate('en', 'menu.categoryCount', { count: 1 })).toBe('1 item');
    expect(translate('en', 'menu.categoryCount', { count: 0 })).toBe('0 items');
    expect(translate('en', 'menu.categoryCount', { count: 2 })).toBe('2 items');
    expect(translate('tr', 'menu.categoryCount', { count: 1 })).toBe('1 ürün');
    expect(translate('tr', 'menu.categoryCount', { count: 5 })).toBe('5 ürün');
    expect(translate('en', 'menu.results', { count: 1 })).toBe('1 result');
  });

  it('falls back to English for an unknown catalog', () => {
    expect(translate('xx', 'bag.title')).toBe(en['bag.title']);
  });
});

describe('server error codes', () => {
  it('map to a catalog message, unknown codes and statuses included', () => {
    const errors = [
      new ApiError(409, 'PRICE_CHANGED'),
      new ApiError(409, 'POLICY_CHANGED'),
      new ApiError(422, 'TOTAL_LIMIT'),
      new ApiError(401, 'SESSION_INVALID'),
      new ApiError(429, 'RATE_LIMITED'),
      // Codes this client has never heard of still get a message.
      new ApiError(409, 'SOMETHING_NEW'),
      new ApiError(422, 'ANOTHER_RULE'),
      new ApiError(418, 'TEAPOT'),
      new ApiError(500, 'INTERNAL'),
      new TypeError('Failed to fetch'),
    ];
    for (const error of errors)
      for (const sent of [false, true]) {
        const { problem } = classifyFailure(error, { retrying: false, sent });
        for (const ui of Object.keys(CATALOGS)) {
          const text = translate(ui, `problem.${problem}`);
          expect(text, ui + ' ' + problem).toBe(CATALOGS[ui]?.[`problem.${problem}`]);
          expect(text).not.toMatch(/^problem\./);
        }
      }
    expect(classifyFailure(new ApiError(418, 'TEAPOT'), { retrying: false, sent: false })).toEqual({
      problem: 'offline',
      dropPending: false,
      dropToken: false,
    });
  });
});

describe('interface catalog for a content locale', () => {
  it('uses the exact tag, then the primary language, then English', () => {
    expect(resolveUi('tr')).toBe('tr');
    expect(resolveUi('tr-CY')).toBe('tr');
    expect(resolveUi('en-GB')).toBe('en');
    expect(resolveUi('de')).toBe('en');
    expect(resolveUi('ar-SA')).toBe('en');
  });

  it('keeps the content locale and the interface catalog apart', () => {
    expect([createI18n('tr', 'TRY').locale, createI18n('tr', 'TRY').ui]).toEqual(['tr', 'tr']);
    expect(createI18n('en-gb', 'GBP').locale).toBe('en-GB');
    expect(createI18n('en-GB', 'GBP').ui).toBe('en');
    const german = createI18n('de', 'EUR');
    expect([german.locale, german.ui]).toEqual(['de', 'en']);
    expect(german.t('bag.title')).toBe('My bag');
  });

  it('guesses the interface language from the stored choice, then the browser', () => {
    expect(guessUi({ browser: ['de-DE', 'en-US'] })).toBe('en');
    expect(guessUi({ stored: 'tr', browser: ['en-US'] })).toBe('tr');
    expect(guessUi({ browser: ['fr'] })).toBe('en');
    expect(guessUi({ browser: [] })).toBe('en');
  });
});

describe('locale negotiation', () => {
  const branch = { available: ['tr', 'en'], fallback: 'tr' };

  it('prefers the stored explicit choice over the browser languages', () => {
    const preferences = preferenceList({ stored: 'tr', browser: ['en-US', 'en'] });
    expect(negotiateLocale({ ...branch, preferences })).toBe('tr');
  });

  it('matches browser languages with region variants', () => {
    expect(negotiateLocale({ ...branch, preferences: ['en-GB', 'tr'] })).toBe('en');
    expect(negotiateLocale({ ...branch, preferences: ['EN-us'] })).toBe('en');
    expect(
      negotiateLocale({ available: ['tr', 'en-GB'], fallback: 'tr', preferences: ['en-US'] }),
    ).toBe('en-GB');
    expect(matchLocale('pt-BR', ['pt-PT', 'pt-BR'])).toBe('pt-BR');
  });

  it('skips languages the branch does not offer and falls back to its default', () => {
    expect(negotiateLocale({ ...branch, preferences: ['de-DE', 'de', 'en'] })).toBe('en');
    expect(negotiateLocale({ ...branch, preferences: ['de-DE', 'fr'] })).toBe('tr');
    expect(negotiateLocale({ ...branch, preferences: [] })).toBe('tr');
    expect(negotiateLocale({ ...branch, preferences: [undefined, '', null] })).toBe('tr');
    // A stored choice from another venue that this branch lacks gives way to the browser.
    expect(negotiateLocale({ ...branch, preferences: ['ar', 'en-US'] })).toBe('en');
  });

  it('parses Accept-Language by quality, as the API does', () => {
    expect(parseAcceptLanguage('de-DE,de;q=0.9,en;q=0.8,tr;q=0.95')).toEqual([
      'de-DE',
      'tr',
      'de',
      'en',
    ]);
    expect(parseAcceptLanguage('*, en;q=0, fr;q=abc, tr')).toEqual(['tr']);
    expect(parseAcceptLanguage(undefined)).toEqual([]);
  });

  it('reads and writes the stored choice cookie', () => {
    expect(storedLocale('a=1; qr-locale=en-GB; b=2')).toBe('en-GB');
    expect(storedLocale('qr-locale=%3Cx%3E')).toBeUndefined();
    expect(storedLocale('qr-locale=%E0')).toBeUndefined();
    expect(storedLocale(undefined)).toBeUndefined();
    expect(localeCookie('en', true)).toBe(
      'qr-locale=en; Path=/; Max-Age=31536000; SameSite=Lax; Secure',
    );
    expect(localeCookie('tr', false)).not.toContain('Secure');
  });
});

describe('money', () => {
  // Intl separates some currency signs with a no-break space; compare with plain spaces.
  const plain = (text: string) => text.replace(/[\u00a0\u202f]/g, ' ');

  it('formats TRY, EUR and a zero-decimal currency for tr and en', () => {
    expect(formatMoney(23000, 'TRY', 'tr')).toBe('₺230');
    expect(formatMoney(23050, 'TRY', 'tr')).toBe('₺230,50');
    expect(formatMoney(123456789, 'TRY', 'tr')).toBe('₺1.234.567,89');
    expect(formatMoney(23000, 'TRY', 'en')).toBe('₺230');
    expect(formatMoney(23050, 'TRY', 'en')).toBe('₺230.50');
    expect(formatMoney(150050, 'EUR', 'en')).toBe('€1,500.50');
    expect(formatMoney(150050, 'EUR', 'tr')).toBe('€1.500,50');
    expect(plain(formatMoney(150050, 'EUR', 'de'))).toBe('1.500,50 €');
    expect(minorDigits('JPY')).toBe(0);
    expect(formatMoney(1500, 'JPY', 'en')).toBe('¥1,500');
    expect(formatMoney(1500, 'JPY', 'tr')).toBe('¥1.500');
    expect(minorDigits('KWD')).toBe(3);
    expect(plain(formatMoney(1500, 'KWD', 'en'))).toBe('KWD 1.500');
  });

  it('formats whole and fractional amounts of one currency from the cache, in any order', () => {
    for (const _ of [1, 2]) {
      expect(formatMoney(23050, 'TRY', 'tr')).toBe('₺230,50');
      expect(formatMoney(23000, 'TRY', 'tr')).toBe('₺230');
      expect(formatMoney(23005, 'TRY', 'tr')).toBe('₺230,05');
      expect(formatMoney(0, 'TRY', 'tr')).toBe('₺0');
    }
  });

  it('keeps sign and amount together and survives an unusable code', () => {
    expect(formatMoney(150050, 'EUR', 'de')).toMatch(/^1\.500,50[\u00a0\u202f]€$/);
    // A well-formed code Intl does not know is written as the code itself.
    expect(plain(formatMoney(1000, 'ZZZ', 'en'))).toBe('ZZZ 10');
    expect(formatMoney(1000, 'nope', 'en')).toBe('10\u00a0nope');
  });

  it('uses the menu currency by default and another when asked', () => {
    const i18n = createI18n('en', 'EUR');
    expect(i18n.money(500)).toBe('€5');
    expect(i18n.money(500, 'TRY')).toBe('₺5');
  });
});

describe('labels and language names', () => {
  it('picks brand copy in the content language, then English, then any entry', () => {
    const label = { tr: 'Kahve molası', en: 'Coffee break' };
    expect(pickLabel(label, 'tr')).toEqual({ text: 'Kahve molası', lang: 'tr' });
    expect(pickLabel(label, 'en-GB')).toEqual({ text: 'Coffee break', lang: 'en' });
    // German content, English brand copy: the copy says which language it is in.
    expect(pickLabel(label, 'de')).toEqual({ text: 'Coffee break', lang: 'en' });
    expect(pickLabel({ tr: 'Yalnız Türkçe' }, 'de')).toEqual({ text: 'Yalnız Türkçe', lang: 'tr' });
    expect(pickLabel({}, 'tr')).toEqual({ text: '', lang: undefined });
  });

  it('names each language in itself', () => {
    expect(languageName('tr')).toBe('Türkçe');
    expect(languageName('en')).toBe('English');
    expect(languageName('de')).toBe('Deutsch');
    expect(languageName('en-GB')).toBe('British English');
  });
});

describe('component source', () => {
  const storefront = join(__dirname, '..');
  const theme = join(__dirname, '../../../../packages/guest-theme/src');
  const files = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) return files(path);
      return /\.(ts|tsx)$/.test(entry.name) && !/\.test\.ts$/.test(entry.name) ? [path] : [];
    });
  const sources = [
    ...files(storefront).map((path) => ({ path: relative(storefront, path), path_: path })),
    ...files(theme).map((path) => ({ path: 'guest-theme/' + relative(theme, path), path_: path })),
  ].map(({ path, path_ }) => ({ path, text: readFileSync(path_, 'utf8') }));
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

  it('finds the files it guards', () => {
    expect(sources.map((s) => s.path)).toEqual(
      expect.arrayContaining([
        'components/Menu.tsx',
        'components/Shopping.tsx',
        'app/layout.tsx',
        'guest-theme/index.ts',
      ]),
    );
  });

  it('catches each pattern it bans', () => {
    const samples = [
      "lang === 'tr'",
      "x = 'en' ? a : b",
      "t('Sepet', 'Bag')",
      "{ tr: 'Menü', en: 'Menu' }[lang]",
      "locale.startsWith('tr')",
      "'120 ₺'",
      "'$12'",
      'new Intl.NumberFormat(locale)',
      'entry.nameEn',
    ];
    samples.forEach((sample, i) => expect(banned[i]?.[0].test(sample), sample).toBe(true));
  });

  it('has no inline bilingual text, hand-made money format or second-language name field', () => {
    const found = sources.flatMap(({ path, text }) =>
      banned
        .filter(([pattern, , applies]) => applies(path) && pattern.test(text))
        .map(([, what]) => path + ': ' + what),
    );
    expect(found).toEqual([]);
  });
});
