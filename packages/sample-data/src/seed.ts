import { writeTenant, type WrittenTenant } from '@qr/database';
import type { ClientBase } from 'pg';
import { luwi } from './luwi.js';
import { ornek } from './ornek.js';

export interface SeededPoint {
  readonly token: string;
  readonly tenant: string;
  readonly tenantId: string;
  readonly pointId: string;
  readonly linkId: string;
  readonly label: string;
}

/**
 * What a seed run wrote: the tokens are random per run and exist nowhere else, so tests, the
 * e2e suite and the demo read them from this record (`.local/seed/<name>.json`).
 */
export interface SeedRecord {
  readonly generatedAt: string;
  readonly tenants: Readonly<Record<string, string>>;
  readonly menus: Readonly<Record<string, Readonly<Record<string, string>>>>;
  readonly points: Readonly<Record<string, SeededPoint>>;
}

export const SAMPLE_TENANTS = { luwi, ornek } as const;

/** Writes the sample tenants into an empty, migrated database as qr_owner. */
export async function seedSampleData(client: ClientBase): Promise<SeedRecord> {
  const tenants: Record<string, string> = {};
  const menus: Record<string, Record<string, string>> = {};
  const points: Record<string, SeededPoint> = {};
  for (const [key, definition] of Object.entries(SAMPLE_TENANTS)) {
    const written: WrittenTenant = await writeTenant(client, definition);
    tenants[key] = written.tenantId;
    menus[key] = { ...written.menus };
    for (const [alias, point] of Object.entries(written.points))
      points[alias] = {
        token: point.token,
        tenant: key,
        tenantId: point.tenantId,
        pointId: point.id,
        linkId: point.linkId,
        label: point.label,
      };
  }
  return { generatedAt: new Date().toISOString(), tenants, menus, points };
}
