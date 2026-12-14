import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { INestApplication } from '@nestjs/common';
import {
  putSettings,
  withTenant,
  writeTenant,
  type ChoiceOverrideDefinition,
  type OptionGroupDefinition,
  type SettingsTarget,
  type TenantDefinition,
} from '@qr/database';
import type { PaymentMethod, SettingsDocument } from '@qr/domain';
import type { SeedRecord } from '@qr/sample-data';
import { Client } from 'pg';
import { afterAll, beforeAll, expect } from 'vitest';
import { createApp, type AppOptions } from '../../src/app.js';
import { loadConfig, type AppConfig } from '../../src/config.js';
import type { LogEntry } from '../../src/logging.js';
import type { AdminLimiters } from '../../src/admin/admin-limits.js';
import type { DeriveKey } from '../../src/admin/derivations.js';
import type { RateLimiters } from '../../src/rate-limit/rate-limits.js';

/**
 * scripts/lab.mjs runs these suites against a disposable, provisioned, migrated and seeded
 * database: QR_TEST_OWNER is qr_owner, QR_DEMO_DATABASE the runtime role, QR_SEED_FILE the seed
 * record with this run's QR tokens.
 */
export const runtimeUrl = process.env.QR_DEMO_DATABASE ?? '';
export const ownerUrl = process.env.QR_TEST_OWNER ?? '';
const seedFile = process.env.QR_SEED_FILE;
if (
  process.env.QR_MODE !== 'local' ||
  !ownerUrl ||
  !seedFile ||
  new URL(ownerUrl).hostname !== '127.0.0.1' ||
  new URL(ownerUrl).pathname !== '/qr_demo' ||
  new URL(ownerUrl).username !== 'qr_owner'
)
  throw Error('Use pnpm verify');

export const seed = JSON.parse(readFileSync(seedFile, 'utf8')) as SeedRecord;
// One test file opens many sessions from 127.0.0.1; the rate-limit tests build their own limits.
export const config = loadConfig({ ...process.env, QR_RATE_LIMIT_FACTOR: '1000' });
export const sha = (s: string) => createHash('sha256').update(s).digest('hex');

/** Seeded points. Tests only read their shared state; anything a test changes is a fixture. */
export function tokenOf(alias: string): string {
  const point = seed.points[alias];
  if (!point) throw new Error('Seed has no point ' + alias);
  return point.token;
}
export const tenantOf = (alias: string) => seed.points[alias]?.tenantId ?? '';

/** Starts an API on a free port for one test file and an owner connection for fixtures. */
export function useApi(
  options: {
    config?: AppConfig;
    limiters?: RateLimiters;
    adminLimiters?: AdminLimiters;
    deriveKey?: DeriveKey;
    adminSleep?: (ms: number) => Promise<unknown>;
    feed?: AppOptions['feed'];
  } = {},
) {
  const ctx = {
    admin: new Client({ connectionString: ownerUrl }),
    logs: [] as LogEntry[],
    origin: '',
    app: undefined as INestApplication | undefined,
  };
  beforeAll(async () => {
    await ctx.admin.connect();
    ctx.app = await createApp(options.config ?? config, {
      log: (entry) => ctx.logs.push(entry),
      ...(options.limiters ? { limiters: options.limiters } : {}),
      ...(options.adminLimiters ? { adminLimiters: options.adminLimiters } : {}),
      ...(options.deriveKey ? { deriveKey: options.deriveKey } : {}),
      ...(options.adminSleep ? { adminSleep: options.adminSleep } : {}),
      ...(options.feed ? { feed: options.feed } : {}),
    });
    ctx.app.useLogger(false);
    await ctx.app.listen(0, '127.0.0.1');
    ctx.origin = await ctx.app.getUrl();
  });
  afterAll(async () => {
    await ctx.app?.close();
    await ctx.admin.end();
  });
  return ctx;
}
export type Api = ReturnType<typeof useApi>;

