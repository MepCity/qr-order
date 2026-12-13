import {
  SETTINGS_LEVELS,
  checkSettingsWrite,
  isPaymentMethod,
  parseSettingsDocument,
  type SettingsLayer,
  type SettingsLevel,
  type SettingsWriteIssue,
} from '@qr/domain';
import type { ClientBase } from 'pg';
import { lockNode, type NodeChain } from './node-lock.js';

export class SettingsWriteError extends Error {
  constructor(readonly issues: readonly SettingsWriteIssue[]) {
    super('Settings rejected: ' + JSON.stringify(issues));
    this.name = 'SettingsWriteError';
  }
}

export interface SettingsTarget {
  readonly tenantId: string;
  readonly level: SettingsLevel;
  /** The tenant id for TENANT, otherwise the branch, area or service point id. */
  readonly scopeId: string;
}

export interface SettingsWriteOptions {
  /** Who made the change, recorded in settings_history. Unknown (null) until staff accounts. */
  readonly actorId?: string | null;
}

async function ancestorsOf(client: ClientBase, chain: NodeChain, level: SettingsLevel) {
  const scopes: [SettingsLevel, string | undefined][] = [
    ['TENANT', chain.tenant],
    ['BRANCH', chain.branch],
    ['AREA', chain.area],
  ];
  const wanted = scopes.filter(
    ([scope, id]) =>
      id !== undefined && SETTINGS_LEVELS.indexOf(scope) < SETTINGS_LEVELS.indexOf(level),
  );
  const layers: SettingsLayer[] = [];
  for (const [scope, id] of wanted) {
    const { rows } = await client.query<{ document: unknown }>(
      'SELECT document FROM settings WHERE scope_type = $1 AND scope_id = $2',
      [scope, id],
    );
    const stored = rows[0];
    if (!stored || id === undefined) continue;
    const parsed = parseSettingsDocument(stored.document);
    if (!parsed.ok)
      throw new SettingsWriteError([{ code: 'INVALID_DOCUMENT', issues: parsed.issues }]);
    layers.push({ level: scope, scopeId: id, document: parsed.document });
  }
  return layers;
}

/**
 * Validates and stores the settings document of one node, replacing any previous one,
 * incrementing its version and appending the change to settings_history in the same
 * transaction. Must run inside the tenant's context (withTenant). Rejects a document that widens
 * what a parent allows (payment methods, ordering.enabled, spend limit) or names a method the
 * tenant cannot process. Locking follows lockNode.
 */
export async function putSettings(
  client: ClientBase,
  target: SettingsTarget,
  document: unknown,
  options: SettingsWriteOptions = {},
): Promise<{ version: number }> {
  const chain = await lockNode(client, target.level, target.scopeId, target.tenantId);
  const ancestors = await ancestorsOf(client, chain, target.level);
  const { rows } = await client.query<{ capabilities: string[] }>(
    'SELECT payment_capabilities AS capabilities FROM tenants WHERE id = $1',
    [target.tenantId],
  );
  const capabilities = (rows[0]?.capabilities ?? []).filter(isPaymentMethod);
  const issues = checkSettingsWrite({ level: target.level, document, ancestors, capabilities });
  if (issues.length) throw new SettingsWriteError(issues);
  const previous = await client.query<{ document: unknown }>(
    'SELECT document FROM settings WHERE scope_type = $1 AND scope_id = $2',
    [target.level, target.scopeId],
  );
  const saved = await client.query<{ version: number }>(
    `INSERT INTO settings (tenant_id, scope_type, scope_id, document) VALUES ($1, $2, $3, $4)
     ON CONFLICT (tenant_id, scope_type, scope_id)
     DO UPDATE SET document = EXCLUDED.document, version = settings.version + 1
     RETURNING version`,
    [target.tenantId, target.level, target.scopeId, JSON.stringify(document)],
  );
  const version = saved.rows[0]?.version ?? 1;
  await client.query(
    `INSERT INTO settings_history
       (tenant_id, scope_type, scope_id, version, old_document, new_document, actor_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [
      target.tenantId,
      target.level,
      target.scopeId,
      version,
      previous.rows[0] ? JSON.stringify(previous.rows[0].document) : null,
      JSON.stringify(document),
      options.actorId ?? null,
    ],
  );
  return { version };
}
