import { describe, expect, it } from 'vitest';
import {
  buildAuditParams,
  diffAuditEntry,
  formatAuditValue,
  localDateTimeToIso,
} from './audit-diff';

describe('audit diff and filter helpers', () => {
  it('formats primitive and nested JSON values readably', () => {
    expect(formatAuditValue(null)).toBe('—');
    expect(formatAuditValue('Latte')).toBe('Latte');
    expect(formatAuditValue(22000)).toBe('22000');
    expect(formatAuditValue(false)).toBe('false');
    expect(formatAuditValue({ tr: 'Latte' })).toBe('{"tr":"Latte"}');
  });

  it('extracts sorted per-field changes for INSERT, UPDATE, and DELETE entries', () => {
    expect(
      diffAuditEntry({
        before: null,
        after: { name: 'Luwi', theme: 'default' },
      }),
    ).toEqual([
      { field: 'name', before: null, after: 'Luwi' },
      { field: 'theme', before: null, after: 'default' },
    ]);

    expect(
      diffAuditEntry({
        before: { name: 'Old', version: 1, unchanged: 'same' },
        after: { name: 'New', version: 2, unchanged: 'same' },
      }),
    ).toEqual([
      { field: 'name', before: 'Old', after: 'New' },
      { field: 'version', before: '1', after: '2' },
    ]);

    expect(
      diffAuditEntry({
        before: { available: false },
        after: null,
      }),
    ).toEqual([{ field: 'available', before: 'false', after: null }]);
  });

  it('converts filter drafts to query params and ISO timestamps', () => {
    expect(localDateTimeToIso('')).toBeUndefined();
    expect(localDateTimeToIso('not-a-date')).toBeUndefined();
    expect(localDateTimeToIso('2026-12-14T10:30:00Z')).toBe('2026-12-14T10:30:00.000Z');

    expect(
      buildAuditParams({
        entity: 'brands',
        entityId: '  abc  ',
        actorId: '',
        action: 'UPDATE',
        fromLocal: '2026-12-14T00:00:00Z',
        toLocal: '',
      }),
    ).toEqual({
      entity: 'brands',
      entityId: 'abc',
      actorId: undefined,
      action: 'UPDATE',
      from: '2026-12-14T00:00:00.000Z',
      to: undefined,
    });
  });
});