export function client(api: Api) {
  const request = async (
    token: string,
    path: string,
    method = 'GET',
    auth = '',
    body?: unknown,
    key: string = randomUUID(),
    headers: Record<string, string> = {},
  ) => {
    const r = await fetch(api.origin + '/v1/q/' + token + '/' + path, {
      method,
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': key,
        ...(auth ? { Authorization: 'Bearer ' + auth } : {}),
        ...headers,
      },
      body: JSON.stringify(body),
    });
    return { status: r.status, headers: r.headers, data: await r.json() };
  };
  const guest = async (token: string): Promise<string> => {
    const result = await request(token, 'sessions', 'POST');
    expect(result.status).toBe(201);
    return result.data.token;
  };
  const menu = async (token: string, query = '', headers: Record<string, string> = {}) =>
    (await request(token, 'menu' + query, 'GET', '', undefined, undefined, headers)).data;
  /** A one-latte basket priced and versioned exactly as the point's menu shows it now. */
  const cartFor = async (
    token: string,
    payment: PaymentMethod = 'PAY_LATER',
    productId = 'iced-latte',
  ) => {
    const m = await menu(token);
    const item = m.sections
      .flatMap((s: { items: { id: string; priceMinor: number }[] }) => s.items)
      .find((i: { id: string }) => i.id === productId);
    return {
      payment,
      policyVersion: m.settings.version as string,
      currency: m.currency as string,
      items: [{ productId, expectedUnitMinor: item?.priceMinor ?? 1, quantity: 1 }],
    };
  };
  const submit = (token: string, auth: string, body: unknown, key: string = randomUUID()) =>
    request(token, 'orders', 'POST', auth, body, key);
  return { request, guest, menu, cartFor, submit };
}

/** Runs one statement as qr_owner inside `tenant`'s context (FORCE RLS shows nothing otherwise). */
export async function owned(api: Api, tenant: string, sql: string, params: unknown[] = []) {
  return withTenant(api.admin, tenant, () => api.admin.query(sql, params));
}

export async function setSettings(api: Api, target: SettingsTarget, document: SettingsDocument) {
  return withTenant(api.admin, target.tenantId, () => putSettings(api.admin, target, document));
}

export interface Fixture {
  tenant: string;
  token: string;
  pointId: string;
  areaId: string;
  branchId: string;
  menuId: string;
  /** Tokens of every point by alias, `masa` included. */
  tokens: Record<string, string>;
}

export interface FixtureOptions {
  products?: {
    id: string;
    price: number;
    available?: boolean;
    name?: Record<string, string>;
    station?: string;
    taxRateBp?: number;
    optionGroups?: string[];
  }[];
  /** Product cards that are not on the menu (e.g. set menu components). */
  cards?: { id: string; station: string }[];
  optionGroups?: OptionGroupDefinition[];
  overrides?: ChoiceOverrideDefinition[];
  methods?: PaymentMethod[];
  settings?: SettingsDocument;
  locales?: string[];
  /** Extra points in the same area, by alias (the first point is always `masa`). */
  morePoints?: string[];
}

