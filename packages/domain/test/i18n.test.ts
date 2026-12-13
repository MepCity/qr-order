import { describe, expect, it } from 'vitest';
import {
  canonicalJson,
  canonicalTag,
  firstOffered,
  isLocale,
  isLocalizedText,
  localize,
  matchLocale,
  missingLocales,
  negotiateLocale,
  parseAcceptLanguage,
  settingsVersionInput,
} from '../src/index.js';

describe('localized text', () => {
  it('accepts non-empty objects of locale to non-blank text', () => {
    expect(isLocalizedText({ tr: 'Çay', en: 'Tea' })).toBe(true);
    expect(isLocalizedText({ 'en-GB': 'Tea' })).toBe(true);
    for (const value of [{}, null, [], 'Çay', { tr: '' }, { tr: '  ' }, { TR: 'Çay' }, { tr: 1 }])
      expect(isLocalizedText(value)).toBe(false);
    expect(isLocale('tr') && isLocale('pt-BR')).toBe(true);
    expect(isLocale('tr_TR') || isLocale('english') || isLocale('')).toBe(false);
  });

  it('falls back to the branch default, then to any text', () => {
    const name = { tr: 'Çay', en: 'Tea' };
    expect(localize(name, 'en', 'tr')).toBe('Tea');
    expect(localize(name, 'de', 'tr')).toBe('Çay');
    expect(localize({ tr: 'Çay' }, 'en', 'tr')).toBe('Çay');
    expect(localize({ de: 'Tee', en: 'Tea' }, 'fr', 'tr')).toBe('Tee');
    expect(missingLocales(name, ['tr', 'de'])).toEqual(['de']);
  });
});

describe('locale negotiation', () => {
  const offered = { available: ['tr', 'en'], fallback: 'tr' };

  it('prefers an offered explicit choice, then Accept-Language, then the default', () => {
    expect(negotiateLocale({ ...offered, requested: 'en' })).toBe('en');
    expect(negotiateLocale({ ...offered, requested: 'de', acceptLanguage: 'en' })).toBe('en');
    expect(negotiateLocale({ ...offered, acceptLanguage: 'en-GB,en;q=0.9,tr;q=0.8' })).toBe('en');
    expect(negotiateLocale({ ...offered, acceptLanguage: 'de-DE, fr;q=0.5' })).toBe('tr');
    expect(negotiateLocale({ ...offered, acceptLanguage: 'tr;q=0.2, en;q=0.9' })).toBe('en');
    expect(negotiateLocale(offered)).toBe('tr');
  });

  it('maps regional preferences onto offered variants', () => {
    expect(
      negotiateLocale({ available: ['tr', 'en-GB'], fallback: 'tr', acceptLanguage: 'en-US' }),
    ).toBe('en-GB');
    expect(negotiateLocale({ available: ['tr', 'en'], fallback: 'tr', requested: 'EN-us' })).toBe(
      'en',
    );
  });

  it('ignores malformed and zero-weight entries', () => {
    expect(parseAcceptLanguage('en;q=0, *, x y, tr;q=0.5, de;q=2, fr')).toEqual(['fr', 'tr']);
    expect(parseAcceptLanguage(undefined)).toEqual([]);
  });
});

describe('canonical JSON and settings version input', () => {
  it('does not depend on key order or undefined members', () => {
    expect(canonicalJson({ b: 1, a: { d: [1, { y: 2, x: 1 }], c: null }, e: undefined })).toBe(
      '{"a":{"c":null,"d":[1,{"x":1,"y":2}]},"b":1}',
    );
  });

  it('changes with any document, its node or the capabilities, not with their order', () => {
    const tenant = {
      level: 'TENANT',
      scopeId: 't',
      document: { payment: { methods: ['ONLINE'] } },
    } as const;
    const base = settingsVersionInput([tenant], ['ONLINE', 'PAY_LATER']);
    expect(settingsVersionInput([tenant], ['PAY_LATER', 'ONLINE', 'ONLINE'])).toBe(base);
    expect(settingsVersionInput([tenant], ['ONLINE'])).not.toBe(base);
    expect(
      settingsVersionInput(
        [{ ...tenant, document: { payment: { methods: ['ONLINE'] }, visit: {} } }],
        ['ONLINE', 'PAY_LATER'],
      ),
    ).not.toBe(base);
    expect(settingsVersionInput([{ ...tenant, scopeId: 'u' }], ['ONLINE', 'PAY_LATER'])).not.toBe(
      base,
    );
    expect(
      settingsVersionInput(
        [tenant, { level: 'AREA', scopeId: 'a', document: {} }],
        ['ONLINE', 'PAY_LATER'],
      ),
    ).not.toBe(base);
  });
});

describe('locale matching shared with the storefront', () => {
  it('matches exact tag, then primary language, then a regional variant', () => {
    expect(canonicalTag('EN-gb')).toBe('en-GB');
    expect(matchLocale('en-gb', ['tr', 'en-GB'])).toBe('en-GB');
    expect(matchLocale('en-US', ['tr', 'en'])).toBe('en');
    expect(matchLocale('en', ['tr', 'en-GB'])).toBe('en-GB');
    expect(matchLocale('de', ['tr', 'en'])).toBeUndefined();
  });

  it('takes the first preference offered, skipping blanks', () => {
    expect(firstOffered(['tr', 'en'], [undefined, '', 'de', 'en-US', 'tr'])).toBe('en');
    expect(firstOffered(['tr'], ['de', null])).toBeUndefined();
  });

  it('negotiates the explicit request, then the header, through the same matching', () => {
    const available = ['tr', 'en'];
    for (const [requested, acceptLanguage] of [
      ['de', 'en-GB,tr;q=0.5'],
      [undefined, 'de, en;q=0.8'],
      ['', 'en'],
    ] as const)
      expect(negotiateLocale({ available, fallback: 'tr', requested, acceptLanguage })).toBe(
        firstOffered(available, [requested, ...parseAcceptLanguage(acceptLanguage)]),
      );
  });
});
