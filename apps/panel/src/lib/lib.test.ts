import { describe, expect, it } from 'vitest';
import { translate } from '../i18n/messages';
import {
  AdminApiError,
  DOCUMENTED_ERROR_CODES,
  errorMessageSpec,
  fieldErrorsOf,
  parseApiErrorBody,
} from './errors';
import { diffFields, formatIfMatch, parseEtag } from './etag';
import { createIdempotencyKey } from './idempotency';
import { formatMinorAsMajor, majorToMinor, minorToMajorInput, parseMajorAmount } from './money';
import { canMoveDown, canMoveUp, moveItem } from './reorder';

describe('money conversion', () => {
  it('converts major units to exact integer minor units without floating-point errors', () => {
    expect(majorToMinor('19.99', 'TRY')).toEqual({ ok: true, minor: 1999 });
    expect(majorToMinor('0.29', 'EUR')).toEqual({ ok: true, minor: 29 });
    expect(majorToMinor('230', 'TRY')).toEqual({ ok: true, minor: 23000 });
    expect(majorToMinor('230,5', 'TRY')).toEqual({ ok: true, minor: 23050 });
    expect(majorToMinor('0', 'TRY', { allowZero: true })).toEqual({ ok: true, minor: 0 });
    expect(majorToMinor('21474836.47', 'USD')).toEqual({ ok: true, minor: 2_147_483_647 });
  });

  it('rejects empty, negative, zero when disallowed, excessive decimals, and overflow', () => {
    expect(majorToMinor('   ', 'TRY')).toEqual({ ok: false, reason: 'EMPTY' });
    expect(majorToMinor('-10', 'TRY')).toEqual({ ok: false, reason: 'NEGATIVE' });
    expect(majorToMinor('0', 'TRY')).toEqual({ ok: false, reason: 'TOO_SMALL' });
    expect(majorToMinor('12.345', 'TRY')).toEqual({ ok: false, reason: 'TOO_MANY_DECIMALS' });
    expect(majorToMinor('1.2.3', 'TRY')).toEqual({ ok: false, reason: 'INVALID' });
    expect(majorToMinor('21474836.48', 'TRY')).toEqual({ ok: false, reason: 'TOO_LARGE' });
  });

  it('formats minor units back to major input string cleanly', () => {
    expect(minorToMajorInput(0, 'TRY')).toBe('0.00');
    expect(minorToMajorInput(5, 'EUR')).toBe('0.05');
    expect(minorToMajorInput(22000, 'USD')).toBe('220.00');
    expect(minorToMajorInput(1999, 'GBP')).toBe('19.99');
  });

  it('parses and formats with the injected minor-unit digits (0 and 3 digits)', () => {
    expect(parseMajorAmount('125', 0)).toEqual({ ok: true, minor: 125 });
    expect(parseMajorAmount('125.5', 0)).toEqual({ ok: false, reason: 'TOO_MANY_DECIMALS' });
    expect(parseMajorAmount('2147483647', 0)).toEqual({ ok: true, minor: 2_147_483_647 });
    expect(parseMajorAmount('2147483648', 0)).toEqual({ ok: false, reason: 'TOO_LARGE' });
    expect(parseMajorAmount('1,5', 3)).toEqual({ ok: true, minor: 1500 });
    expect(parseMajorAmount('0.001', 3)).toEqual({ ok: true, minor: 1 });
    expect(parseMajorAmount('0.0001', 3)).toEqual({ ok: false, reason: 'TOO_MANY_DECIMALS' });
    expect(formatMinorAsMajor(125, 0)).toBe('125');
    expect(formatMinorAsMajor(1500, 3)).toBe('1.500');
    expect(formatMinorAsMajor(7, 3)).toBe('0.007');
    expect(formatMinorAsMajor(-1, 2)).toBe('');
  });
});

describe('etag helpers', () => {
  it('formats and parses strong integer ETags', () => {
    expect(formatIfMatch(0)).toBe('"0"');
    expect(formatIfMatch(12)).toBe('"12"');
    expect(parseEtag('"0"')).toBe(0);
    expect(parseEtag('"42"')).toBe(42);
    expect(parseEtag('W/"42"')).toBeNull();
    expect(parseEtag('42')).toBeNull();
    expect(parseEtag(null)).toBeNull();
  });

  it('computes field diffs for 412 conflict reload display', () => {
    const diffs = diffFields(
      { name: 'Latte A', station: 'BAR', taxRateBp: 1000 },
      { name: 'Latte B', station: 'BAR', taxRateBp: 800 },
      ['name', 'station', 'taxRateBp'],
    );
    expect(diffs).toEqual([
      { field: 'name', local: 'Latte A', remote: 'Latte B' },
      { field: 'taxRateBp', local: '1000', remote: '800' },
    ]);
  });
});

describe('error mapping', () => {
  it('maps every documented error code to non-empty tr and en messages', () => {
    for (const code of DOCUMENTED_ERROR_CODES) {
      const spec = errorMessageSpec(new AdminApiError(409, code));
      for (const ui of ['tr', 'en']) {
        const text = translate(ui, spec.key, spec.params);
        expect(text.trim(), `${ui}:${code}`).not.toBe('');
      }
    }
  });

  it('includes Retry-After seconds for RATE_LIMITED and extracts field errors', () => {
    const err = parseApiErrorBody(429, { message: 'RATE_LIMITED' }, '15');
    const spec = errorMessageSpec(err);
    expect(translate('tr', spec.key, spec.params)).toContain('15');
    expect(translate('en', spec.key, spec.params)).toContain('15');

    const bad = parseApiErrorBody(
      400,
      { message: 'INVALID_REQUEST', details: { fields: [{ field: 'name', reason: 'blank' }] } },
      null,
    );
    expect(fieldErrorsOf(bad, (key) => translate('en', key))).toEqual({
      name: translate('en', 'error.field.required'),
    });
  });

  it('maps weak password reasons and settings policy issues specifically', () => {
    const weak = new AdminApiError(422, 'WEAK_PASSWORD', { reason: 'TOO_SHORT' });
    expect(errorMessageSpec(weak).key).toBe('error.password.TOO_SHORT');

    const policy = new AdminApiError(422, 'SETTINGS_POLICY_VIOLATION', {
      issues: [{ code: 'REOPENS_PARENT' }],
    });
    expect(errorMessageSpec(policy).key).toBe('error.policy.REOPENS_PARENT');
  });
});

describe('reorder helpers', () => {
  it('moves items up and down safely without mutating the input', () => {
    const list = ['a', 'b', 'c'] as const;
    expect(canMoveUp(0)).toBe(false);
    expect(canMoveUp(1)).toBe(true);
    expect(canMoveDown(2, 3)).toBe(false);
    expect(canMoveDown(1, 3)).toBe(true);
    expect(moveItem(list, 1, -1)).toEqual(['b', 'a', 'c']);
    expect(moveItem(list, 1, 1)).toEqual(['a', 'c', 'b']);
    expect(moveItem(list, 0, -1)).toEqual(['a', 'b', 'c']);
    expect(list).toEqual(['a', 'b', 'c']);
  });
});

describe('idempotency key', () => {
  it('generates lowercase UUID v4 strings', () => {
    const first = createIdempotencyKey();
    const second = createIdempotencyKey();
    expect(first).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(second).not.toBe(first);
  });
});
