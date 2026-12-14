import type {
  Currency,
  IsoWeekday,
  PaymentMethod,
  ServiceWindow,
  SettingsDocument,
  VisitMode,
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
  readonly visitMode: '' | VisitMode;
  readonly idleMinutes: string;
  readonly callWaiter: TriBool;
}

const toTri = (val: boolean | undefined): TriBool =>
  val === undefined ? 'inherit' : val ? 'true' : 'false';

const fromTri = (val: TriBool): boolean | undefined =>
  val === 'inherit' ? undefined : val === 'true';

export function documentToDraft(doc: SettingsDocument): SettingsDraft {
  const spend = doc.ordering?.spendLimitMinor;
  const hours = doc.ordering?.serviceHours;
  return {
    orderingEnabled: toTri(doc.ordering?.enabled),
    staffApproval: toTri(doc.ordering?.staffApproval),
    notes: toTri(doc.ordering?.notes),
    spendMode: spend === undefined ? 'inherit' : spend === null ? 'none' : 'set',
    spendMajor: typeof spend === 'number' ? minorToMajorInput(spend) : '',
    hoursMode: hours === undefined ? 'inherit' : hours === null ? 'always' : 'custom',
    windows: hours ? hours.map((w) => ({ days: [...w.days], open: w.open, close: w.close })) : [],
    paymentCustom: doc.payment?.methods !== undefined,
    paymentMethods: doc.payment?.methods ? [...doc.payment.methods] : [],
    visitMode: doc.visit?.mode ?? '',
    idleMinutes: doc.visit?.idleMinutes !== undefined ? String(doc.visit.idleMinutes) : '',
    callWaiter: toTri(doc.service?.callWaiter),
  };
}

export type DraftBuildResult =
  | { readonly ok: true; readonly document: SettingsDocument }
  | { readonly ok: false; readonly spendError?: MoneyParseError; readonly idleError?: boolean };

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
    ...(draft.paymentCustom ? { payment: { methods: [...draft.paymentMethods] } } : {}),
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
  'visitMode',
  'idleMinutes',
  'callWaiter',
] as const;
