import type { PaymentAccountMode, PaymentProvider } from './online-payment.js';

/**
 * The plain, client-safe half of each payment provider's descriptor (@qr/payments,
 * PROVIDER_DESCRIPTORS, which takes its provider, modes and credential fields from here): what the
 * panel's account form offers. The panel does not depend on @qr/payments, so it reads this half
 * here; the descriptor adds the credential parsing, the buyer fields and the hooks profile.
 * A provider is listed here exactly when it has a descriptor (a test of @qr/payments compares).
 */

/** One of the two credential inputs every account form has; its label is the provider's. */
export interface ProviderCredentialField {
  readonly name: 'merchantId' | 'secret';
  /** A key of the panel's catalog (payAccount.*). */
  readonly labelKey: string;
}

export interface ProviderForm {
  readonly provider: PaymentProvider;
  /** The modes the provider has a verified adapter for (decision 59). */
  readonly modes: readonly PaymentAccountMode[];
  readonly credentialFields: readonly ProviderCredentialField[];
}

export const SIMULATOR_PROVIDER_FORM: ProviderForm = Object.freeze({
  provider: 'SIMULATOR',
  modes: Object.freeze(['TEST'] as const),
  credentialFields: Object.freeze([
    Object.freeze({ name: 'merchantId', labelKey: 'payAccount.merchantId' } as const),
    Object.freeze({ name: 'secret', labelKey: 'payAccount.secret' } as const),
  ]),
});

/** iyzico's Checkout Form in sandbox (G4a): the API key and the secret key. */
export const IYZICO_PROVIDER_FORM: ProviderForm = Object.freeze({
  provider: 'IYZICO',
  modes: Object.freeze(['TEST'] as const),
  credentialFields: Object.freeze([
    Object.freeze({ name: 'merchantId', labelKey: 'payAccount.merchantId.IYZICO' } as const),
    Object.freeze({ name: 'secret', labelKey: 'payAccount.secret.IYZICO' } as const),
  ]),
});

/** Every provider an account may be set up for, in the order the panel offers them. */
export const PROVIDER_FORMS: readonly ProviderForm[] = Object.freeze([
  SIMULATOR_PROVIDER_FORM,
  IYZICO_PROVIDER_FORM,
]);
