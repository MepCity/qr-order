import { describe, expect, it } from 'vitest';
import { translate } from '../i18n/messages';
import { AdminApiError, fieldErrorsOf } from './errors';
import { fieldReasonSpec } from './field-errors';

describe('fieldReasonSpec', () => {
  it.each([
    ['must not be blank', 'error.field.required'],
    ['Invalid input: expected string, received undefined', 'error.field.required'],
    ['at least one field is required', 'error.field.required'],
    ['must contain at least one locale', 'error.field.required'],
    ['Too small: expected string to have >=1 characters', 'error.field.required'],
    ['unknown field', 'error.field.unknown'],
    ['Unrecognized key: "extra"', 'error.field.unknown'],
    ['must be one of locales', 'error.field.choice'],
    ['Invalid option: expected one of "TRY"|"EUR"', 'error.field.choice'],
    ['must contain distinct locales', 'error.field.duplicate'],
    ['Too big: expected number to be <=10000', 'error.field.range'],
    ['must be a positive integer', 'error.field.range'],
    ['integer 5–720', 'error.field.range'],
    ['must be at least max(min, 1)', 'error.field.range'],
    ['Invalid input: expected int, received number', 'error.field.range'],
    ['Invalid UUID', 'error.field.format'],
    ['must be a UUID', 'error.field.format'],
    ['Invalid email address', 'error.field.format'],
    ['invalid theme key', 'error.field.format'],
    ['must match IANA time zone format', 'error.field.format'],
    ['HH:MM or 24:00', 'error.field.format'],
    ['open and close must differ', 'error.field.invalid'],
    ['', 'error.field.invalid'],
  ])('maps %j to %s', (reason, key) => {
    expect(fieldReasonSpec(reason).key).toBe(key);
  });

  it('carries the limit for length and count reasons', () => {
    expect(fieldReasonSpec('must be at most 120 characters')).toEqual({
      key: 'error.field.tooLong',
      params: { max: 120 },
    });
    expect(fieldReasonSpec('Too big: expected string to have <=300 characters')).toEqual({
      key: 'error.field.tooLong',
      params: { max: 300 },
    });
    expect(fieldReasonSpec('Too small: expected string to have >=3 characters')).toEqual({
      key: 'error.field.tooShort',
      params: { min: 3 },
    });
    expect(fieldReasonSpec('must contain at most 8 locales')).toEqual({
      key: 'error.field.tooMany',
      params: { max: 8 },
    });
  });
});

describe('fieldErrorsOf', () => {
  it('returns translated catalogue text, never the raw API reason', () => {
    const error = new AdminApiError(400, 'INVALID_REQUEST', {
      fields: [
        { field: 'name', reason: 'must be at most 120 characters' },
        { field: 'name', reason: 'must not be blank' },
        { field: 'theme', reason: 'something new the panel does not know' },
      ],
    });
    for (const ui of ['tr', 'en']) {
      const fields = fieldErrorsOf(error, (key, params) => translate(ui, key, params));
      expect(fields).toEqual({
        name: translate(ui, 'error.field.tooLong', { max: 120 }),
        theme: translate(ui, 'error.field.invalid'),
      });
      expect(fields.name).toContain('120');
    }
  });

  it('ignores non-API errors', () => {
    expect(fieldErrorsOf(new Error('x'), (key) => key)).toEqual({});
  });
});
