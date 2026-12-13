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

interface Chain {
  readonly tenant: string;
  readonly branch?: string | undefined;
  readonly area?: string | undefined;
}

/**
 * Locks the node the document belongs to and returns its ancestors. The lock (FOR NO KEY UPDATE)
 * conflicts with the FOR SHARE an order takes on the same node, so a settings change waits for
 * running orders and is seen by every later one.
 */
async function lockNode(client: ClientBase, target: SettingsTarget): Promise<Chain> {
  const { tenantId, level, scopeId } = target;
  const one = async <T extends object>(sql: string): Promise<T> => {
    const { rows } = await client.query<T>(sql, [scopeId]);
    if (!rows[0]) throw new Error(`${level} ${scopeId} not found in this tenant`);
    return rows[0];
  };
  switch (level) {
    case 'TENANT':
      await one('SELECT id FROM tenants WHERE id = $1 FOR NO KEY UPDATE');
      return { tenant: tenantId };
    case 'BRANCH':
      await one('SELECT id FROM branches WHERE id = $1 FOR NO KEY UPDATE');
      return { tenant: tenantId };
    case 'AREA': {
      const area = await one<{ branch_id: string }>(
        'SELECT branch_id FROM areas WHERE id = $1 FOR NO KEY UPDATE',
      );
      return { tenant: tenantId, branch: area.branch_id };
    }
    case 'POINT': {
      const point = await one<{ branch_id: string; area_id: string | null }>(
        'SELECT branch_id, area_id FROM service_points WHERE id = $1 FOR NO KEY UPDATE',
      );
      return { tenant: tenantId, branch: point.branch_id, area: point.area_id ?? undefined };
    }
  }
}

async function ancestorsOf(client: ClientBase, chain: Chain, level: SettingsLevel) {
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
 * Validates and stores the settings document of one node, replacing any previous one and
 * incrementing its version. Must run inside the tenant's context (withTenant). Rejects a document
 * that widens a parent's payment methods or names a method the tenant cannot process.
 */
export async function putSettings(
  client: ClientBase,
  target: SettingsTarget,
  document: unknown,
): Promise<{ version: number }> {
  const chain = await lockNode(client, target);
  const ancestors = await ancestorsOf(client, chain, target.level);
  const { rows } = await client.query<{ capabilities: string[] }>(
    'SELECT payment_capabilities AS capabilities FROM tenants WHERE id = $1',
    [target.tenantId],
  );
  const capabilities = (rows[0]?.capabilities ?? []).filter(isPaymentMethod);
  const issues = checkSettingsWrite({ level: target.level, document, ancestors, capabilities });
  if (issues.length) throw new SettingsWriteError(issues);
  const saved = await client.query<{ version: number }>(
    `INSERT INTO settings (tenant_id, scope_type, scope_id, document) VALUES ($1, $2, $3, $4)
     ON CONFLICT (tenant_id, scope_type, scope_id)
     DO UPDATE SET document = EXCLUDED.document, version = settings.version + 1, updated_at = now()
     RETURNING version`,
    [target.tenantId, target.level, target.scopeId, JSON.stringify(document)],
  );
  return { version: saved.rows[0]?.version ?? 1 };
}
