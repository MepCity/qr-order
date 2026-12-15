import { createHash, randomBytes, randomUUID } from 'node:crypto';
import {
  closeMigrationWindow,
  createFirstOwner,
  deriveStaffKey,
  generateStaffToken,
  migrate,
  openMigrationWindow,
  provisionDatabase,
  withTenant,
  writeTenant,
  type TenantDefinition,
  type WrittenTenant,
} from '@qr/database';
import {
  credentialFingerprint,
  generateSealingKeyPair,
  parsePublicKey,
  requiredBuyerFields,
  seal,
} from '@qr/payments';
import pg from 'pg';

/**
 * Payments service fixtures: a scratch database of its own (the service claims across tenants),
 * tenants with online payment, a simulator merchant per tenant registered the way the admin API
 * will (sealed credential, set_payment_account), guests and prepaid rounds written as the guest
 * API writes them. scripts/lab.mjs provides the roles (QR_TEST_SUPERUSER, QR_TEST_OWNER, …).
 */
const env = process.env;
const urls = {
  superuser: env.QR_TEST_SUPERUSER ?? '',
  owner: env.QR_TEST_OWNER ?? '',
  runtime: env.QR_DEMO_DATABASE ?? '',
  staff: env.QR_STAFF_DATABASE ?? '',
  payments: env.QR_PAYMENTS_DATABASE ?? '',
  hooks: env.QR_HOOKS_DATABASE ?? '',
  worker: env.QR_WORKER_DATABASE ?? '',
};
if (
  env.QR_MODE !== 'local' ||
  Object.values(urls).some((url) => !url || new URL(url).hostname !== '127.0.0.1')
)
  throw Error('Use pnpm verify');

export type Role = keyof typeof urls;
const at = (url: string, database: string) => {
  const target = new URL(url);
  target.pathname = '/' + database;
  return target.href;
};

async function connect(url: string) {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  return client;
}

// The same key as the database package's tests: one migration window at a time.
const WINDOW_LOCK = 72_301_446_118;
export const POINTS = 40;

export interface Scratch {
  readonly name: string;
  url(role: Role): string;
  drop(): Promise<void>;
}

/** A fresh database, provisioned and migrated as the lab's own, with the test scrypt cost. */
export async function scratch(): Promise<Scratch> {
  const name = 'qr_p_' + randomBytes(6).toString('hex');
  const admin = await connect(at(urls.superuser, 'qr_demo'));
  try {
    await admin.query(`CREATE DATABASE ${name}`);
  } finally {
    await admin.end();
  }
  const su = await connect(at(urls.superuser, name));
  try {
    await provisionDatabase(su, name);
  } finally {
    await su.end();
  }
  const lock = await connect(at(urls.superuser, 'qr_demo'));
  try {
    await lock.query('SELECT pg_advisory_lock($1)', [WINDOW_LOCK]);
    await openMigrationWindow(lock);
    try {
      await migrate({ connectionString: at(urls.owner, name) });
    } finally {
      await closeMigrationWindow(lock);
    }
  } finally {
    await lock.end();
  }
  const fix = await connect(at(urls.superuser, name));
  await fix.query('UPDATE identity.kdf_policy SET log_n = 10, r = 8, p = 1');
  await fix.end();
  return {
    name,
    url: (role) => at(urls[role], name),
    drop: async () => {
      const client = await connect(at(urls.superuser, 'qr_demo'));
      await client.query(`DROP DATABASE ${name} WITH (FORCE)`).finally(() => client.end());
    },
  };
}

