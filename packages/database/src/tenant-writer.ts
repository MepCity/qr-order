import { randomUUID } from 'node:crypto';
import {
  CURRENCIES,
  PRODUCT_ID_PATTERN,
  SECTION_ID_PATTERN,
  SERVICE_POINT_KINDS,
  STATION_PATTERN,
  isLocale,
  isLocalizedText,
  isPaymentMethod,
  isTaxRateBp,
  isTimeZone,
  missingLocales,
  resolveSettings,
  type Currency,
  type LocalizedText,
  type PaymentMethod,
  type ServicePointKind,
  type SettingsDocument,
  type SettingsLayer,
  type VisitMode,
} from '@qr/domain';
import type { ClientBase } from 'pg';
import { lockNode } from './node-lock.js';
import { createQrLink } from './qr-links.js';
import { putSettings } from './settings-writer.js';
import { withTenant } from './tenant-context.js';
import { openVisit } from './visit-writer.js';

/**
 * A declarative description of one tenant: the sample data and the test fixtures are both written
 * through it, so every row passes the same validation as a future admin write would.
 */
export interface TenantDefinition {
  readonly name: string;
  readonly capabilities: readonly PaymentMethod[];
  readonly settings?: SettingsDocument;
  readonly products: readonly ProductDefinition[];
  readonly menus: readonly MenuDefinition[];
  readonly brands: readonly BrandDefinition[];
}

export interface ProductDefinition {
  readonly id: string;
  readonly name: LocalizedText;
  readonly description?: LocalizedText;
  readonly taxRateBp: number;
  readonly station: string;
}

export interface MenuDefinition {
  /** Reference used by bindings in this definition. */
  readonly key: string;
  readonly name: string;
  readonly sections: readonly SectionDefinition[];
}

export interface SectionDefinition {
  readonly id: string;
  readonly name: LocalizedText;
  readonly items: readonly MenuItemDefinition[];
}

export interface MenuItemDefinition {
  readonly productId: string;
  readonly priceMinor: number;
  readonly available?: boolean;
}

export interface BrandDefinition {
  readonly name: string;
  readonly theme: string;
  readonly branches: readonly BranchDefinition[];
}

export interface BranchDefinition {
  readonly name: string;
  readonly currency: Currency;
  readonly timeZone: string;
  readonly locales: readonly string[];
  readonly defaultLocale: string;
  readonly menu?: string;
  readonly settings?: SettingsDocument;
  readonly areas: readonly AreaDefinition[];
  /** Points that belong to no area. */
  readonly points?: readonly PointDefinition[];
}

export interface AreaDefinition {
  readonly name: string;
  readonly menu?: string;
  readonly settings?: SettingsDocument;
  readonly points: readonly PointDefinition[];
}

export interface PointDefinition {
  /** Stable human alias used by the seed output, tests and demo links (e.g. `salon-12`). */
  readonly alias: string;
  readonly label: string;
  readonly kind: ServicePointKind;
  readonly menu?: string;
  readonly settings?: SettingsDocument;
  /**
   * Whether a STAFF or STAY point starts with an open visit (as if staff had seated a guest).
   * Defaults to true. AUTO points are never pre-opened: their first scan opens the visit.
   */
  readonly openVisit?: boolean;
}

export interface WrittenPoint {
  readonly id: string;
  readonly tenantId: string;
  readonly branchId: string;
  readonly areaId: string | null;
  readonly label: string;
  readonly linkId: string;
  readonly token: string;
  /** The visit mode the point's settings resolve to. */
  readonly visitMode: VisitMode;
}

export interface WrittenTenant {
  readonly tenantId: string;
  readonly menus: Readonly<Record<string, string>>;
  readonly points: Readonly<Record<string, WrittenPoint>>;
}

const ALIAS = /^[a-z0-9][a-z0-9-]{0,63}$/;

function* allPoints(branch: BranchDefinition) {
  for (const area of branch.areas) for (const point of area.points) yield { area, point };
  for (const point of branch.points ?? []) yield { area: undefined, point };
}

