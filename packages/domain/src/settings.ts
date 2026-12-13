import { MIN_UNIT_PRICE_MINOR } from './limits.js';
import { isPaymentMethod, type PaymentMethod } from './payment.js';
import { isWithinServiceHours, serviceHoursIssues, type ServiceWindow } from './service-hours.js';

/** Settings levels from the root to the leaf. Each node has at most one document. */
export const SETTINGS_LEVELS = Object.freeze(['TENANT', 'BRANCH', 'AREA', 'POINT'] as const);
export type SettingsLevel = (typeof SETTINGS_LEVELS)[number];

export const VISIT_MODES = Object.freeze(['AUTO', 'STAFF', 'STAY'] as const);
export type VisitMode = (typeof VISIT_MODES)[number];

export const IDLE_MINUTES = Object.freeze({ min: 5, max: 24 * 60 } as const);
/** rounds and lines store 32-bit amounts; a limit above that could never be reached. */
const MAX_SPEND_LIMIT_MINOR = 2_147_483_647;

/**
 * One settings document as stored for a tenant, branch, area or service point. Every key is
 * optional: an omitted key inherits from the level above. `null` explicitly clears an inherited
 * value (no spend limit, no service hours = always open).
 */
export interface SettingsDocument {
  readonly ordering?: {
    readonly enabled?: boolean;
    /** Stored and snapshotted; staff approval flow arrives with stage E. */
    readonly staffApproval?: boolean;
    /** Whether guests may add line and round notes. */
    readonly notes?: boolean;
    /** Upper bound for the sum of all rounds in one visit, in minor units. */
    readonly spendLimitMinor?: number | null;
    readonly serviceHours?: readonly ServiceWindow[] | null;
  };
  readonly payment?: {
    /** Allow-list. A lower level may only narrow what the levels above allow. */
    readonly methods?: readonly PaymentMethod[];
  };
  /** Stored and validated; the visit lifecycle that uses it arrives with stage B2. */
  readonly visit?: {
    readonly mode?: VisitMode;
    readonly idleMinutes?: number;
  };
  /** Stored and snapshotted; the waiter call feature arrives with stage E. */
  readonly service?: {
    readonly callWaiter?: boolean;
  };
}

export interface SettingsLayer {
  readonly level: SettingsLevel;
  /** The node the document belongs to; part of the settings version. */
  readonly scopeId: string;
  readonly document: SettingsDocument;
}

export interface ResolvedSettings {
  readonly ordering: {
    readonly enabled: boolean;
    readonly staffApproval: boolean;
    readonly notes: boolean;
    readonly spendLimitMinor: number | null;
    readonly serviceHours: readonly ServiceWindow[] | null;
  };
  readonly payment: { readonly methods: readonly PaymentMethod[] };
  readonly visit: { readonly mode: VisitMode; readonly idleMinutes: number };
  readonly service: { readonly callWaiter: boolean };
}

/**
 * Values used when no level sets a key. Payment methods have no default: a tenant that lists none
 * cannot take orders. Visits default to staff-opened, the mode that never opens one by itself.
 */
export const SETTINGS_DEFAULTS: ResolvedSettings = Object.freeze({
  ordering: Object.freeze({
    enabled: true,
    staffApproval: false,
    notes: true,
    spendLimitMinor: null,
    serviceHours: null,
  }),
  payment: Object.freeze({ methods: Object.freeze([]) }),
  visit: Object.freeze({ mode: 'STAFF', idleMinutes: 90 }),
  service: Object.freeze({ callWaiter: false }),
});

export type SettingsParseResult =
  | { readonly ok: true; readonly document: SettingsDocument }
  | { readonly ok: false; readonly issues: readonly string[] };

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Checks that `value` is an object with only `known` keys; returns it or records issues. */
function section(value: unknown, path: string, known: readonly string[], issues: string[]) {
  if (value === undefined) return undefined;
  if (!isObject(value)) {
    issues.push(path + ': must be an object');
    return undefined;
  }
  for (const key of Object.keys(value))
    if (!known.includes(key)) issues.push(path + '.' + key + ': unknown key');
  return value;
}

function flag(value: unknown, path: string, issues: string[]): void {
  if (value !== undefined && typeof value !== 'boolean') issues.push(path + ': must be a boolean');
}

/**
 * Validates an untrusted settings document (from the database or an admin request). Unknown keys
 * are rejected so a typo cannot silently fall back to an inherited value.
 */
