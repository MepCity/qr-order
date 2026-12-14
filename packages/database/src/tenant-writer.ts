import { randomUUID } from 'node:crypto';
import {
  CURRENCIES,
  OPTION_ID_PATTERN,
  OPTION_LIMITS,
  PRODUCT_ID_PATTERN,
  SECTION_ID_PATTERN,
  SERVICE_POINT_KINDS,
  STATION_PATTERN,
  isLocale,
  isLocalizedText,
  isPaymentMethod,
  isTaxRateBp,
  isTimeZone,
  localize,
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
  /** Tenant-wide option groups; products link to them by id (ProductDefinition.optionGroups). */
  readonly optionGroups?: readonly OptionGroupDefinition[];
  readonly menus: readonly MenuDefinition[];
  readonly brands: readonly BrandDefinition[];
}

export interface ProductDefinition {
  readonly id: string;
  readonly name: LocalizedText;
  readonly description?: LocalizedText;
  readonly taxRateBp: number;
  readonly station: string;
  /** Ids of the option groups this product offers, in display order. */
  readonly optionGroups?: readonly string[];
}

export interface OptionGroupDefinition {
  readonly id: string;
  readonly name: LocalizedText;
  /** Fewest choices per line; 1 or more makes the group required. */
  readonly min: number;
  /** Most choices per line, at least 1. */
  readonly max: number;
  readonly choices: readonly OptionChoiceDefinition[];
}

export interface OptionChoiceDefinition {
  readonly id: string;
  readonly name: LocalizedText;
  /** Added to the menu price; defaults to 0. */
  readonly priceDeltaMinor?: number;
  /** Component product of a set menu choice; its station goes onto the order line. */
  readonly productId?: string;
  readonly available?: boolean;
}

/** One menu's override of one choice; an omitted field keeps the choice's own value. */
export interface ChoiceOverrideDefinition {
  readonly groupId: string;
  readonly choiceId: string;
  readonly priceDeltaMinor?: number;
  readonly available?: boolean;
}

export interface MenuDefinition {
  /** Reference used by bindings in this definition. */
  readonly key: string;
  readonly name: string;
  readonly sections: readonly SectionDefinition[];
  readonly choiceOverrides?: readonly ChoiceOverrideDefinition[];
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
  /**
   * Stations besides the default one every branch gets ("Mutfak", which takes every routing key
   * not routed elsewhere; 0009_operations.sql), each with the routing keys sent to it.
   */
  readonly stations?: readonly StationDefinition[];
}