/** Menu keys a branch can reach through its own, its areas' and its points' bindings. */
function reachableMenus(branch: BranchDefinition): Set<string> {
  const keys = new Set<string>();
  if (branch.menu) keys.add(branch.menu);
  for (const { area, point } of allPoints(branch)) {
    if (area?.menu) keys.add(area.menu);
    if (point.menu) keys.add(point.menu);
  }
  return keys;
}

/**
 * Checks what the database cannot: known enumerations, real time zones and, for every menu a
 * branch uses, that each section and product name exists in the branch default locale.
 */
export function checkTenantDefinition(definition: TenantDefinition): string[] {
  const issues: string[] = [];
  if (!definition.capabilities.every(isPaymentMethod)) issues.push('capabilities: unknown method');
  const products = new Map<string, ProductDefinition>();
  for (const product of definition.products) {
    const at = 'product ' + product.id;
    if (!PRODUCT_ID_PATTERN.test(product.id)) issues.push(at + ': invalid id');
    if (products.has(product.id)) issues.push(at + ': duplicate id');
    products.set(product.id, product);
    if (!isLocalizedText(product.name)) issues.push(at + ': invalid name');
    if (product.description && !isLocalizedText(product.description))
      issues.push(at + ': invalid description');
    if (!isTaxRateBp(product.taxRateBp)) issues.push(at + ': tax rate out of range');
    if (!STATION_PATTERN.test(product.station)) issues.push(at + ': invalid station');
  }
  const menus = new Map(definition.menus.map((menu) => [menu.key, menu]));
  if (menus.size !== definition.menus.length) issues.push('menus: duplicate key');
  for (const menu of definition.menus) {
    const seen = new Set<string>();
    for (const section of menu.sections) {
      const at = `menu ${menu.key} section ${section.id}`;
      if (!SECTION_ID_PATTERN.test(section.id)) issues.push(at + ': invalid id');
      if (!isLocalizedText(section.name)) issues.push(at + ': invalid name');
      for (const item of section.items) {
        if (!products.has(item.productId)) issues.push(`${at}: unknown product ${item.productId}`);
        if (seen.has(item.productId)) issues.push(`${at}: ${item.productId} listed twice`);
        seen.add(item.productId);
        if (!Number.isSafeInteger(item.priceMinor) || item.priceMinor < 1)
          issues.push(`${at}: ${item.productId} price must be positive minor units`);
      }
    }
  }
  const aliases = new Set<string>();
  for (const brand of definition.brands) {
    for (const branch of brand.branches) {
      const at = 'branch ' + branch.name;
      if (!(CURRENCIES as readonly string[]).includes(branch.currency))
        issues.push(at + ': unsupported currency');
      if (!isTimeZone(branch.timeZone)) issues.push(at + ': unknown time zone');
      if (!branch.locales.every(isLocale) || !branch.locales.includes(branch.defaultLocale))
        issues.push(at + ': default locale must be one of its locales');
      for (const { point } of allPoints(branch)) {
        if (!ALIAS.test(point.alias) || aliases.has(point.alias))
          issues.push(`point ${point.alias}: alias must be unique and slug-like`);
        aliases.add(point.alias);
        if (!(SERVICE_POINT_KINDS as readonly string[]).includes(point.kind))
          issues.push(`point ${point.alias}: unknown kind`);
      }
      for (const key of reachableMenus(branch)) {
        const menu = menus.get(key);
        if (!menu) {
          issues.push(`${at}: unknown menu ${key}`);
          continue;
        }
        const required = [branch.defaultLocale];
        for (const section of menu.sections) {
          if (isLocalizedText(section.name) && missingLocales(section.name, required).length)
            issues.push(`${at}: section ${section.id} has no ${branch.defaultLocale} name`);
          for (const item of section.items) {
            const product = products.get(item.productId);
            if (
              product &&
              isLocalizedText(product.name) &&
              missingLocales(product.name, required).length
            )
              issues.push(`${at}: product ${item.productId} has no ${branch.defaultLocale} name`);
          }
        }
      }
    }
  }
  return issues;
}

