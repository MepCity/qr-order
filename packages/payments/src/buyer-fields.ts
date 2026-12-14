/**
 * The buyer fields a provider may require, and which ones an account's credential requires
 * (docs/tahsilat.md "G2b için kesin kurallar"). The admin API learns them here from the
 * credential before sealing it and passes them to ledger.set_payment_account; the guest API
 * reads them from ledger.guest_bill (`buyerFields`) and asks the guest for exactly those. The
 * payments service's adapter decides the same from the same credential.
 */

export const BUYER_FIELDS = Object.freeze([
  'name',
  'surname',
  'email',
  'phone',
  'identityNumber',
  'address',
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

/**
 * What the credential of `provider` requires of the buyer; null when the credential is not one
 * of the provider's, or the provider has no adapter (decision 59).
 */
export function requiredBuyerFields(
  provider: string,
  credential: Uint8Array,
): readonly BuyerField[] | null {
  if (provider !== 'SIMULATOR') return null;
  try {
    const value: unknown = JSON.parse(Buffer.from(credential).toString('utf8'));
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
    return credentialBuyerFields((value as Record<string, unknown>).buyerFields);
  } catch {
    return null;
  }
}
