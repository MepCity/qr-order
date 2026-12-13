import { SETTINGS_LEVELS, type SettingsLevel, type StoredSettingsLayer } from '@qr/domain';
import type { PoolClient } from 'pg';
import type { Point } from './point.repository.js';

/** The stored settings documents on the point's chain, root first. */
export async function loadSettingsChain(db: PoolClient, p: Point): Promise<StoredSettingsLayer[]> {
  const nodes: [SettingsLevel, string | null][] = [
    ['TENANT', p.tenantId],
    ['BRANCH', p.branchId],
    ['AREA', p.areaId],
    ['POINT', p.id],
  ];
  const wanted = nodes.filter((node): node is [SettingsLevel, string] => node[1] !== null);
  const { rows } = await db.query<{ level: SettingsLevel; scope_id: string; document: unknown }>(
    `SELECT s.scope_type AS level, s.scope_id, s.document
     FROM settings s
     JOIN unnest($1::text[], $2::uuid[]) AS n(level, id) ON (s.scope_type, s.scope_id) = (n.level, n.id)`,
    [wanted.map(([level]) => level), wanted.map(([, id]) => id)],
  );
  return rows
    .sort((a, b) => SETTINGS_LEVELS.indexOf(a.level) - SETTINGS_LEVELS.indexOf(b.level))
    .map((row) => ({ level: row.level, scopeId: row.scope_id, document: row.document }));
}
