import {
  SETTINGS_LEVELS,
  isPaymentMethod,
  type PaymentMethod,
  type SettingsLevel,
  type LocalizedText,
  type StoredSettingsLayer,
} from '@qr/domain';
import type { PoolClient } from 'pg';
import { notFound } from './errors.js';

/** A service point with everything above it that a guest request needs. */
export interface Point {
  readonly tenantId: string;
  readonly id: string;
  /** Per language; the guest menu localises it like menu names. */
  readonly label: LocalizedText;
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
  /** Every stored settings document on the chain, root first, as read with the rows above. */
  readonly settings: readonly StoredSettingsLayer[];
  /**
   * The menu bound most specifically to the point (point, then area, then branch; a binding to an
   * archived menu is skipped), as read with the settings. Null when none applies.
   */
  readonly menuId: string | null;
}

interface PointRow {
  tenant_id: string;
  id: string;
  label: LocalizedText;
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
  settings: { level: SettingsLevel; scopeId: string; document: unknown }[];
  menu_id: string | null;
}

/**
 * The point, its chain, the tenant's capabilities, every settings document that applies and the
 * bound menu, in ONE statement. That is the whole concurrency argument: a statement sees one
 * snapshot, so the resolved settings, their version (a hash of exactly these documents and
 * capabilities) and the menu can never mix two states of the configuration. An order compares
 * the client's version with this snapshot and stores this snapshot on the round; a change
 * committed after the snapshot was taken makes later requests see a new version (POLICY_CHANGED)
 * and never alters what this request uses. A menu binding changed meanwhile is caught when the
 * round is inserted: the database admits only the menu bound now (round_admission). No row of
 * the hierarchy is locked.
 *
 * Archived points, areas, branches and brands answer like unknown points.
 */
export async function loadPoint(db: PoolClient, pointId: string): Promise<Point> {
  const { rows } = await db.query<PointRow>(
    `SELECT p.tenant_id, p.id, p.label, p.kind, p.area_id, p.branch_id,
            b.name AS branch_name, b.currency, b.time_zone, b.locales, b.default_locale,
            br.name AS brand_name, br.theme, t.payment_capabilities AS capabilities,
            coalesce((
              SELECT json_agg(json_build_object(
                       'level', s.scope_type, 'scopeId', s.scope_id, 'document', s.document))
              FROM settings s
              WHERE (s.scope_type, s.scope_id) IN (
                ('TENANT', p.tenant_id), ('BRANCH', p.branch_id), ('AREA', p.area_id), ('POINT', p.id))
            ), '[]') AS settings,
            (SELECT mb.menu_id FROM menu_bindings mb
             JOIN menus m ON (m.tenant_id, m.id) = (mb.tenant_id, mb.menu_id) AND m.archived_at IS NULL
             WHERE (mb.scope_type, mb.scope_id) IN (('POINT', p.id), ('AREA', p.area_id), ('BRANCH', p.branch_id))
             ORDER BY CASE mb.scope_type WHEN 'POINT' THEN 0 WHEN 'AREA' THEN 1 ELSE 2 END
             LIMIT 1) AS menu_id
     FROM service_points p
     JOIN branches b ON (b.tenant_id, b.id) = (p.tenant_id, p.branch_id)
     JOIN brands br ON (br.tenant_id, br.id) = (b.tenant_id, b.brand_id)
     JOIN tenants t ON t.id = p.tenant_id
     LEFT JOIN areas a ON (a.tenant_id, a.id) = (p.tenant_id, p.area_id)
     WHERE p.id = $1 AND p.archived_at IS NULL AND b.archived_at IS NULL
       AND br.archived_at IS NULL AND a.archived_at IS NULL`,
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
    settings: row.settings
      .sort((x, y) => SETTINGS_LEVELS.indexOf(x.level) - SETTINGS_LEVELS.indexOf(y.level))
      .map(({ level, scopeId, document }) => ({ level, scopeId, document })),
    menuId: row.menu_id,
  };
}
