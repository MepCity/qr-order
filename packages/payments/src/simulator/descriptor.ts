import { SIMULATOR_PROVIDER_FORM } from '@qr/domain';
import {
  BUYER_FIELDS,
  isBuyerField,
  credentialBuyerFields,
  type BuyerField,
} from '../buyer-fields.js';
import type { CredentialCheck, CredentialIssue, ProviderDescriptor } from '../descriptor.js';
import type { HookProfile } from '../hook-profile.js';

/**
 * The simulator's descriptor: plain data and pure functions only (the main entry reaches this
 * file and nothing else of this folder). Its notification is a few hundred bytes.
 */
export const SIMULATOR_HOOK_PROFILE: HookProfile = Object.freeze({
  headers: Object.freeze(['x-sim-signature']),
  reply: Object.freeze({ status: 200, contentType: 'text/plain; charset=utf-8', body: 'OK' }),
  bodyLimit: 2 * 1024,
});

/**
 * The credential's own list of buyer fields, read as the admin API always has: a JSON object
 * whose `buyerFields` is absent (none) or a list of distinct known fields. The adapter checks the
 * merchant and secret formats on top (simulator/protocol.ts).
 */
function parse(raw: Uint8Array, mode: string) {
  if (!SIMULATOR_PROVIDER_FORM.modes.includes(mode as 'TEST')) return null;
  try {
    const value: unknown = JSON.parse(Buffer.from(raw).toString('utf8'));
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
    const buyerFields = credentialBuyerFields((value as Record<string, unknown>).buyerFields);
    return buyerFields ? { buyerFields } : null;
  } catch {
    return null;
  }
}

const MERCHANT = /^sim_[A-Za-z0-9]{16}$/;
const SECRET = /^[A-Za-z0-9_-]{43}$/;

/**
 * The admin API's check of a submitted credential: TEST only, the known keys, the merchant and
 * secret formats and a list of distinct known buyer fields. Static reasons only.
 */
function check(credential: Record<string, unknown>, mode: string): CredentialCheck {
  if (mode !== 'TEST')
    return {
      ok: false,
      issues: [{ field: 'mode', reason: 'simulator accounts must use TEST mode' }],
    };
  const issues: CredentialIssue[] = [];
  for (const key of Object.keys(credential)) {
    if (key !== 'merchantId' && key !== 'secret' && key !== 'buyerFields') {
      issues.push({ field: 'credential', reason: 'unknown credential field' });
      break;
    }
  }
  const { merchantId, secret, buyerFields } = credential;
  if (typeof merchantId !== 'string' || !MERCHANT.test(merchantId))
    issues.push({ field: 'credential.merchantId', reason: 'invalid format' });
  if (typeof secret !== 'string' || !SECRET.test(secret))
    issues.push({ field: 'credential.secret', reason: 'invalid format' });
  let parsed: BuyerField[] | undefined;
  if (buyerFields !== undefined) {
    if (!Array.isArray(buyerFields) || buyerFields.length > BUYER_FIELDS.length) {
      issues.push({ field: 'credential.buyerFields', reason: 'invalid buyer fields list' });
    } else {
      const seen: BuyerField[] = [];
      for (const entry of buyerFields) {
        if (!isBuyerField(entry) || seen.includes(entry)) {
          issues.push({ field: 'credential.buyerFields', reason: 'invalid buyer fields list' });
          break;
        }
        seen.push(entry);
      }
      parsed = seen;
    }
  }
  if (issues.length > 0) return { ok: false, issues };
  return {
    ok: true,
    credential: {
      merchantId,
      secret,
      ...(parsed && parsed.length > 0 ? { buyerFields: parsed } : {}),
    },
  };
}

export const SIMULATOR_DESCRIPTOR: ProviderDescriptor = Object.freeze({
  ...SIMULATOR_PROVIDER_FORM,
  parseCredential: parse,
  checkCredential: check,
  buyerFields: (credential: Uint8Array, mode: string) =>
    parse(credential, mode)?.buyerFields ?? null,
  hookProfile: SIMULATOR_HOOK_PROFILE,
});
