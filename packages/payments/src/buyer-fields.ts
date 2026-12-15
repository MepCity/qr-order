/**
 * The buyer fields a provider may require, and which ones an account's credential requires
 * (docs/tahsilat.md "G2b için kesin kurallar"). Which ones a credential requires is its
 * provider's descriptor's answer (requiredBuyerFields, providers.ts); the guest API reads them
 * from ledger.guest_bill (`buyerFields`) and asks the guest for exactly those.
 */

export const BUYER_FIELDS = Object.freeze([
  'name',
  'surname',
  'email',
  'phone',
  'identityNumber',
  'address',
  'city',
  'country',
] as const);

/** Buyer fields an adapter may require; the guest gives exactly these, with consent. */
export type BuyerField = (typeof BUYER_FIELDS)[number];

export const isBuyerField = (value: unknown): value is BuyerField =>
  typeof value === 'string' && (BUYER_FIELDS as readonly string[]).includes(value);

/**
 * A credential's own list of buyer fields (`buyerFields` in its JSON), the simulator's format:
 * absent means none; anything but a list of distinct known fields is null (not a credential).
 */
export function credentialBuyerFields(value: unknown): readonly BuyerField[] | null {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > BUYER_FIELDS.length) return null;
  const fields: BuyerField[] = [];
  for (const field of value) {
    if (!isBuyerField(field) || fields.includes(field)) return null;
    fields.push(field);
  }
  return fields;
}
