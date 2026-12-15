import type { BuyerField } from '../buyer-fields.js';
import type { StartInput } from '../provider.js';
import { IYZICO_BUYER_FIELDS } from './credential.js';
import { IYZICO_CURRENCIES, IYZICO_MAX_MINOR_EXCLUSIVE, minorToDecimal } from './protocol.js';

/**
 * The Checkout Form initialize request (contract section 3) from a start, or the refusal that
 * keeps iyzico from being called. Buyer values are sent as the guest gave them (the API trimmed
 * them); nothing is invented or padded. The phone loses its spaces only.
 */

export type InitializeRequest =
  | { readonly kind: 'request'; readonly payload: Record<string, unknown> }
  | { readonly kind: 'refused'; readonly code: string };

const FIELD_CODE: Readonly<Record<BuyerField, string>> = {
  name: 'BUYER_NAME',
  surname: 'BUYER_SURNAME',
  email: 'BUYER_EMAIL',
  phone: 'BUYER_PHONE',
  identityNumber: 'BUYER_IDENTITY_NUMBER',
  address: 'BUYER_ADDRESS',
  city: 'BUYER_CITY',
  country: 'BUYER_COUNTRY',
};

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** A buyer value iyzico accepts (contract section 3, error codes 3-10 and 25-27), or null. */
function buyerValue(field: BuyerField, raw: string | undefined): string | null {
  if (raw === undefined || raw.trim() === '') return null;
  if (field === 'identityNumber') return raw.length >= 5 && raw.length <= 50 ? raw : null;
  if (field === 'email') return raw.length <= 100 && EMAIL.test(raw) ? raw : null;
  if (field === 'phone') {
    const phone = raw.replace(/\s+/g, '');
    return /^\+[0-9]{8,15}$/.test(phone) ? phone : null;
  }
  return raw;
}

export function initializeRequest(input: StartInput): InitializeRequest {
  if (!IYZICO_CURRENCIES.includes(input.currency))
    return { kind: 'refused', code: 'CURRENCY_UNSUPPORTED' };
  if (
    !Number.isSafeInteger(input.amountMinor) ||
    input.amountMinor <= 0 ||
    input.amountMinor >= IYZICO_MAX_MINOR_EXCLUSIVE
  )
    return { kind: 'refused', code: 'AMOUNT_OUT_OF_RANGE' };
  const buyer: Partial<Record<BuyerField, string>> = {};
  for (const field of IYZICO_BUYER_FIELDS) {
    const value = buyerValue(field, input.buyer[field]);
    if (value === null) return { kind: 'refused', code: FIELD_CODE[field] };
    buyer[field] = value;
  }
  const b = buyer as Record<BuyerField, string>;
  const price = minorToDecimal(input.amountMinor);
  return {
    kind: 'request',
    payload: {
      locale: 'tr',
      conversationId: input.orderCode,
      price,
      paidPrice: price,
      currency: input.currency,
      basketId: input.orderCode,
      paymentGroup: 'PRODUCT',
      callbackUrl: input.returnUrl,
      // A single charge: what the guest pays is the bill, without instalment commission.
      enabledInstallments: [1],
      buyer: {
        id: input.orderCode,
        name: b.name,
        surname: b.surname,
        identityNumber: b.identityNumber,
        email: b.email,
        gsmNumber: b.phone,
        registrationAddress: b.address,
        city: b.city,
        country: b.country,
      },
      billingAddress: {
        contactName: b.name + ' ' + b.surname,
        city: b.city,
        country: b.country,
        address: b.address,
      },
      basketItems: [
        {
          id: input.orderCode,
          name: 'Siparis ' + input.orderCode,
          category1: 'Yiyecek ve Icecek',
          itemType: 'VIRTUAL',
          price,
        },
      ],
    },
  };
}
