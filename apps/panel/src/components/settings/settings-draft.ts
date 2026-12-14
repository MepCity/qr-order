import {
  PAYMENT_MIN_AMOUNT_MINOR,
  PAYMENT_TIMEOUT_MINUTES,
  type Currency,
  type IsoWeekday,
  type PaymentMethod,
  type ServiceWindow,
  type SettingsDocument,
  type VisitMode,
} from '@qr/domain';
import { majorToMinor, minorToMajorInput, type MoneyParseError } from '../../lib/money';

export type TriBool = 'inherit' | 'true' | 'false';
export type SpendMode = 'inherit' | 'none' | 'set';
export type HoursMode = 'inherit' | 'always' | 'custom';

export interface WindowDraft {
  readonly days: readonly IsoWeekday[];
  readonly open: string;
  readonly close: string;
}

export interface SettingsDraft {
  readonly orderingEnabled: TriBool;
  readonly staffApproval: TriBool;
  readonly notes: TriBool;
  readonly spendMode: SpendMode;
  readonly spendMajor: string;
  readonly hoursMode: HoursMode;
  readonly windows: readonly WindowDraft[];
  readonly paymentCustom: boolean;
  readonly paymentMethods: readonly PaymentMethod[];
  readonly paymentOnline: TriBool;
  readonly paymentMinMajor: string;
  readonly paymentTimeoutMinutes: string;
  readonly visitMode: '' | VisitMode;
  readonly idleMinutes: string;
  readonly callWaiter: TriBool;
}

const toTri = (val: boolean | undefined): TriBool =>
  val === undefined ? 'inherit' : val ? 'true' : 'false';

const fromTri = (val: TriBool): boolean | undefined =>
  val === 'inherit' ? undefined : val === 'true';

export function documentToDraft(doc: SettingsDocument, currency: Currency): SettingsDraft {
  const spend = doc.ordering?.spendLimitMinor;
  const hours = doc.ordering?.serviceHours;
  const minAmt = doc.payment?.minAmountMinor;
  const timeout = doc.payment?.timeoutMinutes;
  return {
    orderingEnabled: toTri(doc.ordering?.enabled),
    staffApproval: toTri(doc.ordering?.staffApproval),
    notes: toTri(doc.ordering?.notes),
    spendMode: spend === undefined ? 'inherit' : spend === null ? 'none' : 'set',
    spendMajor: typeof spend === 'number' ? minorToMajorInput(spend, currency) : '',
    hoursMode: hours === undefined ? 'inherit' : hours === null ? 'always' : 'custom',
    windows: hours ? hours.map((w) => ({ days: [...w.days], open: w.open, close: w.close })) : [],
    paymentCustom: doc.payment?.methods !== undefined,
    paymentMethods: doc.payment?.methods ? [...doc.payment.methods] : [],
    paymentOnline: toTri(doc.payment?.online),
    paymentMinMajor: typeof minAmt === 'number' ? minorToMajorInput(minAmt, currency) : '',
    paymentTimeoutMinutes: typeof timeout === 'number' ? String(timeout) : '',
    visitMode: doc.visit?.mode ?? '',
    idleMinutes: doc.visit?.idleMinutes !== undefined ? String(doc.visit.idleMinutes) : '',
    callWaiter: toTri(doc.service?.callWaiter),
  };
}

export type DraftBuildResult =
  | { readonly ok: true; readonly document: SettingsDocument }
  | {
      readonly ok: false;
      readonly spendError?: MoneyParseError;
      readonly paymentMinError?: MoneyParseError;
      readonly paymentTimeoutError?: boolean;
      readonly idleError?: boolean;
    };

