import { createHash, randomUUID } from 'node:crypto';
import { initialRoundState, type PaymentMethod } from '@qr/domain';
import type pg from 'pg';
import { withTenant, type TenantDefinition, type WrittenTenant } from '../../src/index.js';
import { inStaff, type Login } from './staff-support.js';

/**
 * Operations fixtures (0009/0010_operations): a tenant with a kitchen (the default station
 * "Mutfak") and a bar, guest sessions with known token hashes, and rounds written as the guest API
 * writes them.
 */

export const POINTS = 48;

/** Products: tea and ayran go to the bar, burger and the set menu to the kitchen. */
export const opsTenant = (name: string): TenantDefinition => ({
  name,
  capabilities: ['PAY_LATER', 'ROOM_CHARGE', 'ONLINE'],
  settings: { payment: { methods: ['PAY_LATER', 'ROOM_CHARGE', 'ONLINE'] } },
  products: [
    { id: 'tea', name: { tr: 'Çay' }, taxRateBp: 1000, station: 'BAR' },
    { id: 'ayran', name: { tr: 'Ayran' }, taxRateBp: 1000, station: 'BAR' },
    { id: 'burger', name: { tr: 'Burger' }, taxRateBp: 1000, station: 'KITCHEN' },
    {
      id: 'combo',
      name: { tr: 'Menü' },
      taxRateBp: 1000,
      station: 'KITCHEN',
      optionGroups: ['drink'],
    },
  ],
  optionGroups: [
    {
      id: 'drink',
      name: { tr: 'İçecek' },
      min: 0,
      max: 1,
      choices: [
        { id: 'ayran', name: { tr: 'Ayran' }, productId: 'ayran' },
        { id: 'plain', name: { tr: 'Sade' } },
      ],
    },
  ],
  menus: [
    {
      key: 'main',
      name: 'Ana',
      sections: [
        {
          id: 's',
          name: { tr: 'Hepsi' },
          items: [
            { productId: 'tea', priceMinor: 5000 },
            { productId: 'ayran', priceMinor: 4000 },
            { productId: 'burger', priceMinor: 20000 },
            { productId: 'combo', priceMinor: 30000 },
          ],
        },
      ],
    },
  ],
  brands: [
    {
      name: name + ' marka',
      theme: 'default',
      branches: [
        {
          name: 'Merkez',
          currency: 'TRY',
          timeZone: 'Europe/Istanbul',
          locales: ['tr'],
          defaultLocale: 'tr',
          menu: 'main',
          stations: [{ name: 'Bar', routingKeys: ['BAR'] }],
          areas: [
            {
              name: 'Salon',
              points: Array.from({ length: POINTS }, (_, i) => ({
                alias: `${name}-${i}`,
                label: { tr: 'Masa ' + i },
                kind: 'TABLE' as const,
              })),
            },
          ],
        },
      ],
    },
  ],
});

export interface Guest {
  readonly id: string;
  /** The session token hash the guest API sends to the guest functions. */
  readonly hash: string;
  readonly visit: string;
  readonly tenant: string;
  readonly point: string;
  readonly branch: string;
  readonly menu: string;
}

export const pointOf = (t: WrittenTenant, index: number) => {
  const point = Object.values(t.points)[index];
  if (!point) throw new Error('no point ' + index);
  return point;
};

/** A guest session at a point, in its open visit (opened as STAFF when it has none). */
export async function guestAt(owner: pg.Client, t: WrittenTenant, index: number): Promise<Guest> {
  const point = pointOf(t, index);
  return withTenant(owner, t.tenantId, async () => {
    let visit = (
      await owner.query<{ id: string }>(
        'SELECT id FROM visits WHERE point_id = $1 AND closed_at IS NULL',
        [point.id],
      )
    ).rows[0]?.id;
    if (!visit) {
      visit = randomUUID();
      await owner.query(
        "INSERT INTO visits (tenant_id, id, point_id, mode) VALUES ($1, $2, $3, 'STAFF')",
        [t.tenantId, visit, point.id],
      );
    }
    const id = randomUUID();
    const hash = createHash('sha256').update(randomUUID()).digest('hex');
    await owner.query(
      'INSERT INTO guests (tenant_id, id, visit_id, token_hash) VALUES ($1, $2, $3, $4)',
      [t.tenantId, id, visit, hash],
    );
    return {
      id,
      hash,
      visit,
      tenant: t.tenantId,
      point: point.id,
      branch: point.branchId,
      menu: t.menus.main ?? '',
    };
  });
}

