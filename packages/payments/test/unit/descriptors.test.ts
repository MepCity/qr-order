import { PAYMENT_PROVIDERS, PROVIDER_FORMS } from '@qr/domain';
import { describe, expect, it } from 'vitest';
import {
  HOOK_PROFILES,
  IYZICO_HOOK_PROFILE,
  PROVIDER_DESCRIPTORS,
  SIMULATOR_HOOK_PROFILE,
  hookProfile,
  providerDescriptor,
  requiredBuyerFields,
} from '../../src/index.js';
import { IyzicoAdapter, SimulatorAdapter } from '../../src/service.js';
import { credential } from './iyzico-support.js';

/** The providers' descriptors (G4a-fix E): the one list the core asks about a provider. */
describe('provider descriptors', () => {
  it('one per provider with an adapter, built on the panel-safe forms of @qr/domain', () => {
    expect(PROVIDER_DESCRIPTORS.map((d) => d.provider)).toEqual(['SIMULATOR', 'IYZICO']);
    expect(PROVIDER_DESCRIPTORS.map((d) => d.provider)).toEqual(
      PROVIDER_FORMS.map((f) => f.provider),
    );
    for (const [i, descriptor] of PROVIDER_DESCRIPTORS.entries()) {
      const form = PROVIDER_FORMS[i]!;
      expect(PAYMENT_PROVIDERS).toContain(descriptor.provider);
      expect(descriptor.modes).toEqual(form.modes);
      expect(descriptor.credentialFields).toEqual(form.credentialFields);
      expect(descriptor.credentialFields.map((f) => f.name)).toEqual(['merchantId', 'secret']);
    }
    expect(providerDescriptor('PAYTR')).toBeUndefined();
    expect(providerDescriptor('toString')).toBeUndefined();
  });

  it('the hooks profiles and the adapters answer from the descriptors', () => {
    expect(HOOK_PROFILES).toEqual({
      SIMULATOR: SIMULATOR_HOOK_PROFILE,
      IYZICO: IYZICO_HOOK_PROFILE,
    });
    expect(hookProfile('PAYTR')).toBeUndefined();
    expect(new IyzicoAdapter().acknowledge()).toEqual(
      providerDescriptor('IYZICO')?.hookProfile?.reply,
    );
    expect(new SimulatorAdapter({ origin: 'http://127.0.0.1:9' }).acknowledge()).toEqual(
      providerDescriptor('SIMULATOR')?.hookProfile?.reply,
    );
  });

  it('buyer fields only for a mode the provider has', () => {
    const sim = Buffer.from(
      JSON.stringify({ merchantId: 'm', secret: 's', buyerFields: ['name'] }),
    );
    expect(requiredBuyerFields('SIMULATOR', sim, 'TEST')).toEqual(['name']);
    expect(requiredBuyerFields('SIMULATOR', sim, 'LIVE')).toBeNull();
    expect(requiredBuyerFields('SIMULATOR', Buffer.from('[]'), 'TEST')).toBeNull();
    expect(requiredBuyerFields('IYZICO', credential(), 'TEST')).toHaveLength(8);
    expect(requiredBuyerFields('IYZICO', credential(), 'LIVE')).toBeNull();
    expect(providerDescriptor('IYZICO')?.parseCredential(credential(), 'TEST')).not.toBeNull();
    expect(providerDescriptor('IYZICO')?.parseCredential(credential(), 'LIVE')).toBeNull();
    expect(providerDescriptor('SIMULATOR')?.parseCredential(sim, 'TEST')).toEqual({
      buyerFields: ['name'],
    });
  });
});
