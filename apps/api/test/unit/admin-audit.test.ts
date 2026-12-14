import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  auditListQuery,
  decodeAuditCursor,
  encodeAuditCursor,
} from '../../src/admin/audit.service.js';
import { parseAdmin } from '../../src/admin/validation.js';
import { ApiError } from '../../src/errors.js';

function catchApiError(fn: () => unknown): ApiError {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(ApiError);
    return error as ApiError;
  }
  throw new Error('Expected ApiError');
}

describe('audit query validation and cursors', () => {
  it('parses defaults and valid filter combinations', () => {
    expect(parseAdmin(auditListQuery, {})).toEqual({ limit: 50 });
    const actorId = randomUUID();
    const parsed = parseAdmin(auditListQuery, {
      entity: 'qr_links',
      entityId: '  abc-123  ',
      actorId: actorId.toUpperCase(),
      action: 'UPDATE',
      from: '2026-12-01T00:00:00Z',
      to: '2026-12-14T12:00:00+03:00',
      limit: '100',
    });
    expect(parsed).toEqual({
      entity: 'qr_links',
      entityId: 'abc-123',
      actorId: actorId.toLowerCase(),
      action: 'UPDATE',
      from: '2026-12-01T00:00:00Z',
      to: '2026-12-14T12:00:00+03:00',
      limit: 100,
    });
  });

  it.each([
    { entity: 'UPPER' },
    { entity: '1bad' },
    { entityId: '   ' },
    { entityId: 'a'.repeat(301) },
    { actorId: 'not-a-uuid' },
    { action: 'TRUNCATE' },
    { from: '2026-12-01' },
    { from: '2026-12-01T00:00:00' },
    { from: '1999-12-31T23:59:59Z' },
    { to: '2101-01-01T00:00:00Z' },
    { from: '2026-12-10T00:00:00Z', to: '2026-12-01T00:00:00Z' },
    { from: '2026-01-01T00:00:00Z', to: '2026-06-01T00:00:00Z' },
    { limit: '0' },
    { limit: '101' },
    { limit: 'abc' },
    { unknown: '1' },
  ])('rejects invalid audit query %o with 400 INVALID_REQUEST', (raw) => {
    const err = catchApiError(() => parseAdmin(auditListQuery, raw));
    expect(err.status).toBe(400);
    expect(err.code).toBe('INVALID_REQUEST');
    expect(err.details).toEqual({ fields: expect.any(Array) });
  });

  it('round-trips microsecond audit cursors and rejects tampered cursors', () => {
    const ts = '2026-12-14T06:55:12.123456Z';
    const cursor = encodeAuditCursor(ts, '987654321');
    expect(decodeAuditCursor(cursor)).toEqual({ occurredAt: ts, id: '987654321' });

    for (const bad of [
      '',
      '!!!',
      Buffer.from('{}').toString('base64url'),
      Buffer.from(JSON.stringify({ v: 1, t: ts, i: '0' })).toString('base64url'),
      Buffer.from(JSON.stringify({ v: 1, t: ts, i: '-5' })).toString('base64url'),
      Buffer.from(JSON.stringify({ v: 1, t: '2026-12-14T06:55:12Z', i: '5' })).toString(
        'base64url',
      ),
      Buffer.from(JSON.stringify({ v: 2, t: ts, i: '5' })).toString('base64url'),
    ]) {
      const err = catchApiError(() => decodeAuditCursor(bad));
      expect(err).toMatchObject({
        status: 400,
        code: 'INVALID_REQUEST',
        details: { fields: [{ field: 'cursor', reason: 'invalid cursor' }] },
      });
    }
  });
});
