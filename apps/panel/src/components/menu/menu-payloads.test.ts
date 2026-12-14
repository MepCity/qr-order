import { describe, expect, it } from 'vitest';
import {
  buildOptionChoicePayload,
  buildOptionGroupPayload,
  buildOverridePayload,
  buildProductPayload,
  diffMenuItem,
  diffOptionChoice,
  diffProduct,
} from './menu-payloads';

describe('menu payload builders and conflict diffs', () => {
  it('builds trimmed product payloads and maps empty descriptions to null', () => {
    expect(
      buildProductPayload({
        name: { tr: '  Latte  ', en: '   ' },
        description: { tr: '   ' },
        taxRateBp: '1000',
        station: ' BAR ',
      }),
    ).toEqual({
      name: { tr: 'Latte' },
      description: null,
      taxRateBp: 1000,
      station: 'BAR',
    });

    expect(
      buildProductPayload({
        name: { tr: 'Çay' },
        description: { tr: 'Taze demlenmiş' },
        taxRateBp: 'abc',
        station: 'BAR',
      }).taxRateBp,
    ).toBe(-1);
  });

  it('builds option group, choice, and override payloads with exact integer minor units', () => {
    expect(buildOptionGroupPayload({ name: { tr: 'Süt' }, min: '0', max: '1' })).toEqual({
      name: { tr: 'Süt' },
      min: 0,
      max: 1,
    });

    expect(
      buildOptionChoicePayload(
        { name: { tr: 'Yulaf' }, deltaMajor: '15.50', productId: '', available: true },
        'TRY',
      ),
    ).toEqual({
      ok: true,
      payload: { name: { tr: 'Yulaf' }, priceDeltaMinor: 1550, productId: null, available: true },
    });

    expect(
      buildOptionChoicePayload(
        { name: { tr: 'Bad' }, deltaMajor: '-1', productId: '', available: true },
        'TRY',
      ),
    ).toEqual({ ok: false, reason: 'NEGATIVE' });

    expect(buildOverridePayload('', 'false', 'TRY')).toEqual({
      ok: true,
      payload: { priceDeltaMinor: null, available: false },
    });
    expect(buildOverridePayload('20', 'default', 'TRY')).toEqual({
      ok: true,
      payload: { priceDeltaMinor: 2000, available: null },
    });
  });

  it('computes 412 conflict diffs for products, choices, and menu items', () => {
    expect(
      diffProduct(
        { name: { tr: 'A' }, description: null, taxRateBp: 1000, station: 'BAR' },
        {
          id: 'p1',
          name: { tr: 'B' },
          description: null,
          taxRateBp: 1000,
          station: 'KITCHEN',
          version: 2,
          createdAt: '',
          updatedAt: '',
          archivedAt: null,
        },
      ),
    ).toEqual([
      { field: 'name', local: '{"tr":"A"}', remote: '{"tr":"B"}' },
      { field: 'station', local: 'BAR', remote: 'KITCHEN' },
    ]);

    expect(
      diffOptionChoice(
        { name: { tr: 'A' }, priceDeltaMinor: 500, productId: null, available: true },
        {
          groupId: 'g1',
          id: 'c1',
          name: { tr: 'A' },
          position: 0,
          priceDeltaMinor: 700,
          productId: null,
          available: true,
          version: 2,
          createdAt: '',
          updatedAt: '',
          archivedAt: null,
        },
      ),
    ).toEqual([{ field: 'priceDeltaMinor', local: '500', remote: '700' }]);

    expect(
      diffMenuItem(
        { priceMinor: 10000, available: true, sectionId: 's1' },
        {
          menuId: 'm1',
          productId: 'p1',
          sectionId: 's1',
          position: 0,
          priceMinor: 12000,
          available: false,
          version: 2,
          createdAt: '',
          updatedAt: '',
          archivedAt: null,
        },
      ),
    ).toEqual([
      { field: 'priceMinor', local: '10000', remote: '12000' },
      { field: 'available', local: 'true', remote: 'false' },
    ]);
  });
});
