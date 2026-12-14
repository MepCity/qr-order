import type { MessageKey, Params } from '../i18n/messages';

export interface FieldErrorSpec {
  readonly key: MessageKey;
  readonly params?: Params;
}

/**
 * The admin API reports field problems as short English reasons: Zod defaults (e.g. "Too big:
 * expected string to have <=120 characters", "Invalid UUID", "Invalid input: expected string,
 * received undefined"), the API's own schema messages ("must not be blank", "must be at most 120
 * characters", "must be one of locales") and @qr/domain settings issues ("integer 5–720").
 * They are never shown verbatim; each is classified into a catalogue message, with a generic
 * fallback for anything unrecognised.
 */
const RULES: readonly (readonly [RegExp, (reason: string) => FieldErrorSpec])[] = [
  [/unknown (field|key)|unrecognized key/i, () => ({ key: 'error.field.unknown' })],
  [
    /\brequired\b|\bblank\b|must not be empty|received undefined|at least one\b/i,
    () => ({ key: 'error.field.required' }),
  ],
  [/one of\b|invalid option|expected "|\bknown\b/i, () => ({ key: 'error.field.choice' })],
  [/\bdistinct\b|duplicate/i, () => ({ key: 'error.field.duplicate' })],
  [/(at most|<=)\s*(\d+)\s*characters/i, (r) => withNumber(r, 'error.field.tooLong', 'max')],
  [
    /(at most|<=)\s*(\d+)\s*(items|locales|entries)/i,
    (r) => withNumber(r, 'error.field.tooMany', 'max'),
  ],
  [/(at least|>=)\s*(\d+)\s*characters/i, (r) => withNumber(r, 'error.field.tooShort', 'min')],
  [
    /too big|too small|between|positive|integer|expected int\b|at least|at most|exceed|earlier than|minor units|\d\s*[–-]\s*\d/i,
    () => ({ key: 'error.field.range' }),
  ],
  [
    /invalid|must be an?\b|must match|format|pattern|HH:MM|NUL|UUID|expected \w+, received/i,
    () => ({ key: 'error.field.format' }),
  ],
];

function withNumber(reason: string, key: MessageKey, name: 'max' | 'min'): FieldErrorSpec {
  const match = /(?:at most|at least|<=|>=)\s*(\d+)/i.exec(reason);
  const value = match?.[1] ? Number.parseInt(match[1], 10) : Number.NaN;
  if (!Number.isSafeInteger(value)) return { key: 'error.field.range' };
  if (name === 'min' && value <= 1) return { key: 'error.field.required' };
  return { key, params: { [name]: value } };
}

/** Maps one API field reason to a catalogue message; unknown reasons fall back to a generic one. */
export function fieldReasonSpec(reason: string): FieldErrorSpec {
  for (const [pattern, toSpec] of RULES) {
    if (pattern.test(reason)) return toSpec(reason);
  }
  return { key: 'error.field.invalid' };
}
