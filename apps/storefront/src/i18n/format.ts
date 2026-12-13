/*
 * Numbers for the guest, through Intl only: no currency symbol, separator or symbol position is
 * written by hand anywhere in the storefront.
 */

const formats = new Map<string, Intl.NumberFormat | null>();

function currencyFormat(locale: string, currency: string): Intl.NumberFormat | null {
  const key = locale + '|' + currency;
  if (!formats.has(key)) {
    let format: Intl.NumberFormat | null;
    try {
      format = new Intl.NumberFormat(locale, {
        style: 'currency',
        currency,
        // The local sign (₺, €, $) rather than an ISO code; the guest is at the venue.
        currencyDisplay: 'narrowSymbol',
        // Menu prices are mostly whole: 120 rather than 120.00, 120.50 stays as it is.
        trailingZeroDisplay: 'stripIfInteger',
      });
    } catch {
      format = null;
    }
    formats.set(key, format);
  }
  return formats.get(key) ?? null;
}

/**
 * Digits of the currency's minor unit (ISO 4217, as Intl knows it): TRY 2, JPY 0, KWD 3. Amounts
 * from the API are integers in that unit (docs/api.md).
 */
export function minorDigits(currency: string): number {
  return currencyFormat('en', currency)?.resolvedOptions().maximumFractionDigits ?? 2;
}

/** An amount in minor units as the guest's locale writes it, e.g. `₺1.234,50`, `1.234,50 €`. */
export function formatMoney(minor: number, currency: string, locale: string): string {
  const major = minor / 10 ** minorDigits(currency);
  const format = currencyFormat(locale, currency);
  if (format) return format.format(major);
  // An unknown currency code: the number in the locale, with the code beside it.
  return new Intl.NumberFormat(locale).format(major) + '\u00a0' + currency;
}
