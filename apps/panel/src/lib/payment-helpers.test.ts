import { FINDING_KINDS, PAYMENT_STATES, PROVIDER_FORMS, REFUND_STATES } from '@qr/domain';
import { describe, expect, it } from 'vitest';
import { CATALOGS } from '../i18n/messages';
import {
  ACCEPTED_PAYMENT_PROVIDERS,
  DEFAULT_PAYMENT_PROVIDER,
  accountBlockedLabelKey,
  buildDayReportCsvUrl,
  credentialLabelKey,
  FINDING_KIND_LABELS,
  findingKindLabelKey,
  findingClosed,
  findingNeedsResolution,
  paymentStateLabelKey,
  providerForm,
  providerLabelKey,
  refundBlockedLabelKey,
  refundStateLabelKey,
} from './payment-helpers';
import type { RefundBlockedReason } from './payment-types';

describe('payment helpers', () => {
  it('builds encoded day-report CSV download URL for UI locale', () => {
    expect(buildDayReportCsvUrl('branch-1', '2026-04-10', 'tr')).toBe(
      '/api/admin/branches/branch-1/day-report.csv?day=2026-04-10&locale=tr',
    );
    expect(buildDayReportCsvUrl('branch-1', '2026-04-10', 'en')).toBe(
      '/api/admin/branches/branch-1/day-report.csv?day=2026-04-10&locale=en',
    );
  });

  it('maps payment states, refund states and blocked reasons to catalog keys', () => {
    for (const s of PAYMENT_STATES) {
      expect(paymentStateLabelKey(s)).toBe(`payments.state.${s}`);
    }
    for (const r of REFUND_STATES) {
      expect(refundStateLabelKey(r)).toBe(`payments.refundState.${r}`);
    }
    expect(accountBlockedLabelKey('UNUSABLE')).toBe('payAccount.blocked.UNUSABLE');
    const blocked: readonly RefundBlockedReason[] = [
      'NOT_CAPTURED',
      'REFUND_IN_PROGRESS',
      'ACCOUNT_UNAVAILABLE',
    ];
    for (const reason of blocked) {
      for (const catalog of Object.values(CATALOGS)) {
        expect(catalog[refundBlockedLabelKey(reason)]).toBeTruthy();
      }
    }
  });

  it('labels exactly the finding kinds the database records, in both catalogues', () => {
    expect(Object.keys(FINDING_KIND_LABELS).sort()).toEqual([...FINDING_KINDS].sort());
    const keys = FINDING_KINDS.map(findingKindLabelKey);
    expect(new Set(keys).size).toBe(FINDING_KINDS.length);
    for (const [locale, catalog] of Object.entries(CATALOGS)) {
      const texts = keys.map((key) => catalog[key]);
      for (const text of texts)
        expect(typeof text === 'string' && text.trim(), locale).toBeTruthy();
      expect(new Set(texts).size, locale).toBe(FINDING_KINDS.length);
    }
  });

  it('sends only an unresolved refund with a refund id to the resolve dialog', () => {
    const unknown = 'UNKNOWN' as const;
    expect(
      findingNeedsResolution({ kind: 'REFUND_UNRESOLVED', refundId: 'f1', refundState: unknown }),
    ).toBe(true);
    expect(
      findingNeedsResolution({ kind: 'REFUND_UNRESOLVED', refundId: null, refundState: null }),
    ).toBe(false);
    for (const kind of FINDING_KINDS.filter((k) => k !== 'REFUND_UNRESOLVED')) {
      expect(findingNeedsResolution({ kind, refundId: 'f1', refundState: unknown })).toBe(false);
    }
  });

  it('closes a REFUND_UNRESOLVED finding once its refund is settled, and only that kind', () => {
    for (const refundState of ['SUCCEEDED', 'FAILED'] as const) {
      const settled = { kind: 'REFUND_UNRESOLVED' as const, refundId: 'f1', refundState };
      expect(findingClosed(settled)).toBe(true);
      expect(findingNeedsResolution(settled)).toBe(false);
    }
    expect(
      findingClosed({ kind: 'REFUND_UNRESOLVED', refundId: 'f1', refundState: 'UNKNOWN' }),
    ).toBe(false);
    for (const kind of FINDING_KINDS.filter((k) => k !== 'REFUND_UNRESOLVED')) {
      expect(findingClosed({ kind, refundId: 'f1', refundState: 'SUCCEEDED' })).toBe(false);
    }
  });

  it('offers the providers, modes and credential labels of the provider forms', () => {
    expect(ACCEPTED_PAYMENT_PROVIDERS).toEqual(PROVIDER_FORMS.map((f) => f.provider));
    expect(DEFAULT_PAYMENT_PROVIDER).toBe('SIMULATOR');
    for (const form of PROVIDER_FORMS) {
      expect(providerForm(form.provider)).toBe(form);
      for (const [locale, catalog] of Object.entries(CATALOGS)) {
        expect(catalog[providerLabelKey(form.provider)], locale).toBeTruthy();
        for (const field of form.credentialFields) {
          // Every label a form names is in both catalogs (no silent fallback).
          expect(credentialLabelKey(form, field.name)).toBe(field.labelKey);
          expect(catalog[credentialLabelKey(form, field.name)], locale).toBeTruthy();
        }
      }
    }
    expect(credentialLabelKey(providerForm('SIMULATOR'), 'secret')).toBe('payAccount.secret');
    expect(credentialLabelKey(providerForm('IYZICO'), 'merchantId')).toBe(
      'payAccount.merchantId.IYZICO',
    );
    expect(
      credentialLabelKey(
        {
          provider: 'PAYTR',
          modes: ['TEST'],
          credentialFields: [{ name: 'secret', labelKey: 'nope' }],
        },
        'secret',
      ),
    ).toBe('payAccount.secret');
  });
});
