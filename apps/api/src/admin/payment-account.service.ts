import type { PaymentAccountMode, PaymentProvider } from '@qr/domain';
import {
  credentialFingerprint,
  hookProfile,
  providerDescriptor,
  requiredBuyerFields,
  seal,
  type BuyerField,
  type PublicSealingKey,
} from '@qr/payments';
import { ApiError, conflict, notFound } from '../errors.js';
import { callOp, type VersionedEntity } from './operations-validation.js';
import { parsePaymentAccountBody } from './payments-validation.js';
import { parseIfMatch } from './preconditions.js';
import type { StaffDatabase } from './staff-database.js';
import { requirePermission } from './staff-errors.js';

interface RawPaymentAccount {
  readonly id: string;
  readonly version: number;
  readonly provider: PaymentProvider;
  readonly mode: PaymentAccountMode;
  readonly keyVersion: number;
  readonly credentialVersion: number;
  readonly buyerFields: readonly BuyerField[];
  readonly fingerprint: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly disabledAt: string | null;
  readonly credentialPurged: boolean;
  readonly enabled: boolean;
  readonly receivedEvents: number;
  readonly reconciledThrough: string | null;
  readonly unusableAt: string | null;
}

export type AccountBlockedReason =
  'DISABLED' | 'CREDENTIAL_PURGED' | 'PLATFORM_DISABLED' | 'UNUSABLE';

export interface PaymentAccountDto extends RawPaymentAccount, VersionedEntity {
  readonly status: 'ACTIVE' | 'DISABLED';
  readonly usable: boolean;
  readonly blockedReason: AccountBlockedReason | null;
  /** Where the provider is told to notify: `{hook base}/v1/hooks/payments/{id}`; else null. */
  readonly hookUrl: string | null;
}

export interface PaymentAccountSummaryDto {
  readonly account: PaymentAccountDto | null;
  readonly history: readonly PaymentAccountDto[];
}

function shapeAccount(raw: RawPaymentAccount, hookBase: string | null): PaymentAccountDto {
  let blockedReason: AccountBlockedReason | null = null;
  if (raw.disabledAt !== null) blockedReason = 'DISABLED';
  else if (raw.credentialPurged) blockedReason = 'CREDENTIAL_PURGED';
  else if (!raw.enabled) blockedReason = 'PLATFORM_DISABLED';
  // A failure counts only if it is newer than the credentials: after a rotation the account is
  // usable again until the provider refuses the new ones (an ACCOUNT_UNUSABLE finding).
  else if (raw.unusableAt !== null && Date.parse(raw.unusableAt) > Date.parse(raw.updatedAt))
    blockedReason = 'UNUSABLE';
  return {
    ...raw,
    status: raw.disabledAt === null ? 'ACTIVE' : 'DISABLED',
    usable: blockedReason === null,
    blockedReason,
    hookUrl:
      hookBase !== null && hookProfile(raw.provider) !== undefined
        ? `${hookBase}/v1/hooks/payments/${raw.id}`
        : null,
  };
}

const versionMismatch = () => new ApiError(412, 'VERSION_MISMATCH');

function constraintOf(error: unknown): string | undefined {
  if (error instanceof Error && 'constraint' in error && typeof error.constraint === 'string')
    return error.constraint;
  return undefined;
}

/**
 * Payment account management (OWNER only, `payments.configure`). Credentials are validated per
 * provider, sealed with the payments public key (`purpose: 'credential'`, bound to tenant,
 * provider, mode and `credentialVersion`) and never returned, logged or echoed in errors.
 */
export class PaymentAccountService {
  constructor(
    private readonly db: StaffDatabase,
    private readonly publicKey: PublicSealingKey | null,
    private readonly hookBase: string | null = null,
  ) {}

  get(token: string | undefined, correlation?: string): Promise<PaymentAccountSummaryDto> {
    return this.db.withStaff(token, correlation, async (db, context) => {
      requirePermission(context, 'payments.configure');
      const raw = await callOp<readonly RawPaymentAccount[]>(
        db,
        'SELECT ledger.list_payment_accounts() AS r',
        [],
      );
      const shaped = raw.map((item) => shapeAccount(item, this.hookBase));
      const active = shaped.find((item) => item.status === 'ACTIVE') ?? null;
      const history = shaped.filter((item) => item.status === 'DISABLED');
      return { account: active, history };
    });
  }

