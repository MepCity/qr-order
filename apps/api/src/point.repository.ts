import { isPaymentMethod, type PaymentMethod } from '@qr/domain';
import type { PoolClient } from 'pg';
import { notFound } from './errors.js';

/** A service point with everything above it that a guest request needs. */
export interface Point {
  readonly tenantId: string;
  readonly id: string;
  readonly label: string;
  readonly kind: string;
  readonly areaId: string | null;
  readonly branchId: string;
  readonly branch: {
    readonly name: string;
    readonly currency: string;
    readonly timeZone: string;
    readonly locales: readonly string[];
    readonly defaultLocale: string;
  };
  readonly brand: { readonly name: string; readonly theme: string };
  /** What the tenant can actually process; settings can only narrow it. */
  readonly capabilities: readonly PaymentMethod[];
}

interface PointRow {
  tenant_id: string;
  id: string;
  label: string;
  kind: string;
  area_id: string | null;
  branch_id: string;
  branch_name: string;
  currency: string;
  time_zone: string;
  locales: string[];
  default_locale: string;
  brand_name: string;
  theme: string;
  capabilities: string[];
}

/**
 * Unlocked read: menu, session and receipt only need a consistent statement snapshot. The order
 * transaction locks the chain it relies on (lockPointChain) and re-reads settings afterwards.
 */
export async function loadPoint(db: PoolClient, pointId: string): Promise<Point> {
  const { rows } = await db.query<PointRow>(
    `SELECT p.tenant_id, p.id, p.label, p.kind, p.area_id, p.branch_id,
            b.name AS branch_name, b.currency, b.time_zone, b.locales, b.default_locale,
            br.name AS brand_name, br.theme, t.payment_capabilities AS capabilities
     FROM service_points p
     JOIN branches b ON (b.tenant_id, b.id) = (p.tenant_id, p.branch_id)
     JOIN brands br ON (br.tenant_id, br.id) = (b.tenant_id, b.brand_id)
     JOIN tenants t ON t.id = p.tenant_id
     WHERE p.id = $1`,
    [pointId],
  );
  const row = rows[0];
  if (!row) throw notFound('UNKNOWN_POINT');
  return {
    tenantId: row.tenant_id,
    id: row.id,
    label: row.label,
    kind: row.kind,
    areaId: row.area_id,
    branchId: row.branch_id,
    branch: {
      name: row.branch_name,
      currency: row.currency,
      timeZone: row.time_zone,
      locales: row.locales,
      defaultLocale: row.default_locale,
    },
    brand: { name: row.brand_name, theme: row.theme },
    capabilities: row.capabilities.filter(isPaymentMethod),
  };
}

/**
 * Holds the tenant, branch, area and point rows until commit. Settings and menu binding writers
 * lock the node they change (putSettings in @qr/database), so they wait for this order or are
 * seen by it, never half of each. FOR SHARE needs the column grants in 0005_access.sql.
 */
export async function lockPointChain(db: PoolClient, p: Point): Promise<readonly PaymentMethod[]> {
  const { rows } = await db.query<{ capabilities: string[] }>(
    `SELECT t.payment_capabilities AS capabilities
     FROM tenants t
     JOIN branches b ON b.tenant_id = t.id AND b.id = $2
     JOIN service_points p ON p.tenant_id = t.id AND p.id = $3
     WHERE t.id = $1
     FOR SHARE OF t, b, p`,
    [p.tenantId, p.branchId, p.id],
  );
  const row = rows[0];
  if (!row) throw notFound('UNKNOWN_POINT');
  if (p.areaId)
    await db.query('SELECT 1 FROM areas WHERE tenant_id = $1 AND id = $2 FOR SHARE', [
      p.tenantId,
      p.areaId,
    ]);
  return row.capabilities.filter(isPaymentMethod);
}
