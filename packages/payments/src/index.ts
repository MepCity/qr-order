/**
 * @qr/payments: what any process may use. Sealing with the public key (the API seals provider
 * credentials, buyer data and raw notifications), key formats, the credential fingerprint, the
 * buyer fields a credential requires and the hooks endpoint's provider profiles. Opening a sealed blob, the adapters and their HTTP
 * client are in `@qr/payments/service` (the payments service only); the simulator's server is
 * in `@qr/payments/simulator`. The API, the panel and the storefront never import either
 * (lint rule and test/unit/boundary.test.ts).
 */
export {
  SealingKeyError,
  generateSealingKeyPair,
  parsePublicKey,
  publicKeyOf,
  type GeneratedKeyPair,
  type PublicSealingKey,
} from './keys.js';
export {
  SEAL_OVERHEAD,
  seal,
  sealedKeyVersion,
  type SealContext,
  type SealPurpose,
} from './seal.js';
export { credentialFingerprint } from './digest.js';
export {
  HOOK_BODY_LIMIT,
  HOOK_PROFILES,
  SIMULATOR_HOOK_PROFILE,
  encodeEnvelope,
  envelopeDigest,
  hookProfile,
  type HookProfile,
  type HookReply,
} from './hooks.js';
export {
  BUYER_FIELDS,
  isBuyerField,
  requiredBuyerFields,
  type BuyerField,
} from './buyer-fields.js';
