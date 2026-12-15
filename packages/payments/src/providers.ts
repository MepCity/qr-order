import type { BuyerField } from './buyer-fields.js';
import type { ProviderDescriptor } from './descriptor.js';
import { IYZICO_DESCRIPTOR } from './iyzico/descriptor.js';
import { SIMULATOR_DESCRIPTOR } from './simulator/descriptor.js';

/**
 * Every provider the system knows (decision 59: a provider without a descriptor and an adapter
 * does not exist for it): the one list the core asks. A new provider adds its line here
 * (docs/tahsilat.md "Yeni sağlayıcı eklemek").
 */
export const PROVIDER_DESCRIPTORS: readonly ProviderDescriptor[] = Object.freeze([
  SIMULATOR_DESCRIPTOR,
  IYZICO_DESCRIPTOR,
]);

/** The descriptor of a provider by its database name; undefined when it has none. */
export function providerDescriptor(provider: string): ProviderDescriptor | undefined {
  return PROVIDER_DESCRIPTORS.find((descriptor) => descriptor.provider === provider);
}

/**
 * What the credential of `provider` in `mode` requires of the buyer (docs/tahsilat.md "G2b için
 * kesin kurallar"); null when the credential is not one of the provider's, or the provider and
 * mode have no descriptor (decision 59). The admin API learns the fields here before sealing the
 * credential; the payments service's adapter decides the same from the same credential.
 */
export function requiredBuyerFields(
  provider: string,
  credential: Uint8Array,
  mode: string,
): readonly BuyerField[] | null {
  const descriptor = providerDescriptor(provider);
  if (!descriptor || !descriptor.modes.some((known) => known === mode)) return null;
  return descriptor.buyerFields(credential, mode);
}
