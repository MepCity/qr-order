import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { idempotentResourceId, parseIdempotencyKey } from '../../src/admin/idempotency.js';
import {
  archivedPredicate,
  buildPage,
  decodeCursor,
  encodeCursor,
  paginationQueryFields,
} from '../../src/admin/pagination.js';
import { formatEtag, parseIfMatch } from '../../src/admin/preconditions.js';
import {
  createBranchBody,
  createBrandBody,
  createPointBody,
  formatSettingsIssues,
  parseAdmin,
  parseUuid,
  updateBrandBody,
} from '../../src/admin/validation.js';
import { ApiError } from '../../src/errors.js';
import { z } from 'zod';

function catchApiError(fn: () => unknown): ApiError {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(ApiError);
    return error as ApiError;
  }
  throw new Error('Expected ApiError');
}

describe('preconditions (ETag / If-Match)', () => {
  it('formats strong quoted integer ETags and parses valid If-Match headers', () => {
    expect(formatEtag(1)).toBe('"1"');
    expect(formatEtag(42)).toBe('"42"');
    expect(parseIfMatch('"1"')).toBe(1);
    expect(parseIfMatch('  "15"  ')).toBe(15);
    expect(parseIfMatch('"0"', { allowZero: true })).toBe(0);
  });

  it('rejects missing or blank If-Match with 428 PRECONDITION_REQUIRED', () => {
    for (const header of [undefined, '', '   ']) {
      const error = catchApiError(() => parseIfMatch(header));
      expect(error).toMatchObject({ status: 428, code: 'PRECONDITION_REQUIRED' });
    }
  });

  it.each(['"0"', '1', 'W/"1"', '*', '"-1"', '"1.5"', '"abc"', '"01"', '"2147483648"'])(
    'rejects malformed or disallowed If-Match %s with 400 and field detail',
    (header) => {
      const error = catchApiError(() => parseIfMatch(header));
      expect(error.status).toBe(400);
      expect(error.code).toBe('INVALID_REQUEST');
      expect(error.details).toEqual({
        fields: [expect.objectContaining({ field: 'If-Match' })],
      });
    },
  );
});

describe('pagination helpers', () => {
  it('encodes and decodes microsecond cursors losslessly', () => {
    const id = randomUUID();
    const ts = '2026-12-14T03:52:37.123456Z';
    const cursor = encodeCursor(ts, id);
    expect(decodeCursor(cursor)).toEqual({ createdAt: ts, id });
  });

  it.each([
    '',
    'not-json',
    '!!!invalid-base64!!!',
    Buffer.from('{}').toString('base64url'),
    Buffer.from(
      JSON.stringify({ v: 2, t: '2026-12-14T03:52:37.123456Z', i: randomUUID() }),
    ).toString('base64url'),
    Buffer.from(JSON.stringify({ v: 1, t: '2026-12-14T03:52:37.123Z', i: randomUUID() })).toString(
      'base64url',
    ),
    Buffer.from(
      JSON.stringify({ v: 1, t: '2026-12-14T03:52:37.123456Z', i: 'not-a-uuid' }),
    ).toString('base64url'),
    Buffer.from(
      JSON.stringify({ v: 1, t: '2026-12-14T03:52:37.123456Z', i: randomUUID(), extra: 1 }),
    ).toString('base64url'),
  ])('rejects malformed cursor %# with 400 and field detail', (raw) => {
    const error = catchApiError(() => decodeCursor(raw));
    expect(error).toMatchObject({
      status: 400,
      code: 'INVALID_REQUEST',
      details: { fields: [{ field: 'cursor', reason: 'invalid cursor' }] },
    });
  });

  it('builds pages and archived predicates accurately', () => {
    expect(archivedPredicate('exclude')).toBe('archived_at IS NULL');
    expect(archivedPredicate('only')).toBe('archived_at IS NOT NULL');
    expect(archivedPredicate('include')).toBeUndefined();

    const rows = [
      { id: randomUUID(), cursor_ts: '2026-12-14T00:00:00.000001Z', name: 'a' },
      { id: randomUUID(), cursor_ts: '2026-12-14T00:00:00.000002Z', name: 'b' },
      { id: randomUUID(), cursor_ts: '2026-12-14T00:00:00.000003Z', name: 'c' },
    ];
    const page1 = buildPage(rows, 2, (r) => r.name);
    expect(page1.items).toEqual(['a', 'b']);
    expect(decodeCursor(page1.nextCursor!)).toEqual({
      createdAt: rows[1]!.cursor_ts,
      id: rows[1]!.id,
    });
    const lastPage = buildPage(rows.slice(0, 2), 2, (r) => r.name);
    expect(lastPage).toEqual({ items: ['a', 'b'], nextCursor: null });
  });

  it('validates pagination query defaults and bounds', () => {
    const querySchema = z.strictObject({ ...paginationQueryFields });
    expect(parseAdmin(querySchema, {})).toEqual({ archived: 'exclude', limit: 50 });
    expect(parseAdmin(querySchema, { archived: 'only', limit: '100' })).toEqual({
      archived: 'only',
      limit: 100,
    });
    for (const bad of [{ limit: '0' }, { limit: '101' }, { limit: 'abc' }, { archived: 'bad' }]) {
      const error = catchApiError(() => parseAdmin(querySchema, bad));
      expect(error.status).toBe(400);
    }
  });
});

