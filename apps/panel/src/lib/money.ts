import {
  CURRENCIES,
  MIN_UNIT_PRICE_MINOR,
  currencyMinorDigits,
  sumCents,
  type Currency,
} from '@qr/domain';

const MAX_INT4 = 2_147_483_647;

export type MoneyParseError =
  'EMPTY' | 'INVALID' | 'NEGATIVE' | 'TOO_SMALL' | 'TOO_LARGE' | 'TOO_MANY_DECIMALS';

export type MoneyParseResult =
  | { readonly ok: true; readonly minor: number }
  | { readonly ok: false; readonly reason: MoneyParseError };

export function isSupportedCurrency(value: string): value is Currency {
  return (CURRENCIES as readonly string[]).includes(value);
}

/**
 * Parses a major-unit decimal string (e.g. "125", "125.50", "125,5") into integer minor units
 * of the currency's minor-unit digits (from @qr/domain), using integer arithmetic.
 */
export function majorToMinor(
  raw: string,
  currency: Currency,
  options: { readonly allowZero?: boolean } = {},
): MoneyParseResult {
  if (!isSupportedCurrency(currency)) return { ok: false, reason: 'INVALID' };
  return parseMajorAmount(raw, currencyMinorDigits(currency), options);
}

/**
 * Currency-independent core of `majorToMinor` for a given number of minor-unit digits, using
 * integer arithmetic and @qr/domain's sumCents — never floating-point multiplication.
 */
export function parseMajorAmount(
  raw: string,
  digits: number,
  options: { readonly allowZero?: boolean } = {},
): MoneyParseResult {
  const scale = 10 ** digits;
  const trimmed = raw.trim().replace(/\s+/g, '');
  if (!trimmed) return { ok: false, reason: 'EMPTY' };
  if (trimmed.startsWith('-')) return { ok: false, reason: 'NEGATIVE' };

  const normalized = trimmed.startsWith('+') ? trimmed.slice(1) : trimmed;
  const dotCount = (normalized.match(/\./g) ?? []).length;
  const commaCount = (normalized.match(/,/g) ?? []).length;
  if (dotCount + commaCount > 1) return { ok: false, reason: 'INVALID' };

  const separator = dotCount === 1 ? '.' : commaCount === 1 ? ',' : null;
  const parts = separator ? normalized.split(separator) : [normalized];
  const wholePart = parts[0] ?? '';
  const fracPart = parts[1] ?? '';

  if (!/^\d+$/.test(wholePart) && !(wholePart === '' && /^\d+$/.test(fracPart))) {
    return { ok: false, reason: 'INVALID' };
  }
  if (separator !== null && !/^\d+$/.test(fracPart)) {
    return { ok: false, reason: 'INVALID' };
  }
  if (fracPart.length > digits) {
    return { ok: false, reason: 'TOO_MANY_DECIMALS' };
  }

  const whole = wholePart === '' ? 0 : Number.parseInt(wholePart, 10);
  const frac = fracPart === '' ? 0 : Number.parseInt(fracPart.padEnd(digits, '0'), 10);
  if (!Number.isSafeInteger(whole) || !Number.isSafeInteger(frac)) {
    return { ok: false, reason: 'TOO_LARGE' };
  }
  if (whole > Math.floor(MAX_INT4 / scale)) {
    return { ok: false, reason: 'TOO_LARGE' };
  }

  let minor: number;
  try {
    minor = sumCents([whole * scale, frac]);
  } catch {
    return { ok: false, reason: 'TOO_LARGE' };
  }
  if (minor > MAX_INT4) return { ok: false, reason: 'TOO_LARGE' };
  if (!options.allowZero && minor < MIN_UNIT_PRICE_MINOR) {
    return { ok: false, reason: 'TOO_SMALL' };
  }
  return { ok: true, minor };
}

/** Formats integer minor units as a major-unit input string (e.g. 22050 -> "220.50") without floats. */
export function minorToMajorInput(minor: number, currency: Currency): string {
  return formatMinorAsMajor(minor, currencyMinorDigits(currency));
}

/** Currency-independent core of `minorToMajorInput` for a given number of minor-unit digits. */
export function formatMinorAsMajor(minor: number, digits: number): string {
  if (!Number.isSafeInteger(minor) || minor < 0) return '';
  if (digits === 0) return String(minor);
  const scale = 10 ** digits;
  const whole = Math.floor(minor / scale);
  const frac = minor % scale;
  return `${whole}.${String(frac).padStart(digits, '0')}`;
}
