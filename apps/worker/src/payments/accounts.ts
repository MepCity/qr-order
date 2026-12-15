import { createHash } from 'node:crypto';
import {
  OpenError,
  open,
  type BoundProvider,
  type BuyerField,
  type PrivateSealingKey,
  type ProviderAdapter,
  type ProviderRegistry,
} from '@qr/payments/service';

/** The columns of a claimed row that name its account. */
export interface AccountRow {
  readonly tenant_id: string;
  readonly account_id: string;
  readonly provider: string;
  readonly account_mode: string;
  readonly credential: Buffer | null;
  readonly key_version: number | null;
  readonly credential_version: number | null;
}

export interface Bound {
  readonly ok: true;
  readonly adapter: ProviderAdapter;
  readonly provider: BoundProvider;
  /** What the credential requires of the buyer (the adapter reads it from the credential). */
  readonly buyerFields: readonly BuyerField[];
}

export type Binding =
  | Bound
  | {
      readonly ok: false;
      readonly reason:
        'NO_ADAPTER' | 'NO_CREDENTIAL' | 'CREDENTIAL_UNREADABLE' | 'CREDENTIAL_REFUSED';
    };

/**
 * Opens an account's credential once and keeps the bound provider (and with it the account's
 * HTTP client and breaker) until the sealed credential or its version changes (rotation). The
 * credential is opened under its credential version (docs/tahsilat.md "Mühürleme"): a blob
 * sealed for another version does not open (CREDENTIAL_UNREADABLE). The opened credential lives
 * only inside the adapter's binding; it is never logged or returned. A binding that fails is
 * final for the item that needed it (decision 59): see unusable() in context.ts.
 */
export class Accounts {
  private readonly bound = new Map<string, { digest: string; binding: Binding }>();

  constructor(
    private readonly registry: ProviderRegistry,
    private readonly keys: ReadonlyMap<number, PrivateSealingKey>,
  ) {}

  /** The adapter's sessionOutlivesMs (null without an adapter): see ProviderAdapter. */
  sessionOutlivesMs(provider: string, mode: string): number | null {
    return this.registry.get(provider, mode)?.sessionOutlivesMs ?? null;
  }

  bind(row: AccountRow): Binding {
    const adapter = this.registry.get(row.provider, row.account_mode);
    if (!adapter) return { ok: false, reason: 'NO_ADAPTER' };
    if (!row.credential || row.key_version === null || row.credential_version === null)
      return { ok: false, reason: 'NO_CREDENTIAL' };
    const digest =
      row.credential_version +
      ':' +
      createHash('sha256').update(row.credential).digest('base64url');
    const known = this.bound.get(row.account_id);
    if (known?.digest === digest) return known.binding;
    let binding: Binding;
    try {
      const credential = open(
        this.keys,
        row.credential,
        {
          purpose: 'credential',
          tenantId: row.tenant_id,
          provider: row.provider,
          mode: row.account_mode,
          credentialVersion: row.credential_version,
        },
        row.key_version,
      );
      const provider = adapter.bind(credential, row.account_id);
      const buyerFields = adapter.requiredBuyerFields(credential);
      credential.fill(0);
      binding =
        provider && buyerFields
          ? { ok: true, adapter, provider, buyerFields }
          : { ok: false, reason: 'CREDENTIAL_REFUSED' };
    } catch (error) {
      if (!(error instanceof OpenError)) throw error;
      binding = { ok: false, reason: 'CREDENTIAL_UNREADABLE' };
    }
    this.bound.set(row.account_id, { digest, binding });
    return binding;
  }
}
