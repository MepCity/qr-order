import {
  SETTINGS_LEVELS,
  isPaymentMethod,
  type PaymentMethod,
  type SettingsLevel,
} from '@qr/domain';
import type { PoolClient } from 'pg';
import { ApiError, notFound } from '../errors.js';

export type ChainEntry = readonly [SettingsLevel, string];

export interface SettingsRow {
  scope_type: SettingsLevel;
  scope_id: string;
  document: unknown;
  version: number;
}

/** Verifies the target node exists in this tenant and returns its root-to-leaf scope chain. */
export async function resolveChainForRead(
  db: PoolClient,
  level: SettingsLevel,
  scopeId: string,
  tenantId: string,
): Promise<ChainEntry[]> {
  switch (level) {
    case 'TENANT':
      if (scopeId !== tenantId) throw notFound('NOT_FOUND');
      return [['TENANT', tenantId]];
    case 'BRANCH': {
      const { rowCount } = await db.query('SELECT 1 FROM branches WHERE id = $1', [scopeId]);
      if (rowCount !== 1) throw notFound('NOT_FOUND');
      return [
        ['TENANT', tenantId],
        ['BRANCH', scopeId],
      ];
    }
    case 'AREA': {
      const row = (
        await db.query<{ branch_id: string }>('SELECT branch_id FROM areas WHERE id = $1', [
          scopeId,
        ])
      ).rows[0];
      if (!row) throw notFound('NOT_FOUND');
      return [
        ['TENANT', tenantId],
        ['BRANCH', row.branch_id],
        ['AREA', scopeId],
      ];
    }
    case 'POINT': {
      const row = (
        await db.query<{ branch_id: string; area_id: string | null }>(
          'SELECT branch_id, area_id FROM service_points WHERE id = $1',
          [scopeId],
        )
      ).rows[0];
      if (!row) throw notFound('NOT_FOUND');
      const chain: ChainEntry[] = [
        ['TENANT', tenantId],
        ['BRANCH', row.branch_id],
      ];
      if (row.area_id) chain.push(['AREA', row.area_id]);
      chain.push(['POINT', scopeId]);
      return chain;
    }
  }
}

/** Follows lockNode (packages/database/src/node-lock.ts): ancestors FOR SHARE, target FOR NO KEY UPDATE. */
export async function lockChainForWrite(
  db: PoolClient,
  level: SettingsLevel,
  scopeId: string,
  tenantId: string,
): Promise<ChainEntry[]> {
  const mustExist = async <T extends object>(sql: string, params: unknown[]): Promise<T> => {
    const row = (await db.query<T>(sql, params)).rows[0];
    if (!row) throw notFound('NOT_FOUND');
    return row;
  };
  switch (level) {
    case 'TENANT':
      if (scopeId !== tenantId) throw notFound('NOT_FOUND');
      await mustExist('SELECT id FROM tenants WHERE id = $1 FOR NO KEY UPDATE', [tenantId]);
      return [['TENANT', tenantId]];
    case 'BRANCH':
      await mustExist('SELECT id FROM tenants WHERE id = $1 FOR SHARE', [tenantId]);
      await mustExist('SELECT id FROM branches WHERE id = $1 FOR NO KEY UPDATE', [scopeId]);
      return [
        ['TENANT', tenantId],
        ['BRANCH', scopeId],
      ];
    case 'AREA': {
      const area = await mustExist<{ branch_id: string }>(
        'SELECT branch_id FROM areas WHERE id = $1',
        [scopeId],
      );
      await mustExist('SELECT id FROM tenants WHERE id = $1 FOR SHARE', [tenantId]);
      await mustExist('SELECT id FROM branches WHERE id = $1 FOR SHARE', [area.branch_id]);
      await mustExist('SELECT id FROM areas WHERE id = $1 FOR NO KEY UPDATE', [scopeId]);
      return [
        ['TENANT', tenantId],
        ['BRANCH', area.branch_id],
        ['AREA', scopeId],
      ];
    }
    case 'POINT': {
      const point = await mustExist<{ branch_id: string; area_id: string | null }>(
        'SELECT branch_id, area_id FROM service_points WHERE id = $1',
        [scopeId],
      );
      await mustExist('SELECT id FROM tenants WHERE id = $1 FOR SHARE', [tenantId]);
      await mustExist('SELECT id FROM branches WHERE id = $1 FOR SHARE', [point.branch_id]);
      if (point.area_id) {
        await mustExist('SELECT id FROM areas WHERE id = $1 FOR SHARE', [point.area_id]);
      }
      const locked = await mustExist<{ branch_id: string; area_id: string | null }>(
        'SELECT branch_id, area_id FROM service_points WHERE id = $1 FOR NO KEY UPDATE',
        [scopeId],
      );
      if (locked.branch_id !== point.branch_id || locked.area_id !== point.area_id) {
        throw new ApiError(409, 'TRY_AGAIN', undefined, 1);
      }
      const chain: ChainEntry[] = [
        ['TENANT', tenantId],
        ['BRANCH', locked.branch_id],
      ];
      if (locked.area_id) chain.push(['AREA', locked.area_id]);
      chain.push(['POINT', scopeId]);
      return chain;
    }
  }
}

export async function loadChainSettings(
  db: PoolClient,
  tenantId: string,
  chain: readonly ChainEntry[],
): Promise<{ capabilities: PaymentMethod[]; rows: SettingsRow[] }> {
  const capRow = (
    await db.query<{ capabilities: string[] }>(
      'SELECT payment_capabilities AS capabilities FROM tenants WHERE id = $1',
      [tenantId],
    )
  ).rows[0];
  const capabilities = (capRow?.capabilities ?? []).filter(isPaymentMethod);
  const { rows } = await db.query<SettingsRow>(
    `SELECT s.scope_type, s.scope_id, s.document, s.version
     FROM settings AS s
     JOIN unnest($1::text[], $2::uuid[]) AS req(scope_type, scope_id)
       ON (s.scope_type, s.scope_id) = (req.scope_type, req.scope_id)`,
    [chain.map(([scope]) => scope), chain.map(([, id]) => id)],
  );
  rows.sort(
    (a, b) => SETTINGS_LEVELS.indexOf(a.scope_type) - SETTINGS_LEVELS.indexOf(b.scope_type),
  );
  return { capabilities, rows };
}
