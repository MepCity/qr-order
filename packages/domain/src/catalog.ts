/**
 * Identifiers and bounds shared by the database CHECK constraints, the writers and the API. The
 * SQL constraints in packages/database/migrations mirror these values.
 */

/** Stable, tenant-scoped product identifier. A lowercase UUID also matches. */
export const PRODUCT_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,99}$/;
/** Section identifier, unique within one menu. */
export const SECTION_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;
/** Option group and choice identifier ("sut-secimi", "yulaf"); a choice is unique per group. */
export const OPTION_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;
/** Preparation station key (e.g. BAR, KITCHEN). Stations become managed records in stage E. */
export const STATION_PATTERN = /^[A-Z][A-Z0-9_]{0,31}$/;

/** Tax rates are integer basis points: 1000 = 10 %. */
export const TAX_RATE_BP = Object.freeze({ min: 0, max: 10_000 } as const);

/**
 * Service point kinds the product knows today. The database only checks the format, so a new
 * kind is a code change here, not a schema migration.
 */
export const SERVICE_POINT_KINDS = Object.freeze(['TABLE', 'ROOM', 'PICKUP', 'DESK'] as const);
export type ServicePointKind = (typeof SERVICE_POINT_KINDS)[number];

/** Currencies a branch may use. All have two minor-unit digits, which pricing relies on. */
export const CURRENCIES = Object.freeze(['TRY', 'EUR', 'USD', 'GBP'] as const);
export type Currency = (typeof CURRENCIES)[number];

/**
 * ISO 4217 minor-unit digits per supported currency: amounts are stored as integers of
 * 10^-digits major units. Adding a currency means adding its digits here (the type enforces it).
 */
export const CURRENCY_MINOR_DIGITS: Readonly<Record<Currency, number>> = Object.freeze({
  TRY: 2,
  EUR: 2,
  USD: 2,
  GBP: 2,
});

/** Minor-unit digits of a supported currency (e.g. 2 for TRY: 1 TRY = 100 minor units). */
export function currencyMinorDigits(currency: Currency): number {
  return CURRENCY_MINOR_DIGITS[currency];
}

export function isTaxRateBp(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= TAX_RATE_BP.min &&
    value <= TAX_RATE_BP.max
  );
}