describe('idempotency helpers', () => {
  it('normalizes UUID keys and derives tenant- and resource-isolated UUIDs', () => {
    const upper = randomUUID().toUpperCase();
    expect(parseIdempotencyKey(undefined)).toBeUndefined();
    expect(parseIdempotencyKey(`  ${upper}  `)).toBe(upper.toLowerCase());

    const tenantA = randomUUID();
    const tenantB = randomUUID();
    const key = randomUUID();
    const idA1 = idempotentResourceId(tenantA, 'brands', key);
    const idA2 = idempotentResourceId(tenantA, 'brands', key);
    const idOtherResource = idempotentResourceId(tenantA, 'branches', key);
    const idOtherTenant = idempotentResourceId(tenantB, 'brands', key);
    expect(idA1).toBe(idA2);
    expect(idA1).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(new Set([idA1, idOtherResource, idOtherTenant]).size).toBe(3);
  });

  it('rejects non-UUID Idempotency-Key with 400', () => {
    const error = catchApiError(() => parseIdempotencyKey('not-a-uuid'));
    expect(error).toMatchObject({
      status: 400,
      code: 'INVALID_REQUEST',
      details: { fields: [{ field: 'Idempotency-Key', reason: 'must be a UUID' }] },
    });
  });
});

describe('validation helpers', () => {
  it('reports field details for unknown fields, empty patches, bad time zones and bad labels', () => {
    expect(parseUuid(randomUUID())).toMatch(/^[0-9a-f-]+$/);
    expect(catchApiError(() => parseUuid('bad')).details).toEqual({
      fields: [{ field: 'id', reason: 'must be a UUID' }],
    });

    const unknownField = catchApiError(() =>
      parseAdmin(createBrandBody, { name: 'Luwi', extra: 1 }),
    );
    expect(unknownField.details).toEqual({
      fields: [{ field: 'extra', reason: 'unknown field' }],
    });

    const emptyPatch = catchApiError(() => parseAdmin(updateBrandBody, {}));
    expect(emptyPatch.status).toBe(400);

    const badBranch = catchApiError(() =>
      parseAdmin(createBranchBody, {
        brandId: randomUUID(),
        name: 'Kadikoy',
        currency: 'TRY',
        timeZone: 'Mars/Olympus',
        locales: ['tr'],
        defaultLocale: 'en',
      }),
    );
    expect(badBranch.details).toEqual({
      fields: expect.arrayContaining([
        expect.objectContaining({ field: 'timeZone' }),
        expect.objectContaining({ field: 'defaultLocale' }),
      ]),
    });

    const offsetTz = catchApiError(() =>
      parseAdmin(createBranchBody, {
        brandId: randomUUID(),
        name: 'Kadikoy',
        currency: 'TRY',
        timeZone: '+03:00',
        locales: ['tr'],
        defaultLocale: 'tr',
      }),
    );
    expect(offsetTz.status).toBe(400);

    const badPoint = catchApiError(() =>
      parseAdmin(createPointBody, {
        branchId: randomUUID(),
        kind: 'TABLE',
        label: { tr: '   ', bad_locale: 'ok', en: 'x'.repeat(251) },
      }),
    );
    expect(badPoint.status).toBe(400);
    expect(badPoint.details).toEqual({
      fields: expect.arrayContaining([
        expect.objectContaining({ field: 'label.tr' }),
        expect.objectContaining({ field: 'label.bad_locale' }),
        expect.objectContaining({ field: 'label.en' }),
      ]),
    });

    expect(formatSettingsIssues(['ordering.enabled: must be a boolean', 'plain'])).toEqual([
      { field: 'ordering.enabled', reason: 'must be a boolean' },
      { field: 'settings', reason: 'plain' },
    ]);
  });
});
