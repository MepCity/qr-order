import {
  PROVIDER_FORMS,
  type FindingKind,
  type PaymentProvider,
  type PaymentState,
  type ProviderCredentialField,
  type ProviderForm,
  type RefundState,
} from '@qr/domain';
import { CATALOGS, FALLBACK_UI, type MessageKey } from '../i18n/messages';
import type { AccountBlockedReason, RefundBlockedReason } from './payment-types';

/**
 * The providers the panel offers, with their modes and credential labels: PROVIDER_FORMS of
 * @qr/domain, the panel-safe half of the providers' descriptors (@qr/payments, which the panel
 * does not depend on). The API refuses anything else (decision 59).
 */
export const ACCEPTED_PAYMENT_PROVIDERS: readonly PaymentProvider[] = PROVIDER_FORMS.map(
  (form) => form.provider,
);

/** The provider the form starts with: the first offered. */
export const DEFAULT_PAYMENT_PROVIDER: PaymentProvider = (PROVIDER_FORMS[0] as ProviderForm)
  .provider;

const isMessageKey = (key: string): key is MessageKey =>
  Object.hasOwn(CATALOGS[FALLBACK_UI] ?? {}, key);

/** The form of an offered provider (the first one for anything else). */
export function providerForm(provider: PaymentProvider): ProviderForm {
  return (
    PROVIDER_FORMS.find((form) => form.provider === provider) ?? (PROVIDER_FORMS[0] as ProviderForm)
  );
}

/** The provider's name in the panel's catalog (payAccount.provider.*). */
export function providerLabelKey(provider: PaymentProvider): MessageKey {
  const key = `payAccount.provider.${provider}`;
  return isMessageKey(key) ? key : 'payAccount.field.provider';
}

/** The label of one credential input, as the provider's form names it (default keys otherwise). */
export function credentialLabelKey(
  form: ProviderForm,
  name: ProviderCredentialField['name'],
): MessageKey {
  const key = form.credentialFields.find((field) => field.name === name)?.labelKey;
  return key !== undefined && isMessageKey(key) ? key : `payAccount.${name}`;
}

/** The proxied CSV path of a branch's day-end report for the day the screen shows. */
export function buildDayReportCsvUrl(
  branchId: string,
  businessDay: string,
  locale: string,
): string {
  const qs = new URLSearchParams({ day: businessDay, locale });
  return `/api/admin/branches/${encodeURIComponent(branchId)}/day-report.csv?${qs.toString()}`;
}

/** Maps a payment state to its catalog label key. */
export function paymentStateLabelKey(state: PaymentState): MessageKey {
  return `payments.state.${state}`;
}

/** Maps a refund state to its catalog label key. */
export function refundStateLabelKey(state: RefundState): MessageKey {
  return `payments.refundState.${state}`;
}

/** Maps a payment account blockedReason to its catalog label key. */
export function accountBlockedLabelKey(reason: AccountBlockedReason): MessageKey {
  return `payAccount.blocked.${reason}`;
}

/**
 * Every finding kind the database records (FINDING_KINDS in @qr/domain) and its label. The
 * `Record<FindingKind, …>` type makes a new kind a compile error here until it has a label.
 */
export const FINDING_KIND_LABELS: Readonly<Record<FindingKind, MessageKey>> = {
  MISSING_PROVIDER: 'finding.kind.MISSING_PROVIDER',
  MISSING_LOCAL: 'finding.kind.MISSING_LOCAL',
  AMOUNT_MISMATCH: 'finding.kind.AMOUNT_MISMATCH',
  CURRENCY_MISMATCH: 'finding.kind.CURRENCY_MISMATCH',
  STATE_MISMATCH: 'finding.kind.STATE_MISMATCH',
  INVALID_EVENTS: 'finding.kind.INVALID_EVENTS',
  REFERENCE_CONFLICT: 'finding.kind.REFERENCE_CONFLICT',
  REFUND_STUCK: 'finding.kind.REFUND_STUCK',
  ACCOUNT_UNUSABLE: 'finding.kind.ACCOUNT_UNUSABLE',
  REFUND_UNRESOLVED: 'finding.kind.REFUND_UNRESOLVED',
  HOOK_BACKLOG: 'finding.kind.HOOK_BACKLOG',
  DUPLICATE_PROVIDER_REF: 'finding.kind.DUPLICATE_PROVIDER_REF',
  PROVIDER_PENDING_STALE: 'finding.kind.PROVIDER_PENDING_STALE',
  RECONCILIATION_GAP: 'finding.kind.RECONCILIATION_GAP',
  PROVIDER_DATA_MISSING: 'finding.kind.PROVIDER_DATA_MISSING',
  PROVIDER_RECHECK_UNRESOLVED: 'finding.kind.PROVIDER_RECHECK_UNRESOLVED',
};

/** Maps a reconciliation finding kind to its catalog label key. */
export function findingKindLabelKey(kind: FindingKind): MessageKey {
  return FINDING_KIND_LABELS[kind];
}

/** What the finding helpers read: its kind, its refund and that refund's state now. */
interface FindingRefund {
  readonly kind: FindingKind;
  readonly refundId: string | null;
  readonly refundState: RefundState | null;
}

/** A finding staff act on by resolving its refund by hand (decision 60): still UNKNOWN. */
export function findingNeedsResolution(
  finding: FindingRefund,
): finding is FindingRefund & { readonly kind: 'REFUND_UNRESOLVED'; readonly refundId: string } {
  return (
    finding.kind === 'REFUND_UNRESOLVED' &&
    finding.refundId !== null &&
    finding.refundState === 'UNKNOWN'
  );
}

/** A REFUND_UNRESOLVED finding whose refund is settled now (by staff or the provider). */
export function findingClosed(finding: FindingRefund): boolean {
  return (
    finding.kind === 'REFUND_UNRESOLVED' &&
    finding.refundState !== null &&
    finding.refundState !== 'UNKNOWN'
  );
}

/** Why the refund control is unavailable, as the API reports it. */
export function refundBlockedLabelKey(reason: RefundBlockedReason): MessageKey {
  return `payments.refundBlocked.${reason}`;
}