export function parseSettingsDocument(raw: unknown): SettingsParseResult {
  const issues: string[] = [];
  const root = section(raw, 'settings', ['ordering', 'payment', 'visit', 'service'], issues);
  if (raw === undefined) issues.push('settings: must be an object');
  if (root) {
    const ordering = section(
      root.ordering,
      'ordering',
      ['enabled', 'staffApproval', 'notes', 'spendLimitMinor', 'serviceHours'],
      issues,
    );
    if (ordering) {
      flag(ordering.enabled, 'ordering.enabled', issues);
      flag(ordering.staffApproval, 'ordering.staffApproval', issues);
      flag(ordering.notes, 'ordering.notes', issues);
      const limit = ordering.spendLimitMinor;
      if (
        limit !== undefined &&
        limit !== null &&
        (typeof limit !== 'number' ||
          !Number.isSafeInteger(limit) ||
          limit < MIN_UNIT_PRICE_MINOR ||
          limit > MAX_SPEND_LIMIT_MINOR)
      ) {
        issues.push('ordering.spendLimitMinor: positive integer minor units or null');
      }
      if (ordering.serviceHours !== undefined && ordering.serviceHours !== null)
        issues.push(...serviceHoursIssues(ordering.serviceHours, 'ordering.serviceHours'));
    }
    const payment = section(root.payment, 'payment', ['methods'], issues);
    if (payment && payment.methods !== undefined) {
      const methods = payment.methods;
      if (
        !Array.isArray(methods) ||
        !methods.every(isPaymentMethod) ||
        new Set(methods).size !== methods.length
      ) {
        issues.push('payment.methods: distinct known payment methods');
      }
    }
    const visit = section(root.visit, 'visit', ['mode', 'idleMinutes'], issues);
    if (visit) {
      if (visit.mode !== undefined && !(VISIT_MODES as readonly unknown[]).includes(visit.mode)) {
        issues.push('visit.mode: one of ' + VISIT_MODES.join(', '));
      }
      const idle = visit.idleMinutes;
      if (
        idle !== undefined &&
        (typeof idle !== 'number' ||
          !Number.isInteger(idle) ||
          idle < IDLE_MINUTES.min ||
          idle > IDLE_MINUTES.max)
      ) {
        issues.push(`visit.idleMinutes: integer ${IDLE_MINUTES.min}–${IDLE_MINUTES.max}`);
      }
    }
    const service = section(root.service, 'service', ['callWaiter'], issues);
    if (service) flag(service.callWaiter, 'service.callWaiter', issues);
  }
  // Every check above has narrowed the shape, so the cast only restates what was verified.
  return issues.length ? { ok: false, issues } : { ok: true, document: raw as SettingsDocument };
}

function checkOrder(layers: readonly SettingsLayer[]): void {
  let last = -1;
  for (const layer of layers) {
    const index = SETTINGS_LEVELS.indexOf(layer.level);
    if (index <= last) throw new RangeError('Ayar katmanları kökten yaprağa sıralı olmalıdır.');
    last = index;
  }
}

/**
 * Intersects the payment allow-lists of every level that sets one. The most specific list decides
 * the presentation order; a level that omits the key does not constrain the result. Returns
 * undefined when no level lists methods.
 */
function allowedMethods(layers: readonly SettingsLayer[]): PaymentMethod[] | undefined {
  const lists = layers
    .map((layer) => layer.document.payment?.methods)
    .filter((methods): methods is readonly PaymentMethod[] => methods !== undefined);
  const leaf = lists.at(-1);
  if (!leaf) return undefined;
  return [...new Set(leaf)].filter((method) => lists.every((list) => list.includes(method)));
}

function lastDefined<T>(
  layers: readonly SettingsLayer[],
  pick: (document: SettingsDocument) => T | undefined,
  fallback: T,
): T {
  let value = fallback;
  for (const layer of layers) {
    const candidate = pick(layer.document);
    if (candidate !== undefined) value = candidate;
  }
  return value;
}

/**
 * Merges validated documents root → leaf. Scalars: the most specific definition wins. Payment
 * methods: every level may only narrow, and what the tenant can actually process (`capabilities`)
 * is intersected last, so no document can enable a method without a backing capability.
 */
