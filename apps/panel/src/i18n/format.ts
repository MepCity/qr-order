import { CURRENCIES, currencyMinorDigits, type Currency } from '@qr/domain';

const formats = new Map<string, Intl.NumberFormat | null>();
const digitsOf = new Map<string, number>();

const isDomainCurrency = (currency: string): currency is Currency =>
  (CURRENCIES as readonly string[]).includes(currency);

/**
 * Minor-unit digits used to turn stored integer amounts into major units. Platform currencies
 * use the @qr/domain table (the unit amounts are stored in); anything else falls back to Intl.
 */
export function minorDigits(currency: string): number {
  if (isDomainCurrency(currency)) return currencyMinorDigits(currency);
  let digits = digitsOf.get(currency);
  if (digits === undefined) {
    try {
      digits = new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions()
        .maximumFractionDigits;
    } catch {
      digits = 2;
    }
    digitsOf.set(currency, digits ?? 2);
  }
  return digits ?? 2;
}

function currencyFormat(
  locale: string,
  currency: string,
  whole: boolean,
): Intl.NumberFormat | null {
  const key = locale + '|' + currency + '|' + (whole ? 'whole' : 'fraction');
  if (!formats.has(key)) {
    const digits = minorDigits(currency);
    let format: Intl.NumberFormat | null;
    try {
      format = new Intl.NumberFormat(locale, {
        style: 'currency',
        currency,
        currencyDisplay: 'narrowSymbol',
        minimumFractionDigits: whole ? 0 : digits,
        maximumFractionDigits: digits,
      });
    } catch {
      format = null;
    }
    formats.set(key, format);
  }
  return formats.get(key) ?? null;
}

export function formatMoney(minor: number, currency: string, locale: string): string {
  const digits = minorDigits(currency);
  const major = minor / 10 ** digits;
  const format = currencyFormat(locale, currency, Number.isInteger(major));
  if (format) return format.format(major);
  return new Intl.NumberFormat(locale).format(major) + '\u00a0' + currency;
}

export function formatDateTime(iso: string, locale: string): string {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return iso;
  try {
    return new Intl.DateTimeFormat(locale, {
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format(date);
  } catch {
    return iso;
  }
}

export function formatNumber(value: number, locale: string): string {
  return new Intl.NumberFormat(locale).format(value);
}