export interface LineSpec {
  readonly product: string;
  readonly station: string;
  readonly quantity?: number;
  readonly unit?: number;
  /** One selection of the `drink` group: a component product, or none. */
  readonly drink?: 'ayran' | 'plain';
}

export const TEA: LineSpec = { product: 'tea', station: 'BAR', unit: 5000 };
export const BURGER: LineSpec = { product: 'burger', station: 'KITCHEN', unit: 20000 };
export const COMBO: LineSpec = {
  product: 'combo',
  station: 'KITCHEN',
  unit: 30000,
  drink: 'ayran',
};

export interface PlaceOptions {
  readonly method?: PaymentMethod;
  /** The settings snapshot asks for staff approval (ordering.staffApproval). */
  readonly approval?: boolean;
  readonly lines?: readonly LineSpec[];
}

/** The statements of one round as qr_runtime runs them, inside the caller's transaction. */
export async function insertRound(
  runtime: pg.Client,
  g: Guest,
  { method = 'PAY_LATER', approval = true, lines = [TEA] }: PlaceOptions = {},
): Promise<string> {
  const id = randomUUID();
  const total = lines.reduce((sum, l) => sum + (l.unit ?? 1000) * (l.quantity ?? 1), 0);
  await runtime.query(
    `INSERT INTO rounds (tenant_id, id, visit_id, guest_id, point_id, menu_id, currency,
       request_key, fingerprint, payment_method, settings_version, settings, state, total_minor,
       note)
     VALUES ($1, $2, $3, $4, $5, $6, 'TRY', $7, 'f', $8, $9, $10, $11, $12, '')`,
    [
      g.tenant,
      id,
      g.visit,
      g.id,
      g.point,
      g.menu,
      randomUUID(),
      method,
      '0'.repeat(32),
      { ordering: { staffApproval: approval } },
      initialRoundState(method),
      total,
    ],
  );
  for (const [position, line] of lines.entries()) {
    await runtime.query(
      `INSERT INTO lines (tenant_id, round_id, position, product_id, name, base_minor, unit_minor,
         tax_rate_bp, station, quantity, note)
       VALUES ($1, $2, $3, $4, $4, $5, $5, 1000, $6, $7, '')`,
      [g.tenant, id, position, line.product, line.unit ?? 1000, line.station, line.quantity ?? 1],
    );
    if (line.drink)
      await runtime.query(
        `INSERT INTO line_selections (tenant_id, round_id, line_position, position, group_id,
           choice_id, group_name, choice_name, price_delta_minor, product_id, station)
         VALUES ($1, $2, $3, 0, 'drink', $4, 'İçecek', $4, 0, $5, $6)`,
        [
          g.tenant,
          id,
          position,
          line.drink,
          line.drink === 'ayran' ? 'ayran' : null,
          line.drink === 'ayran' ? 'BAR' : null,
        ],
      );
  }
  return id;
}

/** A round placed and committed as the guest API places it. */
export const place = (runtime: pg.Client, g: Guest, options: PlaceOptions = {}) =>
  withTenant(runtime, g.tenant, () => insertRound(runtime, g, options));

/** One staff function call in its own committed transaction: `SELECT <call> AS r`. */
export async function op<T = Json>(
  staff: pg.Client,
  who: Login,
  call: string,
  params: unknown[] = [],
): Promise<T> {
  const { rows } = await inStaff(staff, who.token, () =>
    staff.query<{ r: T }>(`SELECT ${call} AS r`, params),
  );
  return rows[0]!.r;
}

/** One guest function call, as the guest API makes it (qr.tenant from the session's link). */
export async function asGuest<T = Json>(
  runtime: pg.Client,
  g: Guest,
  call: string,
  params: unknown[] = [],
): Promise<T> {
  const { rows } = await withTenant(runtime, g.tenant, () =>
    runtime.query<{ r: T }>(`SELECT ${call} AS r`, params),
  );
  return rows[0]!.r;
}

// JSON as the functions return it; fields are read by name in the tests.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Json = Record<string, any>;

/** A promise to release a held transaction with, and the promise itself. */
export function gate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => (open = resolve));
  return { open, opened };
}

/** Whether `promise` is still pending after `ms` (a statement waiting for a lock). */
export async function stillWaiting(promise: Promise<unknown>, ms = 150): Promise<boolean> {
  const marker = Symbol('waiting');
  const result = await Promise.race([
    promise.then(
      () => null,
      () => null,
    ),
    new Promise((resolve) => setTimeout(() => resolve(marker), ms)),
  ]);
  return result === marker;
}