export function resolveSettings(
  layers: readonly SettingsLayer[],
  capabilities: readonly PaymentMethod[],
): ResolvedSettings {
  checkOrder(layers);
  const d = SETTINGS_DEFAULTS;
  const supported = new Set(capabilities.filter(isPaymentMethod));
  const methods = (allowedMethods(layers) ?? []).filter((method) => supported.has(method));
  return Object.freeze({
    ordering: Object.freeze({
      enabled: lastDefined(layers, (doc) => doc.ordering?.enabled, d.ordering.enabled),
      staffApproval: lastDefined(
        layers,
        (doc) => doc.ordering?.staffApproval,
        d.ordering.staffApproval,
      ),
      notes: lastDefined(layers, (doc) => doc.ordering?.notes, d.ordering.notes),
      spendLimitMinor: lastDefined(
        layers,
        (doc) => doc.ordering?.spendLimitMinor,
        d.ordering.spendLimitMinor,
      ),
      serviceHours: lastDefined(
        layers,
        (doc) => doc.ordering?.serviceHours,
        d.ordering.serviceHours,
      ),
    }),
    payment: Object.freeze({ methods: Object.freeze(methods) }),
    visit: Object.freeze({
      mode: lastDefined(layers, (doc) => doc.visit?.mode, d.visit.mode),
      idleMinutes: lastDefined(layers, (doc) => doc.visit?.idleMinutes, d.visit.idleMinutes),
    }),
    service: Object.freeze({
      callWaiter: lastDefined(layers, (doc) => doc.service?.callWaiter, d.service.callWaiter),
    }),
  });
}

export type OrderingClosedReason =
  'ORDERING_DISABLED' | 'NO_PAYMENT_METHOD' | 'OUTSIDE_SERVICE_HOURS';

export type OrderingState =
  { readonly open: true } | { readonly open: false; readonly reason: OrderingClosedReason };

/** Whether resolved settings let a guest order at `at`, with the first reason if not. */
export function orderingState(
  settings: ResolvedSettings,
  at: Date,
  timeZone: string,
): OrderingState {
  if (!settings.ordering.enabled) return { open: false, reason: 'ORDERING_DISABLED' };
  if (!settings.payment.methods.length) return { open: false, reason: 'NO_PAYMENT_METHOD' };
  const hours = settings.ordering.serviceHours;
  if (hours && !isWithinServiceHours(hours, at, timeZone))
    return { open: false, reason: 'OUTSIDE_SERVICE_HOURS' };
  return { open: true };
}

export type SettingsWriteIssue =
  | { readonly code: 'INVALID_DOCUMENT'; readonly issues: readonly string[] }
  | { readonly code: 'LEVEL_ORDER' }
  | { readonly code: 'WIDENS_PARENT'; readonly methods: readonly PaymentMethod[] }
  | { readonly code: 'UNSUPPORTED_METHOD'; readonly methods: readonly PaymentMethod[] };

export interface SettingsWrite {
  readonly level: SettingsLevel;
  readonly document: unknown;
  /** Existing documents of the levels above, root first. */
  readonly ancestors: readonly SettingsLayer[];
  readonly capabilities: readonly PaymentMethod[];
}

/**
 * Write-time validation. Rejects an invalid document, an allow-list that names a method a level
 * above does not allow (widening), and any method the tenant cannot process (a setting without a
 * backing capability). Resolution would ignore such methods anyway; rejecting them keeps stored
 * documents honest. A later narrowing of a parent is not blocked by wider children: resolution
 * intersects, so children can never re-enable what a parent removed.
 */
export function checkSettingsWrite(write: SettingsWrite): SettingsWriteIssue[] {
  const parsed = parseSettingsDocument(write.document);
  if (!parsed.ok) return [{ code: 'INVALID_DOCUMENT', issues: parsed.issues }];
  const levelIndex = SETTINGS_LEVELS.indexOf(write.level);
  if (write.ancestors.some((layer) => SETTINGS_LEVELS.indexOf(layer.level) >= levelIndex))
    return [{ code: 'LEVEL_ORDER' }];
  try {
    checkOrder(write.ancestors);
  } catch {
    return [{ code: 'LEVEL_ORDER' }];
  }
  const methods = parsed.document.payment?.methods;
  if (!methods) return [];
  const issues: SettingsWriteIssue[] = [];
  const inherited = allowedMethods(write.ancestors);
  const widening = inherited ? methods.filter((method) => !inherited.includes(method)) : [];
  if (widening.length) issues.push({ code: 'WIDENS_PARENT', methods: widening });
  const unsupported = methods.filter((method) => !write.capabilities.includes(method));
  if (unsupported.length) issues.push({ code: 'UNSUPPORTED_METHOD', methods: unsupported });
  return issues;
}