export function draftToDocument(draft: SettingsDraft, currency: Currency): DraftBuildResult {
  const ordering: {
    enabled?: boolean;
    staffApproval?: boolean;
    notes?: boolean;
    spendLimitMinor?: number | null;
    serviceHours?: readonly ServiceWindow[] | null;
  } = {};

  const enabled = fromTri(draft.orderingEnabled);
  if (enabled !== undefined) ordering.enabled = enabled;
  const staffApproval = fromTri(draft.staffApproval);
  if (staffApproval !== undefined) ordering.staffApproval = staffApproval;
  const notes = fromTri(draft.notes);
  if (notes !== undefined) ordering.notes = notes;

  if (draft.spendMode === 'none') {
    ordering.spendLimitMinor = null;
  } else if (draft.spendMode === 'set') {
    const parsed = majorToMinor(draft.spendMajor, currency);
    if (!parsed.ok) return { ok: false, spendError: parsed.reason };
    ordering.spendLimitMinor = parsed.minor;
  }

  if (draft.hoursMode === 'always') {
    ordering.serviceHours = null;
  } else if (draft.hoursMode === 'custom') {
    ordering.serviceHours = draft.windows.map((w) => ({
      days: [...w.days].sort((a, b) => a - b),
      open: w.open.trim(),
      close: w.close.trim(),
    }));
  }

  const payment: {
    methods?: readonly PaymentMethod[];
    online?: boolean;
    minAmountMinor?: number;
    timeoutMinutes?: number;
  } = {};
  if (draft.paymentCustom) payment.methods = [...draft.paymentMethods];
  const online = fromTri(draft.paymentOnline);
  if (online !== undefined) payment.online = online;
  if (draft.paymentMinMajor.trim() !== '') {
    const parsed = majorToMinor(draft.paymentMinMajor, currency);
    if (!parsed.ok) return { ok: false, paymentMinError: parsed.reason };
    if (parsed.minor < PAYMENT_MIN_AMOUNT_MINOR.min)
      return { ok: false, paymentMinError: 'TOO_SMALL' };
    if (parsed.minor > PAYMENT_MIN_AMOUNT_MINOR.max)
      return { ok: false, paymentMinError: 'TOO_LARGE' };
    payment.minAmountMinor = parsed.minor;
  }
  if (draft.paymentTimeoutMinutes.trim() !== '') {
    const raw = draft.paymentTimeoutMinutes.trim();
    const num = Number.parseInt(raw, 10);
    if (
      !/^\d+$/.test(raw) ||
      !Number.isSafeInteger(num) ||
      num < PAYMENT_TIMEOUT_MINUTES.min ||
      num > PAYMENT_TIMEOUT_MINUTES.max
    ) {
      return { ok: false, paymentTimeoutError: true };
    }
    payment.timeoutMinutes = num;
  }

  const visit: { mode?: VisitMode; idleMinutes?: number } = {};
  if (draft.visitMode) visit.mode = draft.visitMode;
  if (draft.idleMinutes.trim() !== '') {
    const num = Number.parseInt(draft.idleMinutes.trim(), 10);
    if (!/^\d+$/.test(draft.idleMinutes.trim()) || !Number.isSafeInteger(num)) {
      return { ok: false, idleError: true };
    }
    visit.idleMinutes = num;
  }

  const callWaiter = fromTri(draft.callWaiter);

  const document: SettingsDocument = {
    ...(Object.keys(ordering).length > 0 ? { ordering } : {}),
    ...(Object.keys(payment).length > 0 ? { payment } : {}),
    ...(Object.keys(visit).length > 0 ? { visit } : {}),
    ...(callWaiter !== undefined ? { service: { callWaiter } } : {}),
  };

  return { ok: true, document };
}

export const SETTINGS_DIFF_KEYS = [
  'orderingEnabled',
  'staffApproval',
  'notes',
  'spendMode',
  'spendMajor',
  'hoursMode',
  'windows',
  'paymentCustom',
  'paymentMethods',
  'paymentOnline',
  'paymentMinMajor',
  'paymentTimeoutMinutes',
  'visitMode',
  'idleMinutes',
  'callWaiter',
] as const;

export function resolveScopeCurrency(
  scope: 'tenant' | 'branch' | 'area' | 'point',
  nodeId: string,
  branches: readonly { readonly id: string; readonly currency: Currency }[],
  areas: readonly { readonly id: string; readonly branchId: string }[],
  points: readonly { readonly id: string; readonly branchId: string }[],
): Currency {
  if (scope === 'branch') return branches.find((b) => b.id === nodeId)?.currency ?? 'TRY';
  if (scope === 'area') {
    const area = areas.find((a) => a.id === nodeId);
    return branches.find((b) => b.id === area?.branchId)?.currency ?? 'TRY';
  }
  if (scope === 'point') {
    const point = points.find((p) => p.id === nodeId);
    return branches.find((b) => b.id === point?.branchId)?.currency ?? 'TRY';
  }
  return branches[0]?.currency ?? 'TRY';
}

/** Reports whether each resolved setting comes from this scope's own document or is inherited. */
export function localSettingsFlags(doc: SettingsDocument) {
  return {
    orderingEnabled: doc.ordering?.enabled !== undefined,
    staffApproval: doc.ordering?.staffApproval !== undefined,
    notes: doc.ordering?.notes !== undefined,
    spendLimit: doc.ordering?.spendLimitMinor !== undefined,
    serviceHours: doc.ordering?.serviceHours !== undefined,
    paymentMethods: doc.payment?.methods !== undefined,
    paymentOnline: doc.payment?.online !== undefined,
    paymentMinAmount: doc.payment?.minAmountMinor !== undefined,
    paymentTimeout: doc.payment?.timeoutMinutes !== undefined,
    visitMode: doc.visit?.mode !== undefined,
    idleMinutes: doc.visit?.idleMinutes !== undefined,
    callWaiter: doc.service?.callWaiter !== undefined,
  };
}
