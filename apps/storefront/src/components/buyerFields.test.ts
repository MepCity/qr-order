import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { createI18n } from '../i18n';
import { BuyerFieldsForm, EMPTY_BUYER_DRAFT, validateBuyerDraft } from './BuyerFieldsForm';
import { GUEST_BUYER_FIELDS } from './guestPayApi';

const render = (locale: string, fields: readonly (typeof GUEST_BUYER_FIELDS)[number][]) =>
  renderToStaticMarkup(
    createElement(BuyerFieldsForm, {
      fields,
      draft: EMPTY_BUYER_DRAFT,
      error: null,
      disabled: false,
      i18n: createI18n(locale, 'TRY'),
      onChange: () => undefined,
    }),
  );

describe('buyer fields form', () => {
  it('knows city and country, as the API does', () => {
    expect(GUEST_BUYER_FIELDS).toEqual([
      'name',
      'surname',
      'email',
      'phone',
      'identityNumber',
      'address',
      'city',
      'country',
    ]);
  });

  it('shows the city and country fields when the account asks for them', () => {
    const tr = render('tr', ['city', 'country']);
    expect(tr).toContain('data-testid="buyer-city"');
    expect(tr).toContain('data-testid="buyer-country"');
    expect(tr).toMatch(/autocomplete="address-level2"/i);
    expect(tr).toContain('Şehir');
    expect(tr).toContain('Ülke');
    const en = render('en', ['city', 'country']);
    expect(en).toContain('City');
    expect(en).toContain('Country');
    expect(en).toMatch(/autocomplete="country-name"/i);
    const without = render('en', ['name']);
    expect(without).not.toContain('buyer-city');
    expect(without).not.toContain('buyer-country');
  });

  it('requires them like any other field', () => {
    const values = { ...EMPTY_BUYER_DRAFT.values, city: 'İstanbul', country: '' };
    expect(validateBuyerDraft(['city', 'country'], { values, consent: true })).toEqual({
      ok: false,
      errorKey: 'buyer.requiredError',
    });
    expect(
      validateBuyerDraft(['city', 'country'], {
        values: { ...values, country: ' Türkiye ' },
        consent: true,
      }),
    ).toEqual({ ok: true, buyer: { city: 'İstanbul', country: 'Türkiye' }, consent: true });
  });
});
