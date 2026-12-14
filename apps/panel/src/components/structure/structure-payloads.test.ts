import { describe, expect, it } from 'vitest';
import {
  buildBranchPayload,
  diffArea,
  diffBranch,
  diffBrand,
  diffPoint,
  parseLocalesCsv,
} from './structure-payloads';

describe('structure payload and diff helpers', () => {
  it('parses locale CSV cleanly and builds branch payloads', () => {
    expect(parseLocalesCsv(' tr , en, , de ')).toEqual(['tr', 'en', 'de']);
    expect(
      buildBranchPayload({
        name: 'Kadıköy',
        currency: 'TRY',
        timeZone: 'Europe/Istanbul',
        localesText: 'tr, en',
        defaultLocale: ' tr ',
      }),
    ).toEqual({
      name: 'Kadıköy',
      currency: 'TRY',
      timeZone: 'Europe/Istanbul',
      locales: ['tr', 'en'],
      defaultLocale: 'tr',
    });
  });

  it('produces field diffs for 412 conflict banners across structure entities', () => {
    expect(
      diffBrand(
        { name: 'Local', theme: 'luwi' },
        {
          id: '1',
          name: 'Remote',
          theme: 'luwi',
          version: 2,
          createdAt: '',
          updatedAt: '',
          archivedAt: null,
        },
      ),
    ).toEqual([{ field: 'name', local: 'Local', remote: 'Remote' }]);

    expect(
      diffBranch(
        {
          name: 'A',
          currency: 'TRY',
          timeZone: 'Europe/Istanbul',
          locales: ['tr'],
          defaultLocale: 'tr',
        },
        {
          id: '1',
          brandId: 'b',
          name: 'A',
          currency: 'EUR',
          timeZone: 'Europe/Istanbul',
          locales: ['tr'],
          defaultLocale: 'tr',
          version: 2,
          createdAt: '',
          updatedAt: '',
          archivedAt: null,
        },
      ),
    ).toEqual([{ field: 'currency', local: 'TRY', remote: 'EUR' }]);

    expect(
      diffArea(
        { name: 'Bahçe' },
        {
          id: '1',
          branchId: 'b',
          name: 'Teras',
          version: 2,
          createdAt: '',
          updatedAt: '',
          archivedAt: null,
        },
      ),
    ).toEqual([{ field: 'name', local: 'Bahçe', remote: 'Teras' }]);

    expect(
      diffPoint(
        { areaId: null, kind: 'TABLE', label: { tr: 'Masa 1' } },
        {
          id: '1',
          branchId: 'b',
          areaId: 'a1',
          kind: 'TABLE',
          label: { tr: 'Masa 1' },
          version: 2,
          createdAt: '',
          updatedAt: '',
          archivedAt: null,
        },
      ),
    ).toEqual([{ field: 'areaId', local: 'null', remote: 'a1' }]);
  });
});
