import { IYZICO_PROVIDER_FORM } from '@qr/domain';
import type { ProviderDescriptor } from '../descriptor.js';
import type { HookProfile } from '../hook-profile.js';
import { IYZICO_BUYER_FIELDS, parseIyzicoCredential } from './credential.js';

/**
 * iyzico's notification (HPP format, docs/tahsilat.md "G4a"): a small JSON object signed in the
 * X-IYZ-SIGNATURE-V3 header; any 2xx is an acknowledgement.
 */
export const IYZICO_HOOK_PROFILE: HookProfile = Object.freeze({
  headers: Object.freeze(['x-iyz-signature-v3']),
  reply: Object.freeze({ status: 200, contentType: 'text/plain; charset=utf-8', body: 'OK' }),
  bodyLimit: 8 * 1024,
});

/** iyzico in sandbox only: TEST, sandbox keys, all eight buyer fields (credential.ts). */
export const IYZICO_DESCRIPTOR: ProviderDescriptor = Object.freeze({
  ...IYZICO_PROVIDER_FORM,
  parseCredential: (raw: Uint8Array, mode: string) => parseIyzicoCredential(raw, mode),
  buyerFields: (credential: Uint8Array, mode: string) =>
    parseIyzicoCredential(credential, mode) ? IYZICO_BUYER_FIELDS : null,
  hookProfile: IYZICO_HOOK_PROFILE,
});
