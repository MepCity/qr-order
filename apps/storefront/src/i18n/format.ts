/*
 * Numbers for the guest, through Intl only: no currency symbol, separator or symbol position is
 * written by hand anywhere in the storefront.
 */

const formats = new Map<string, Intl.NumberFormat | null>();
const digitsOf = new Map<string, number>();

/**
 * Digits of the currency's minor unit (ISO 4217, as Intl knows it): TRY 2, JPY 0, KWD 3. Amounts
 * from the API are integers in that unit (docs/api.md).
 */
export function minorDigits(currency: string): number {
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

/**
 * Menu prices are mostly whole: 120 rather than 120.00, 120.50 stays as it is. Chosen by the
 * fraction digits themselves, not `trailingZeroDisplay`, which older browsers ignore (server and
 * browser would then print different prices).
 */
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
        // The local sign (₺, €, $) rather than an ISO code; the guest is at the venue.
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

/** An amount in minor units as the guest's locale writes it, e.g. `₺1.234,50`, `1.234,50 €`. */
export function formatMoney(minor: number, currency: string, locale: string): string {
  const digits = minorDigits(currency);
  const major = minor / 10 ** digits;
  const format = currencyFormat(locale, currency, Number.isInteger(major));
  if (format) return format.format(major);
  // An unknown currency code: the number in the locale, with the code beside it.
  return new Intl.NumberFormat(locale).format(major) + '\u00a0' + currency;
}

/** The decimal separator the guest's language writes ("," in Turkish, "." in English). */
export function decimalSeparator(locale: string): string {
  try {
    const part = new Intl.NumberFormat(locale).formatToParts(1.5).find((p) => p.type === 'decimal');
    return part?.value === ',' ? ',' : '.';
  } catch {
    return '.';
  }
}
