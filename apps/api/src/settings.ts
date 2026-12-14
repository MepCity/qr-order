import {
  PAYMENT_SETTINGS_DEFAULTS,
  SETTINGS_DEFAULTS,
  orderingState,
  parseSettingsDocument,
  resolvePaymentSettings,
  resolveSettings,
  settingsVersionInput,
  type PaymentMethod,
  type PaymentSettings,
  type ResolvedSettings,
  type SettingsLayer,
  type StoredSettingsLayer,
} from '@qr/domain';
import type { ClosedReason } from './errors.js';
import { sha256Hex } from './hash.js';

export interface PointSettings {
  readonly resolved: ResolvedSettings;
  /** 32 hex characters; changes whenever any contributing document or capability changes. */
  readonly version: string;
  /** False when a stored document no longer passes validation; ordering is then closed. */
  readonly valid: boolean;
}

/**
 * Resolves the stored chain of one point (root first). A document that fails validation closes
 * ordering instead of being skipped: skipping could silently widen what a lower level narrowed.
 */
export function pointSettings(
  stored: readonly StoredSettingsLayer[],
  capabilities: readonly PaymentMethod[],
): PointSettings {
  const version = sha256Hex(settingsVersionInput(stored, capabilities)).slice(0, 32);
  const layers: SettingsLayer[] = [];
  for (const layer of stored) {
    const parsed = parseSettingsDocument(layer.document);
    if (!parsed.ok) return { resolved: SETTINGS_DEFAULTS, version, valid: false };
    layers.push({ level: layer.level, scopeId: layer.scopeId, document: parsed.document });
  }
  return { resolved: resolveSettings(layers, capabilities), version, valid: true };
}

/**
 * The online payment settings of a stored chain (root first): what ledger_point_payment resolves
 * for a point (a schema test keeps the two equal). A document that fails validation turns online
 * payment off, as it closes ordering in pointSettings.
 */
export function chainPaymentSettings(stored: readonly StoredSettingsLayer[]): PaymentSettings {
  const layers: SettingsLayer[] = [];
  for (const layer of stored) {
    const parsed = parseSettingsDocument(layer.document);
    if (!parsed.ok) return PAYMENT_SETTINGS_DEFAULTS;
    layers.push({ level: layer.level, scopeId: layer.scopeId, document: parsed.document });
  }
  return resolvePaymentSettings(layers);
}

export type OrderingStatus =
  { readonly open: true } | { readonly open: false; readonly reason: ClosedReason };

export interface OrderingFacts {
  readonly settings: PointSettings;
  readonly timeZone: string;
  readonly hasMenu: boolean;
  /**
   * Whether a guest can join a visit: an open one exists, or the point opens visits itself
   * (resolved `visit.mode` AUTO).
   */
  readonly visitAvailable: boolean;
  readonly at: Date;
}

/** The first reason, in this order, why a guest cannot order at the point right now. */
export function orderingStatus(facts: OrderingFacts): OrderingStatus {
  if (!facts.settings.valid) return { open: false, reason: 'SETTINGS_INVALID' };
  const state = orderingState(facts.settings.resolved, facts.at, facts.timeZone);
  if (!state.open) return state;
  if (!facts.hasMenu) return { open: false, reason: 'NO_MENU' };
  if (!facts.visitAvailable) return { open: false, reason: 'POINT_CLOSED' };
  return { open: true };
}

/** The subset of resolved settings a guest client needs. */
export function publicSettings(settings: PointSettings, status: OrderingStatus) {
  const { resolved } = settings;
  return {
    version: settings.version,
    payment: { methods: status.open ? resolved.payment.methods : [] },
    ordering: {
      notes: resolved.ordering.notes,
      staffApproval: resolved.ordering.staffApproval,
      spendLimitMinor: resolved.ordering.spendLimitMinor,
    },
    visit: { mode: resolved.visit.mode },
    service: { callWaiter: resolved.service.callWaiter },
  };
}
