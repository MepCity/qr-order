import type { PoolClient } from 'pg';
import { conflict, notFound } from '../errors.js';
import { expectOneRow } from './staff-errors.js';

export type ArchivableTable = 'brands' | 'branches' | 'areas' | 'service_points';

const TABLE_COLUMNS: Readonly<Record<ArchivableTable, string>> = {
  brands:
    `id, name, theme, version, created_at, updated_at, archived_at, ` +
    `to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_ts`,
  branches:
    `id, brand_id, name, currency, time_zone, locales, default_locale, version, ` +
    `created_at, updated_at, archived_at, ` +
    `business_day(now(), time_zone)::text AS current_business_day, ` +
    `to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_ts`,
  areas:
    `id, branch_id, name, version, created_at, updated_at, archived_at, ` +
    `to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_ts`,
  service_points:
    `id, branch_id, area_id, kind, label, version, created_at, updated_at, archived_at, ` +
    `to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_ts`,
};

/** Fixed explicit column list for an archivable hierarchy table. */
export function columnsOf(table: ArchivableTable): string {
  return TABLE_COLUMNS[table];
}

/** Archives or restores one versioned row; distinguishes 404, 412 and 409 already-in-state. */
export async function toggleArchived<R extends object>(
  db: PoolClient,
  table: ArchivableTable,
  tenantId: string,
  id: string,
  expectedVersion: number,
  archive: boolean,
): Promise<R> {
  const cols = TABLE_COLUMNS[table];
  const sql = archive
    ? `UPDATE ${table} SET archived_at = greatest(now(), created_at)
       WHERE tenant_id = $1 AND id = $2 AND version = $3 AND archived_at IS NULL RETURNING ${cols}`
    : `UPDATE ${table} SET archived_at = NULL
       WHERE tenant_id = $1 AND id = $2 AND version = $3 AND archived_at IS NOT NULL RETURNING ${cols}`;
  const { rows, rowCount } = await db.query<R>(sql, [tenantId, id, expectedVersion]);
  if (rowCount === 1 && rows[0]) return rows[0];
  const current = (
    await db.query<{ version: number }>(`SELECT version FROM ${table} WHERE id = $1`, [id])
  ).rows[0];
  if (!current) throw notFound('NOT_FOUND');
  if (current.version !== expectedVersion) expectOneRow(0, true);
  throw conflict('CONFLICT');
}