/** A private tenant with one open table, so a test can change prices, settings or visits freely. */
export async function fixture(api: Api, options: FixtureOptions = {}): Promise<Fixture> {
  const products = options.products ?? [{ id: 'iced-latte', price: 18000 }];
  const methods = options.methods ?? ['PAY_LATER'];
  const definition: TenantDefinition = {
    name: 'Test',
    capabilities: ['ONLINE', 'PAY_LATER', 'ROOM_CHARGE'],
    settings: { ...options.settings, payment: { methods } },
    products: [
      ...products.map((p) => ({
        id: p.id,
        name: p.name ?? { tr: p.id },
        taxRateBp: p.taxRateBp ?? 1000,
        station: p.station ?? 'BAR',
        ...(p.optionGroups ? { optionGroups: p.optionGroups } : {}),
      })),
      ...(options.cards ?? []).map((c) => ({
        id: c.id,
        name: { tr: c.id },
        taxRateBp: 1000,
        station: c.station,
      })),
    ],
    ...(options.optionGroups ? { optionGroups: options.optionGroups } : {}),
    menus: [
      {
        key: 'main',
        name: 'Ana',
        ...(options.overrides ? { choiceOverrides: options.overrides } : {}),
        sections: [
          {
            id: 'kahve',
            name: { tr: 'Kahve', en: 'Coffee' },
            items: products.map((p) => ({
              productId: p.id,
              priceMinor: p.price,
              ...(p.available === undefined ? {} : { available: p.available }),
            })),
          },
        ],
      },
    ],
    brands: [
      {
        name: 'Test',
        theme: 'default',
        branches: [
          {
            name: 'Merkez',
            currency: 'TRY',
            timeZone: 'Europe/Istanbul',
            locales: options.locales ?? ['tr'],
            defaultLocale: 'tr',
            menu: 'main',
            areas: [
              {
                name: 'Salon',
                points: ['masa', ...(options.morePoints ?? [])].map((alias) => ({
                  alias,
                  label: alias === 'masa' ? { tr: 'Masa', en: 'Table' } : { tr: alias },
                  kind: 'TABLE' as const,
                })),
              },
            ],
          },
        ],
      },
    ],
  };
  const written = await writeTenant(api.admin, definition);
  const point = written.points.masa;
  if (!point?.areaId) throw new Error('fixture point missing');
  return {
    tenant: written.tenantId,
    token: point.token,
    pointId: point.id,
    areaId: point.areaId,
    branchId: point.branchId,
    menuId: written.menus.main ?? '',
    tokens: Object.fromEntries(
      Object.entries(written.points).map(([alias, p]) => [alias, p.token]),
    ),
  };
}

/**
 * Ends the work at the point's open visit as staff would (stage E staff API): live tickets are
 * served, which completes their rounds, and waiting rounds rejected. A busy visit is never
 * closed, by staff, the cleanup job or a new guest's scan (close_guard, 0009_operations.sql), so
 * tests that close or age a visit with orders on it finish its work first.
 */
export async function finishWork(api: Api, tenant: string, pointId: string) {
  const open = 'SELECT id FROM visits WHERE point_id = $1 AND closed_at IS NULL';
  for (const [from, to] of [
    ['NEW', 'IN_PROGRESS'],
    ['IN_PROGRESS', 'READY'],
    ['READY', 'SERVED'],
  ])
    await owned(
      api,
      tenant,
      `UPDATE tickets SET state = $2, started_at = coalesce(started_at, now()),
         ready_at = CASE WHEN $2 IN ('READY', 'SERVED') THEN coalesce(ready_at, now()) END,
         served_at = CASE WHEN $2 = 'SERVED' THEN now() END
       WHERE state = $3 AND visit_id IN (${open})`,
      [pointId, to, from],
    );
  await owned(
    api,
    tenant,
    `UPDATE rounds SET state = 'REJECTED', ended_at = now(), end_reason = 'test'
     WHERE state IN ('AWAITING_STAFF', 'AWAITING_ROOM_APPROVAL', 'AWAITING_PAYMENT')
       AND visit_id IN (${open})`,
    [pointId],
  );
}

/** Moves a visit's clock back by `minutes`, as if nothing had happened at it since. */
export async function ageVisit(api: Api, tenant: string, pointId: string, minutes: number) {
  await owned(
    api,
    tenant,
    `UPDATE visits SET opened_at = opened_at - make_interval(mins => $2),
       last_activity_at = last_activity_at - make_interval(mins => $2)
     WHERE point_id = $1 AND closed_at IS NULL`,
    [pointId, minutes],
  );
}

export async function withRuntime<T>(fn: (db: Client) => Promise<T>): Promise<T> {
  const db = new Client({ connectionString: runtimeUrl });
  await db.connect();
  try {
    return await fn(db);
  } finally {
    await db.end();
  }
}
