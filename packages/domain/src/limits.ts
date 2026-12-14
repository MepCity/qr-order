/**
 * Single source of truth for order input limits. The API schemas import these values;
 * the CHECK constraints in packages/database/migrations mirror them as a last line of defence.
 */
export const ORDER_LIMITS = Object.freeze({
  minQuantity: 1,
  maxQuantity: 20,
  minLines: 1,
  maxLines: 40,
  maxNoteCodePoints: 300,
} as const);

/**
 * Longest note the API reads, in UTF-16 code units, before it normalises it (normalizeNote).
 * The code point limit applies after normalisation, which can shrink a note: NFC composes up to
 * three code points into one (Hangul jamo), a code point beyond the BMP takes two units, CRLF
 * becomes LF and surrounding whitespace goes. Four units per kept code point admit every note a
 * guest can type; without this bound a note padded with whitespace would be valid at any length,
 * so no body size limit could cover every valid request (ORDER_BODY_LIMIT_BYTES).
 */
export const NOTE_RAW_MAX_LENGTH = 4 * ORDER_LIMITS.maxNoteCodePoints;

/**
 * The smallest unit price a sellable line may carry, in minor units.
 *
 * Decision: a sold item is never free. Complimentary items will be modelled as an explicit,
 * audited discount on a priced line rather than as a 0 price, so the catalogue price, the line
 * snapshot and the database (`price_minor > 0`, `unit_minor > 0`) all agree. Extras may still
 * cost 0, and sums of amounts may be 0.
 */
export const MIN_UNIT_PRICE_MINOR = 1;

/**
 * Product options (docs/menu-secenekleri.md). The writer (checkTenantDefinition) enforces the
 * counts, the API schema the selections per line; the database mirrors the per-group selection
 * bound (option_groups.max_select <= 20, line_selections.position < 20).
 */
export const OPTION_LIMITS = Object.freeze({
  maxGroupsPerProduct: 10,
  maxChoicesPerGroup: 30,
  maxSelectionsPerLine: 20,
} as const);

/**
 * Limits of the menu a business manages (docs/menu-secenekleri.md). The admin API validates against
 * these values; the CHECK constraints in packages/database/migrations/0003_menu.sql mirror them
 * (a schema test compares the two). Lengths are counted like STRUCTURE_LIMITS: UTF-16 code units
 * of the trimmed value in the API, code points in the database.
 */
export const MENU_LIMITS = Object.freeze({
  /** A menu name, and each language of a product, section, group or choice name. */
  maxNameLength: 200,
  /** The same values as sent, before trimming. */
  maxNameRawLength: 250,
  /** Each language of a product description. */
  maxDescriptionLength: 1000,
  /** The same value as sent, before trimming. */
  maxDescriptionRawLength: 1200,
  /** Languages of one localised text. */
  maxLocales: 20,
} as const);