  /**
   * Sets the tenant's account. When one is active, `If-Match` must carry its version (428 without,
   * 412 VERSION_MISMATCH when stale); with none, `If-Match` is not sent (412 if it is). A
   * concurrent write that took the credential version first is 409 TRY_AGAIN.
   */
  set(
    token: string | undefined,
    ifMatch: string | undefined,
    rawBody: unknown,
    correlation?: string,
  ): Promise<PaymentAccountDto> {
    return this.db.withStaff(token, correlation, async (db, context) => {
      requirePermission(context, 'payments.configure');
      const tenantId = context.tenantId;
      if (tenantId === null) throw notFound('NOT_FOUND');
      const input = parsePaymentAccountBody(rawBody);
      if (this.publicKey === null) throw new ApiError(503, 'PAYMENTS_UNAVAILABLE');
      // Providers and modes without a verified adapter are refused (decision 59): the provider's
      // descriptor names its modes (iyzico: TEST only, G4a; PAYTR has none yet). Whether the
      // platform has the provider on is the database's answer (payment_accounts_provider_disabled,
      // 409 PROVIDER_DISABLED).
      const descriptor = providerDescriptor(input.provider);
      if (!descriptor?.modes.includes(input.mode)) throw conflict('PROVIDER_DISABLED');
      const existing = await callOp<readonly RawPaymentAccount[]>(
        db,
        'SELECT ledger.list_payment_accounts() AS r',
        [],
      );
      const active = existing.find((item) => item.disabledAt === null);
      if (active) {
        if (parseIfMatch(ifMatch) !== active.version) throw versionMismatch();
      } else if (ifMatch !== undefined && ifMatch.trim() !== '') {
        throw versionMismatch();
      }
      const maxVersion = existing
        .filter((item) => item.provider === input.provider && item.mode === input.mode)
        .reduce((highest, item) => Math.max(highest, item.credentialVersion), 0);
      const credentialVersion = maxVersion + 1;
      const credBytes = Buffer.from(JSON.stringify(input.credential), 'utf8');
      try {
        // The descriptor's reading of the credential (iyzico: sandbox keys only).
        const buyerFields = requiredBuyerFields(input.provider, credBytes, input.mode);
        if (buyerFields === null) {
          throw new ApiError(400, 'INVALID_REQUEST', {
            fields: [{ field: 'credential', reason: 'invalid credential' }],
          });
        }
        const sealed = seal(this.publicKey, credBytes, {
          purpose: 'credential',
          tenantId,
          provider: input.provider,
          mode: input.mode,
          credentialVersion,
        });
        const fingerprint = credentialFingerprint(tenantId, input.provider, input.mode, credBytes);
        const saved = await callOp<RawPaymentAccount>(
          db,
          'SELECT ledger.set_payment_account($1, $2, $3::bytea, $4::integer, $5, $6::integer, $7::text[]) AS r',
          [
            input.provider,
            input.mode,
            sealed,
            this.publicKey.version,
            fingerprint,
            credentialVersion,
            [...buyerFields],
          ],
        ).catch((error: unknown) => {
          // Another write of the tenant took this credential version while this one waited for
          // the account's lock: the client reads the account again and retries.
          if (constraintOf(error) === 'payment_accounts_credential_version')
            throw new ApiError(409, 'TRY_AGAIN', undefined, 1);
          throw error;
        });
        return shapeAccount(saved, this.hookBase);
      } finally {
        credBytes.fill(0);
      }
    });
  }

  disable(
    token: string | undefined,
    ifMatch: string | undefined,
    correlation?: string,
  ): Promise<PaymentAccountDto> {
    return this.db.withStaff(token, correlation, async (db, context) => {
      requirePermission(context, 'payments.configure');
      const expectedVersion = parseIfMatch(ifMatch);
      const existing = await callOp<readonly RawPaymentAccount[]>(
        db,
        'SELECT ledger.list_payment_accounts() AS r',
        [],
      );
      const active = existing.find((item) => item.disabledAt === null);
      if (!active) throw notFound('NOT_FOUND');
      const disabled = await callOp<RawPaymentAccount>(
        db,
        'SELECT ledger.disable_payment_account($1::uuid, $2::integer) AS r',
        [active.id, expectedVersion],
      );
      return shapeAccount(disabled, this.hookBase);
    });
  }
}