export class TenantDefinitionError extends Error {
  constructor(readonly issues: readonly string[]) {
    super('Invalid tenant definition:\n' + issues.join('\n'));
    this.name = 'TenantDefinitionError';
  }
}

/**
 * Binds a menu to a node, replacing its previous binding. Follows the writer locking protocol of
 * lockNode (the node FOR NO KEY UPDATE, its ancestors FOR SHARE) and holds the menu FOR SHARE, so
 * a concurrent archive of that menu waits for the binding or the binding sees it archived. Must
 * run inside the tenant's context (withTenant). Does nothing without a menu.
 */
export async function bindMenu(
  client: ClientBase,
  tenantId: string,
  scope: 'BRANCH' | 'AREA' | 'POINT',
  scopeId: string,
  menuId: string | undefined,
): Promise<void> {
  if (!menuId) return;
  await lockNode(client, scope, scopeId, tenantId);
  const menu = await client.query(
    'SELECT 1 FROM menus WHERE id = $1 AND archived_at IS NULL FOR SHARE',
    [menuId],
  );
  if (menu.rowCount !== 1) throw new Error(`menu ${menuId} not found or archived`);
  await client.query(
    `INSERT INTO menu_bindings (tenant_id, scope_type, scope_id, menu_id) VALUES ($1, $2, $3, $4)
     ON CONFLICT (tenant_id, scope_type, scope_id) DO UPDATE SET menu_id = EXCLUDED.menu_id`,
    [tenantId, scope, scopeId, menuId],
  );
}

/** The visit mode the settings of the definition resolve to at one point. */
function visitModeOf(documents: readonly (SettingsDocument | undefined)[]): VisitMode {
  const levels = ['TENANT', 'BRANCH', 'AREA', 'POINT'] as const;
  const layers: SettingsLayer[] = [];
  documents.forEach((document, i) => {
    const level = levels[i];
    if (document && level) layers.push({ level, scopeId: level, document });
  });
  return resolveSettings(layers, []).visit.mode;
}

/**
 * Writes a whole tenant in one transaction under its own tenant context and returns the ids and
 * the freshly generated QR tokens (one link per point). Nothing is written if any check fails.
 */
