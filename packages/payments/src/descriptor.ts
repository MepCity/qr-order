import type { PaymentAccountMode, PaymentProvider, ProviderCredentialField } from '@qr/domain';
import type { BuyerField } from './buyer-fields.js';
import type { HookProfile } from './hook-profile.js';

/** One field a credential check refused, with a static reason (never a value or key). */
export interface CredentialIssue {
  readonly field: string;
  readonly reason: string;
}

/** The outcome of a descriptor's shape check of a submitted credential object. */
export type CredentialCheck =
  | { readonly ok: true; readonly credential: Readonly<Record<string, unknown>> }
  | { readonly ok: false; readonly issues: readonly CredentialIssue[] };

/**
 * What the core knows of one payment provider, without its HTTP client or any secret
 * (docs/tahsilat.md "Yeni sağlayıcı eklemek"): no code outside a provider's own folder names a
 * provider in a condition; it asks the provider's descriptor (PROVIDER_DESCRIPTORS, providers.ts).
 * Client-safe: the main entry, the admin API and the hooks endpoint use it. Provider, modes and
 * credential fields come from the provider's form in @qr/domain (PROVIDER_FORMS), the half the
 * panel reads.
 */
export interface ProviderDescriptor {
  readonly provider: PaymentProvider;
  /** The modes the provider has a verified adapter for; any other is refused (decision 59). */
  readonly modes: readonly PaymentAccountMode[];
  /** The account form's two inputs and their labels. */
  readonly credentialFields: readonly ProviderCredentialField[];
  /** The credential as the provider reads it in `mode`; null when it is not one of its own. */
  parseCredential(raw: Uint8Array, mode: string): object | null;
  /**
   * Optional shape check of the submitted credential object (the admin API's 400 field issues);
   * absent: the credential is passed on as it is and parseCredential/buyerFields judge it.
   */
  readonly checkCredential?: (credential: Record<string, unknown>, mode: string) => CredentialCheck;
  /** What the credential requires of the buyer in `mode`; null when it is not a credential. */
  buyerFields(credential: Uint8Array, mode: string): readonly BuyerField[] | null;
  /** The hooks endpoint's profile; null: its notifications are not taken (404). */
  readonly hookProfile: HookProfile | null;
}