const definition = (name: string): TenantDefinition => ({
  name,
  capabilities: ['PAY_LATER', 'ONLINE'],
  settings: { payment: { methods: ['PAY_LATER', 'ONLINE'], online: true } },
  products: [{ id: 'tea', name: { tr: 'Çay' }, taxRateBp: 1000, station: 'BAR' }],
  menus: [
    {
      key: 'main',
      name: 'Ana',
      sections: [{ id: 's', name: { tr: 'S' }, items: [{ productId: 'tea', priceMinor: 5000 }] }],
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

export interface Merchant {
  readonly merchantId: string;
  readonly secret: string;
  /** What the merchant requires of the buyer (a merchant created with requireBuyer). */
  readonly buyerFields?: readonly string[];
}

export interface Tenant {
  readonly written: WrittenTenant;
  readonly id: string;
  readonly account: string;
  readonly merchant: Merchant;
  readonly staffToken: string;
  nextPoint: number;
}

export interface Keys {
  readonly publicKey: string;
  readonly privateKey: string;
}

export const newKeys = (version = 1): Keys => generateSealingKeyPair(version);

/** A tenant with a simulator account on `merchant`, set by its owner through the staff role. */
export async function tenant(
  db: { owner: pg.Client; staff: pg.Client },
  name: string,
  merchant: Merchant,
  keys: Keys,
): Promise<Tenant> {
  const written = await writeTenant(db.owner, definition(name));
  const email = `${name}-${randomUUID().slice(0, 8)}@example.com`;
  const password = 'parola-' + randomUUID();
  await createFirstOwner(db.owner, {
    tenantId: written.tenantId,
    email,
    displayName: name,
    password,
  });
  const challenge = (
    await db.staff.query<{ salt: Buffer; kdf_log_n: number; kdf_r: number; kdf_p: number }>(
      'SELECT * FROM identity.login_challenge($1)',
      [email],
    )
  ).rows[0];
  if (!challenge) throw new Error('no login challenge');
  const key = await deriveStaffKey(password, challenge.salt, {
    logN: challenge.kdf_log_n,
    r: challenge.kdf_r,
    p: challenge.kdf_p,
  });
  const staffToken = generateStaffToken();
  await db.staff.query('SELECT * FROM identity.login_verify($1, $2, $3)', [email, key, staffToken]);
  const account = await setAccount(db.staff, staffToken, written.tenantId, merchant, keys, 1);
  return { written, id: written.tenantId, account, merchant, staffToken, nextPoint: 0 };
}

/**
 * Sets the tenant's simulator account as the admin API will (docs/tahsilat.md "G2b için kesin
 * kurallar"): the buyer fields learned from the credential, the credential sealed under
 * exactly the provider, mode and credential version passed to set_payment_account.
 */
export async function setAccount(
  staff: pg.Client,
  staffToken: string,
  tenantId: string,
  merchant: Merchant,
  keys: Keys,
  credentialVersion: number,
): Promise<string> {
  const credential = Buffer.from(JSON.stringify(merchant));
  const context = {
    purpose: 'credential',
    tenantId,
    provider: 'SIMULATOR',
    mode: 'TEST',
    credentialVersion,
  } as const;
  const publicKey = parsePublicKey(keys.publicKey);
  const account = await staffCall<{ id: string }>(
    staff,
    staffToken,
    'ledger.set_payment_account($1, $2, $3, $4, $5, $6, $7)',
    [
      'SIMULATOR',
      'TEST',
      seal(publicKey, credential, context),
      publicKey.version,
      credentialFingerprint(tenantId, 'SIMULATOR', 'TEST', credential),
      credentialVersion,
      requiredBuyerFields('SIMULATOR', credential, 'TEST') ?? [],
    ],
  );
  return account.id;
}

/** One staff function call in its own transaction (enter_staff, as the admin API does). */
export async function staffCall<T>(
  staff: pg.Client,
  token: string,
  call: string,
  params: unknown[],
) {
  await staff.query('BEGIN');
  try {
    await staff.query('SELECT * FROM identity.enter_staff($1, NULL)', [token]);
    const { rows } = await staff.query<{ r: T }>(`SELECT ${call} AS r`, params);
    await staff.query('COMMIT');
    const row = rows[0];
    if (!row) throw new Error('no answer');
    return row.r;
  } catch (error) {
    await staff.query('ROLLBACK');
    throw error;
  }
}

export interface Guest {
  readonly tenant: string;
  readonly hash: string;
  readonly visit: string;
  readonly id: string;
  readonly point: string;
  readonly menu: string;
}

/** A guest session at the tenant's next point, in a visit of its own. */
export async function guest(owner: pg.Client, t: Tenant): Promise<Guest> {
  const point = Object.values(t.written.points)[t.nextPoint++ % POINTS];
  if (!point) throw new Error('no point');
  return withTenant(owner, t.id, async () => {
    await owner.query(
      'UPDATE visits SET closed_at = now() WHERE point_id = $1 AND closed_at IS NULL',
      [point.id],
    );
    const visit = randomUUID();
    await owner.query(
      "INSERT INTO visits (tenant_id, id, point_id, mode) VALUES ($1, $2, $3, 'STAFF')",
      [t.id, visit, point.id],
    );
    const id = randomUUID();
    const hash = createHash('sha256').update(randomUUID()).digest('hex');
    await owner.query(
      'INSERT INTO guests (tenant_id, id, visit_id, token_hash) VALUES ($1, $2, $3, $4)',
      [t.id, id, visit, hash],
    );
    return { tenant: t.id, hash, visit, id, point: point.id, menu: t.written.menus.main ?? '' };
  });
}

/** A prepaid round (ONLINE) of `quantity` teas, written as the guest API writes it. */
export async function prepaidRound(runtime: pg.Client, g: Guest, quantity = 1) {
  const id = randomUUID();
  await withTenant(runtime, g.tenant, async () => {
    await runtime.query(
      `INSERT INTO rounds (tenant_id, id, visit_id, guest_id, point_id, menu_id, currency,
         request_key, fingerprint, payment_method, settings_version, settings, state, total_minor, note)
       VALUES ($1, $2, $3, $4, $5, $6, 'TRY', $7, 'f', 'ONLINE', $8, $9, 'AWAITING_PAYMENT', $10, '')`,
      [
        g.tenant,
        id,
        g.visit,
        g.id,
        g.point,
        g.menu,
        randomUUID(),
        '0'.repeat(32),
        {},
        5000 * quantity,
      ],
    );
    await runtime.query(
      `INSERT INTO lines (tenant_id, round_id, position, product_id, name, base_minor, unit_minor,
         tax_rate_bp, station, quantity, note)
       VALUES ($1, $2, 0, 'tea', 'Çay', 5000, 5000, 1000, 'BAR', $3, '')`,
      [g.tenant, id, quantity],
    );
  });
  return id;
}

/** One guest function call, as the guest API makes it. */
export async function guestCall<T>(runtime: pg.Client, g: Guest, call: string, params: unknown[]) {
  const { rows } = await withTenant(runtime, g.tenant, () =>
    runtime.query<{ r: T }>(`SELECT ${call} AS r`, params),
  );
  return rows[0]?.r ?? null;
}