export async function writeTenant(
  client: ClientBase,
  definition: TenantDefinition,
): Promise<WrittenTenant> {
  const issues = checkTenantDefinition(definition);
  if (issues.length) throw new TenantDefinitionError(issues);
  const tenantId = randomUUID();
  return withTenant(client, tenantId, async () => {
    await client.query('INSERT INTO tenants (id, name, payment_capabilities) VALUES ($1, $2, $3)', [
      tenantId,
      definition.name,
      definition.capabilities,
    ]);
    if (definition.settings)
      await putSettings(
        client,
        { tenantId, level: 'TENANT', scopeId: tenantId },
        definition.settings,
      );
    await client.query(
      `INSERT INTO products (tenant_id, id, name, description, tax_rate_bp, station)
       SELECT $1, p.id, p.name, p.description, p.tax_rate_bp, p.station
       FROM jsonb_to_recordset($2::jsonb)
         AS p(id text, name jsonb, description jsonb, tax_rate_bp int, station text)`,
      [
        tenantId,
        JSON.stringify(
          definition.products.map((p) => ({
            id: p.id,
            name: p.name,
            description: p.description ?? null,
            tax_rate_bp: p.taxRateBp,
            station: p.station,
          })),
        ),
      ],
    );
    const menus: Record<string, string> = {};
    for (const menu of definition.menus) {
      const menuId = randomUUID();
      menus[menu.key] = menuId;
      await client.query('INSERT INTO menus (tenant_id, id, name) VALUES ($1, $2, $3)', [
        tenantId,
        menuId,
        menu.name,
      ]);
      const sections = menu.sections.map((section, position) => ({
        id: section.id,
        position,
        name: section.name,
      }));
      await client.query(
        `INSERT INTO menu_sections (tenant_id, menu_id, id, position, name)
         SELECT $1, $2, s.id, s.position, s.name
         FROM jsonb_to_recordset($3::jsonb) AS s(id text, position int, name jsonb)`,
        [tenantId, menuId, JSON.stringify(sections)],
      );
      const items = menu.sections.flatMap((section) =>
        section.items.map((item, position) => ({
          product_id: item.productId,
          section_id: section.id,
          position,
          price_minor: item.priceMinor,
          available: item.available ?? true,
        })),
      );
      await client.query(
        `INSERT INTO menu_items (tenant_id, menu_id, product_id, section_id, position, price_minor, available)
         SELECT $1, $2, i.product_id, i.section_id, i.position, i.price_minor, i.available
         FROM jsonb_to_recordset($3::jsonb)
           AS i(product_id text, section_id text, position int, price_minor int, available boolean)`,
        [tenantId, menuId, JSON.stringify(items)],
      );
    }
    const points: Record<string, WrittenPoint> = {};
    for (const brand of definition.brands) {
      const brandId = randomUUID();
      await client.query(
        'INSERT INTO brands (tenant_id, id, name, theme) VALUES ($1, $2, $3, $4)',
        [tenantId, brandId, brand.name, brand.theme],
      );
      for (const branch of brand.branches) {
        const branchId = randomUUID();
        await client.query(
          `INSERT INTO branches (tenant_id, id, brand_id, name, currency, time_zone, locales, default_locale)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [
            tenantId,
            branchId,
            brandId,
            branch.name,
            branch.currency,
            branch.timeZone,
            branch.locales,
            branch.defaultLocale,
          ],
        );
        await bindMenu(client, tenantId, 'BRANCH', branchId, branch.menu && menus[branch.menu]);
        if (branch.settings)
          await putSettings(
            client,
            { tenantId, level: 'BRANCH', scopeId: branchId },
            branch.settings,
          );
        const areaIds = new Map<AreaDefinition, string>();
        for (const area of branch.areas) {
          const areaId = randomUUID();
          areaIds.set(area, areaId);
          await client.query(
            'INSERT INTO areas (tenant_id, id, branch_id, name) VALUES ($1, $2, $3, $4)',
            [tenantId, areaId, branchId, area.name],
          );
          await bindMenu(client, tenantId, 'AREA', areaId, area.menu && menus[area.menu]);
          if (area.settings)
            await putSettings(client, { tenantId, level: 'AREA', scopeId: areaId }, area.settings);
        }
        for (const { area, point } of allPoints(branch)) {
          const pointId = randomUUID();
          const areaId = area ? (areaIds.get(area) ?? null) : null;
          await client.query(
            `INSERT INTO service_points (tenant_id, id, branch_id, area_id, kind, label)
             VALUES ($1, $2, $3, $4, $5, $6)`,
            [tenantId, pointId, branchId, areaId, point.kind, point.label],
          );
          await bindMenu(client, tenantId, 'POINT', pointId, point.menu && menus[point.menu]);
          if (point.settings)
            await putSettings(
              client,
              { tenantId, level: 'POINT', scopeId: pointId },
              point.settings,
            );
          const mode = visitModeOf([
            definition.settings,
            branch.settings,
            area?.settings,
            point.settings,
          ]);
          if (mode !== 'AUTO' && (point.openVisit ?? true))
            await openVisit(client, tenantId, pointId, mode);
          const link = await createQrLink(client, tenantId, pointId);
          points[point.alias] = {
            id: pointId,
            tenantId,
            branchId,
            areaId,
            label: point.label,
            linkId: link.id,
            token: link.token,
            visitMode: mode,
          };
        }
      }
    }
    return { tenantId, menus, points };
  });
}