export interface StationDefinition {
  readonly name: string;
  /** Routing keys (products' `station`, e.g. `BAR`) whose lines go to this station. */
  readonly routingKeys: readonly string[];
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
  /** Shown to guests in their language, e.g. `{ tr: 'Masa 12', en: 'Table 12' }`. */
  readonly label: LocalizedText;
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
  /** The label in the branch default locale, for seed records and demo output. */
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

/** Price deltas are stored as integer (int4) minor units. */
const MAX_DELTA_MINOR = 2_147_483_647;
const isDelta = (value: unknown) =>
  Number.isInteger(value) && (value as number) >= 0 && (value as number) <= MAX_DELTA_MINOR;
const isOptionalBoolean = (value: unknown) => value === undefined || typeof value === 'boolean';

/** Option groups: ids, bounds, choice counts, deltas and component products. */
function checkOptionGroups(
  groups: readonly OptionGroupDefinition[],
  products: ReadonlyMap<string, ProductDefinition>,
  issues: string[],
): Map<string, OptionGroupDefinition> {
  const byId = new Map<string, OptionGroupDefinition>();
  const { maxChoicesPerGroup, maxSelectionsPerLine } = OPTION_LIMITS;
  for (const group of groups) {
    const at = 'option group ' + group.id;
    if (!OPTION_ID_PATTERN.test(group.id)) issues.push(at + ': invalid id');
    if (byId.has(group.id)) issues.push(at + ': duplicate id');
    byId.set(group.id, group);
    if (!isLocalizedText(group.name)) issues.push(at + ': invalid name');
    const { min, max } = group;
    if (
      !Number.isInteger(min) ||
      !Number.isInteger(max) ||
      min < 0 ||
      max < Math.max(min, 1) ||
      max > maxSelectionsPerLine
    )
      issues.push(`${at}: needs 0 <= min <= max, 1 <= max <= ${maxSelectionsPerLine}`);
    if (group.choices.length < 1 || group.choices.length > maxChoicesPerGroup)
      issues.push(`${at}: needs 1 to ${maxChoicesPerGroup} choices`);
    if (Number.isInteger(min) && min > group.choices.length)
      issues.push(`${at}: min exceeds the number of choices`);
    // The menu shows a product's base price: a required group must offer a free choice, so the
    // base price is a price the guest can actually order at (until an override says otherwise).
    if (
      min > 0 &&
      !group.choices.some((c) => (c.priceDeltaMinor ?? 0) === 0 && c.available !== false)
    )
      issues.push(`${at}: a required group needs an available choice without a price delta`);
    const seen = new Set<string>();
    for (const choice of group.choices) {
      const where = `${at} choice ${choice.id}`;
      if (!OPTION_ID_PATTERN.test(choice.id)) issues.push(where + ': invalid id');
      if (seen.has(choice.id)) issues.push(where + ': duplicate id');
      seen.add(choice.id);
      if (!isLocalizedText(choice.name)) issues.push(where + ': invalid name');
      if (choice.priceDeltaMinor !== undefined && !isDelta(choice.priceDeltaMinor))
        issues.push(where + ': price delta must be nonnegative minor units (int4)');
      if (!isOptionalBoolean(choice.available)) issues.push(where + ': available must be boolean');
      if (choice.productId !== undefined && !products.has(choice.productId))
        issues.push(`${where}: unknown product ${choice.productId}`);
    }
  }
  return byId;
}

/** A product's groups: known, listed once, at most the limit, selections fitting one line. */
function checkProductGroups(
  product: ProductDefinition,
  groups: ReadonlyMap<string, OptionGroupDefinition>,
  issues: string[],
) {
  const ids = product.optionGroups ?? [];
  const at = 'product ' + product.id;
  const { maxGroupsPerProduct, maxSelectionsPerLine } = OPTION_LIMITS;
  if (ids.length > maxGroupsPerProduct)
    issues.push(`${at}: more than ${maxGroupsPerProduct} option groups`);
  if (new Set(ids).size !== ids.length) issues.push(at + ': option group listed twice');
  let most = 0;
  for (const id of ids) {
    const group = groups.get(id);
    if (!group) issues.push(`${at}: unknown option group ${id}`);
    else most += group.max;
    // option_choices_self_reference: a set menu cannot contain itself (0003_menu.sql).
    if (group?.choices.some((choice) => choice.productId === product.id))
      issues.push(`${at}: option group ${id} has a choice containing the product itself`);
  }
  if (most > maxSelectionsPerLine)
    issues.push(`${at}: its groups allow more than ${maxSelectionsPerLine} selections per line`);
}

/** A menu's overrides: known choices, each once, overriding something valid. */
function checkOverrides(
  menu: MenuDefinition,
  groups: ReadonlyMap<string, OptionGroupDefinition>,
  issues: string[],
) {
  const seen = new Set<string>();
  for (const override of menu.choiceOverrides ?? []) {
    const at = `menu ${menu.key} override ${override.groupId}/${override.choiceId}`;
    const group = groups.get(override.groupId);
    if (!group?.choices.some((c) => c.id === override.choiceId))
      issues.push(at + ': unknown choice');
    const key = override.groupId + '/' + override.choiceId;
    if (seen.has(key)) issues.push(at + ': listed twice');
    seen.add(key);
    if (override.priceDeltaMinor === undefined && override.available === undefined)
      issues.push(at + ': overrides nothing');
    if (override.priceDeltaMinor !== undefined && !isDelta(override.priceDeltaMinor))
      issues.push(at + ': price delta must be nonnegative minor units (int4)');
    if (!isOptionalBoolean(override.available)) issues.push(at + ': available must be boolean');
  }
}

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
  const groups = checkOptionGroups(definition.optionGroups ?? [], products, issues);
  for (const product of definition.products) checkProductGroups(product, groups, issues);
  const menus = new Map(definition.menus.map((menu) => [menu.key, menu]));
  if (menus.size !== definition.menus.length) issues.push('menus: duplicate key');
  for (const menu of definition.menus) {
    checkOverrides(menu, groups, issues);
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
      const routed = new Set<string>();
      for (const station of branch.stations ?? []) {
        if (
          !station.name.trim() ||
          station.name.trim() !== station.name ||
          station.name.length > 60
        )
          issues.push(`${at}: invalid station name ${JSON.stringify(station.name)}`);
        for (const key of station.routingKeys) {
          if (!/^[A-Z][A-Z0-9_]{0,31}$/.test(key)) issues.push(`${at}: invalid routing key ${key}`);
          if (routed.has(key)) issues.push(`${at}: routing key ${key} routed twice`);
          routed.add(key);
        }
      }
      if (!branch.locales.every(isLocale) || !branch.locales.includes(branch.defaultLocale))
        issues.push(at + ': default locale must be one of its locales');
      for (const { point } of allPoints(branch)) {
        if (!ALIAS.test(point.alias) || aliases.has(point.alias))
          issues.push(`point ${point.alias}: alias must be unique and slug-like`);
        aliases.add(point.alias);
        if (!(SERVICE_POINT_KINDS as readonly string[]).includes(point.kind))
          issues.push(`point ${point.alias}: unknown kind`);
        if (!isLocalizedText(point.label)) issues.push(`point ${point.alias}: invalid label`);
        else if (missingLocales(point.label, [branch.defaultLocale]).length)
          issues.push(`point ${point.alias}: label has no ${branch.defaultLocale} text`);
      }
      for (const key of reachableMenus(branch)) {
        const menu = menus.get(key);
        if (!menu) {
          issues.push(`${at}: unknown menu ${key}`);
          continue;
        }
        const required = [branch.defaultLocale];
        const lacks = (text: LocalizedText) =>
          isLocalizedText(text) && missingLocales(text, required).length > 0;
        const shownGroups = new Set<string>();
        for (const section of menu.sections) {
          if (lacks(section.name))
            issues.push(`${at}: section ${section.id} has no ${branch.defaultLocale} name`);
          for (const item of section.items) {
            const product = products.get(item.productId);
            if (product && lacks(product.name))
              issues.push(`${at}: product ${item.productId} has no ${branch.defaultLocale} name`);
            for (const id of product?.optionGroups ?? []) shownGroups.add(id);
          }
        }
        // Order lines copy group and choice names in the branch default locale.
        for (const id of shownGroups) {
          const group = groups.get(id);
          if (!group) continue;
          if (lacks(group.name))
            issues.push(`${at}: option group ${id} has no ${branch.defaultLocale} name`);
          for (const choice of group.choices)
            if (lacks(choice.name))
              issues.push(
                `${at}: option choice ${id}/${choice.id} has no ${branch.defaultLocale} name`,
              );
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

/** Option groups, their choices and the product links, inside the tenant's transaction. */
async function writeOptions(client: ClientBase, tenantId: string, definition: TenantDefinition) {
  const groups = definition.optionGroups ?? [];
  await client.query(
    `INSERT INTO option_groups (tenant_id, id, name, min_select, max_select)
     SELECT $1, g.id, g.name, g.min_select, g.max_select
     FROM jsonb_to_recordset($2::jsonb) AS g(id text, name jsonb, min_select int, max_select int)`,
    [
      tenantId,
      JSON.stringify(
        groups.map((g) => ({ id: g.id, name: g.name, min_select: g.min, max_select: g.max })),
      ),
    ],
  );
  const choices = groups.flatMap((group) =>
    group.choices.map((choice, position) => ({
      group_id: group.id,
      id: choice.id,
      name: choice.name,
      position,
      price_delta_minor: choice.priceDeltaMinor ?? 0,
      product_id: choice.productId ?? null,
      available: choice.available ?? true,
    })),
  );
  await client.query(
    `INSERT INTO option_choices (tenant_id, group_id, id, name, position, price_delta_minor, product_id, available)
     SELECT $1, c.group_id, c.id, c.name, c.position, c.price_delta_minor, c.product_id, c.available
     FROM jsonb_to_recordset($2::jsonb) AS c(group_id text, id text, name jsonb, position int,
       price_delta_minor int, product_id text, available boolean)`,
    [tenantId, JSON.stringify(choices)],
  );
  const links = definition.products.flatMap((product) =>
    (product.optionGroups ?? []).map((group_id, position) => ({
      product_id: product.id,
      group_id,
      position,
    })),
  );
  await client.query(
    `INSERT INTO product_option_groups (tenant_id, product_id, group_id, position)
     SELECT $1, l.product_id, l.group_id, l.position
     FROM jsonb_to_recordset($2::jsonb) AS l(product_id text, group_id text, position int)`,
    [tenantId, JSON.stringify(links)],
  );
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
    await writeOptions(client, tenantId, definition);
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
      const overrides = (menu.choiceOverrides ?? []).map((o) => ({
        group_id: o.groupId,
        choice_id: o.choiceId,
        price_delta_minor: o.priceDeltaMinor ?? null,
        available: o.available ?? null,
      }));
      await client.query(
        `INSERT INTO menu_choice_overrides (tenant_id, menu_id, group_id, choice_id, price_delta_minor, available)
         SELECT $1, $2, o.group_id, o.choice_id, o.price_delta_minor, o.available
         FROM jsonb_to_recordset($3::jsonb)
           AS o(group_id text, choice_id text, price_delta_minor int, available boolean)`,
        [tenantId, menuId, JSON.stringify(overrides)],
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
        for (const [index, station] of (branch.stations ?? []).entries()) {
          const stationId = randomUUID();
          await client.query(
            `INSERT INTO stations (tenant_id, id, branch_id, name, position)
             VALUES ($1, $2, $3, $4, $5)`,
            [tenantId, stationId, branchId, station.name, index + 1],
          );
          for (const key of station.routingKeys)
            await client.query(
              `INSERT INTO station_routes (tenant_id, id, branch_id, routing_key, station_id)
               VALUES ($1, $2, $3, $4, $5)`,
              [tenantId, randomUUID(), branchId, key, stationId],
            );
        }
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
            [tenantId, pointId, branchId, areaId, point.kind, JSON.stringify(point.label)],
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
            label: localize(point.label, branch.defaultLocale, branch.defaultLocale),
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
