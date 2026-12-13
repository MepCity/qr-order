import { isPaymentMethod, type PaymentMethod } from './payment.js';
import type { SettingsLevel } from './settings.js';

/**
 * Deterministic JSON: object keys sorted, no whitespace. Equal JSON values always produce the same
 * text, whatever key order the database or a client used.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    const text = JSON.stringify(value);
    if (text === undefined) throw new TypeError('Not a JSON value');
    return text;
  }
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, entry]) => entry !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return (
    '{' +
    entries.map(([key, entry]) => JSON.stringify(key) + ':' + canonicalJson(entry)).join(',') +
    '}'
  );
}

export interface StoredSettingsLayer {
  readonly level: SettingsLevel;
  readonly scopeId: string;
  /** The stored document as read, before validation. */
  readonly document: unknown;
}

/**
 * The input of the settings version: every stored document on the point's chain (with the node
 * it belongs to) and the tenant's capabilities. Hashing this, rather than the resolved result,
 * makes the version change whenever any contributing document changes, including a document that
 * is deleted and re-created with the same version number.
 */
export function settingsVersionInput(
  layers: readonly StoredSettingsLayer[],
  capabilities: readonly PaymentMethod[],
): string {
  const supported = [...new Set(capabilities.filter(isPaymentMethod))].sort();
  return canonicalJson([
    'settings/1',
    supported,
    layers.map((layer) => [layer.level, layer.scopeId, layer.document]),
  ]);
}
