import { describe, expect, it } from 'vitest';
import {
  documentToDraft,
  draftToDocument,
  localSettingsFlags,
  resolveScopeCurrency,
} from './settings-draft';

describe('settings-draft pure helpers', () => {
  it('round-trips empty and populated settings documents without precision loss', () => {
    const emptyDraft = documentToDraft({}, 'TRY');
    expect(draftToDocument(emptyDraft, 'TRY')).toEqual({ ok: true, document: {} });

    const doc = {
      ordering: {
        enabled: true,
        staffApproval: false,
        notes: false,
        spendLimitMinor: 15050,
        serviceHours: [{ days: [1, 2, 3] as const, open: '09:00', close: '22:00' }],
      },
      payment: {
        methods: ['PAY_LATER'] as const,
        online: true,
        minAmountMinor: 1500,
        timeoutMinutes: 20,
      },
      visit: { mode: 'AUTO' as const, idleMinutes: 45 },
      service: { callWaiter: true },
    };
    const draft = documentToDraft(doc, 'TRY');
    expect(draft.spendMajor).toBe('150.50');
    expect(draft.paymentOnline).toBe('true');
    expect(draft.paymentMinMajor).toBe('15.00');
    expect(draft.paymentTimeoutMinutes).toBe('20');
    expect(draftToDocument(draft, 'TRY')).toEqual({ ok: true, document: doc });
  });

  it('rejects invalid spend limit, payment limits, or non-integer idle minutes', () => {
    const base = documentToDraft({}, 'TRY');
    expect(draftToDocument({ ...base, spendMode: 'set', spendMajor: '-5' }, 'TRY')).toEqual({
      ok: false,
      spendError: 'NEGATIVE',
    });
    expect(draftToDocument({ ...base, paymentMinMajor: '0' }, 'TRY')).toEqual({
      ok: false,
      paymentMinError: 'TOO_SMALL',
    });
    expect(draftToDocument({ ...base, paymentTimeoutMinutes: '3' }, 'TRY')).toEqual({
      ok: false,
      paymentTimeoutError: true,
    });
    expect(draftToDocument({ ...base, paymentTimeoutMinutes: '45' }, 'TRY')).toEqual({
      ok: false,
      paymentTimeoutError: true,
    });
    expect(draftToDocument({ ...base, idleMinutes: '12.5' }, 'TRY')).toEqual({
      ok: false,
      idleError: true,
    });
  });

  it('resolves currency across tenant, branch, area, and point scopes', () => {
    const branches = [
      { id: 'b1', currency: 'EUR' as const },
      { id: 'b2', currency: 'USD' as const },
    ];
    const areas = [{ id: 'a1', branchId: 'b2' }];
    const points = [{ id: 'p1', branchId: 'b2' }];
    expect(resolveScopeCurrency('tenant', 't1', branches, areas, points)).toBe('EUR');
    expect(resolveScopeCurrency('branch', 'b2', branches, areas, points)).toBe('USD');
    expect(resolveScopeCurrency('area', 'a1', branches, areas, points)).toBe('USD');
    expect(resolveScopeCurrency('point', 'p1', branches, areas, points)).toBe('USD');
  });

  it('distinguishes locally defined settings from inherited ones', () => {
    const flags = localSettingsFlags({ ordering: { notes: false } });
    expect(flags.notes).toBe(true);
    expect(flags.orderingEnabled).toBe(false);
    expect(flags.paymentMethods).toBe(false);
    expect(flags.visitMode).toBe(false);
  });
});
