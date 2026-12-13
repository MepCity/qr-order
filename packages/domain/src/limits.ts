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
 * The smallest unit price a sellable line may carry, in minor units.
 *
 * Decision: a sold item is never free. Complimentary items will be modelled as an explicit,
 * audited discount on a priced line rather than as a 0 price, so the catalogue price, the line
 * snapshot and the database (`price_minor > 0`, `unit_minor > 0`) all agree. Extras may still
 * cost 0, and sums of amounts may be 0.
 */
export const MIN_UNIT_PRICE_MINOR = 1;
