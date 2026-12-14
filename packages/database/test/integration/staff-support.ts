import { createHash, randomUUID } from 'node:crypto';
import type { StaffRole } from '@qr/domain';
import pg from 'pg';
import {
  createFirstOwner,
  deriveStaffKey,
  generateStaffToken,
  newStaffSalt,
  withTenant,
  type StaffKdf,
  type TenantDefinition,
  type WrittenTenant,
} from '../../src/index.js';

const { Client } = pg;

/**
 * Test-only scrypt cost: production parameters would make every login take a quarter second.
 * migrateScratch writes it into identity.kdf_policy as a superuser.
 */
export const CHEAP_KDF: StaffKdf = Object.freeze({ logN: 10, r: 8, p: 1 });

export const verifierOf = (key: Buffer) => createHash('sha256').update(key).digest();

export interface StaffUser {
  readonly id: string;
  readonly email: string;
  readonly password: string;
}

const uniqueEmail = (label: string) => `${label}-${randomUUID().slice(0, 8)}@example.com`;
export const passwordFor = (label: string) => `${label}-parola-${randomUUID().slice(0, 8)}`;

/** The first OWNER of `tenant`, created through create_first_owner as qr_owner. */
export async function firstOwner(owner: pg.Client, tenant: string, label = 'sahip') {
  const email = uniqueEmail(label);
  const password = passwordFor(label);
  const id = await createFirstOwner(owner, {
    tenantId: tenant,
    email,
    displayName: label,
    password,
  });
  return { id, email, password } satisfies StaffUser;
}

/**
 * A further account with a membership: invitations arrive in K4, until then the superuser
 * writes the rows directly (it bypasses row-level security, never the triggers).
 */
export async function member(
  superuser: pg.Client,
  tenant: string,
  role: StaffRole,
  user?: StaffUser,
): Promise<StaffUser> {
  let account = user;
  if (!account) {
    const email = uniqueEmail(role.toLowerCase());
    const password = passwordFor(role.toLowerCase());
    const salt = newStaffSalt();
    const key = await deriveStaffKey(password, salt, CHEAP_KDF);
    const { rows } = await superuser.query<{ id: string }>(
      `INSERT INTO identity.staff_users
         (email, display_name, password_salt, password_verifier, kdf_log_n, kdf_r, kdf_p)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
      [email, role, salt, verifierOf(key), CHEAP_KDF.logN, CHEAP_KDF.r, CHEAP_KDF.p],
    );
    account = { id: rows[0]!.id, email, password };
  }
  await superuser.query(
    'INSERT INTO identity.memberships (tenant_id, user_id, role) VALUES ($1, $2, $3)',
    [tenant, account.id, role],
  );
  return account;
}

export interface Login {
  readonly token: string;
  readonly sessionId: string;
  readonly userId: string;
  readonly tenantId: string | null;
}

/** Both login steps exactly as the API runs them, on a qr_staff connection. */
export async function login(staff: pg.Client, user: StaffUser): Promise<Login> {
  const challenge = await staff.query<{
    salt: Buffer;
    kdf_log_n: number;
    kdf_r: number;
    kdf_p: number;
  }>('SELECT * FROM identity.login_challenge($1)', [user.email]);
  const c = challenge.rows[0]!;
  const key = await deriveStaffKey(user.password, c.salt, {
    logN: c.kdf_log_n,
    r: c.kdf_r,
    p: c.kdf_p,
  });
  const token = generateStaffToken();
  const { rows } = await staff.query<{
    session_id: string;
    user_id: string;
    tenant_id: string | null;
  }>('SELECT * FROM identity.login_verify($1, $2, $3)', [user.email, key, token]);
  const row = rows[0];
  if (!row) throw new Error('login failed for ' + user.email);
  return { token, sessionId: row.session_id, userId: row.user_id, tenantId: row.tenant_id };
}

/** Runs `fn` in one transaction whose staff context comes from `token` (enter_staff). */
export async function inStaff<T>(
  staff: pg.Client,
  token: string,
  fn: () => Promise<T>,
  correlation: string | null = null,
): Promise<T> {
  await staff.query('BEGIN');
  try {
    await staff.query('SELECT * FROM identity.enter_staff($1, $2)', [token, correlation]);
    const result = await fn();
    await staff.query('COMMIT');
    return result;
  } catch (error) {
    await staff.query('ROLLBACK');
    throw error;
  }
}

/** Selects `tenant` for the session behind `token`. */
export async function select(staff: pg.Client, token: string, tenant: string): Promise<void> {
  const { rows } = await inStaff(staff, token, () =>
    staff.query('SELECT * FROM identity.switch_staff_tenant($1)', [tenant]),
  );
  if (rows.length !== 1) throw new Error('not a member of ' + tenant);
}

/** The SQLSTATE and constraint of a failed statement, or null when it succeeded. */
export async function failure(run: Promise<unknown>) {
  try {
    await run;
    return null;
  } catch (error) {
    const { code, constraint } = error as { code?: string; constraint?: string };
    return { code: code ?? 'unknown', ...(constraint ? { constraint } : {}) };
  }
}

/**
 * The token of the latest due mail to `address`, read the way the worker reads it: claimed as
 * qr_mailer (identity.claim_mail) and reported sent, which erases it from the outbox. Null when
 * nothing is due for the address.
 */
export async function readMail(
  mailer: pg.Client,
  address: string,
  kind?: 'INVITATION' | 'PASSWORD_RESET',
): Promise<string | null> {
  const { rows } = await mailer.query<{ id: string; kind: string; token: string }>(
    'SELECT id::text AS id, kind, token FROM identity.claim_mail(10, $1)',
    [address.trim().toLowerCase()],
  );
  for (const row of rows) await mailer.query('SELECT identity.mail_sent($1::bigint)', [row.id]);
  const wanted = rows.filter((row) => kind === undefined || row.kind === kind);
  return wanted.at(-1)?.token ?? null;
}

/** One brand, branch, area and two points, a product with an option group, one menu. */
export const smallTenant = (name: string): TenantDefinition => ({
  name,
  capabilities: ['PAY_LATER'],
  settings: { payment: { methods: ['PAY_LATER'] } },
  products: [
    {
      id: 'tea',
      name: { tr: 'Çay' },
      taxRateBp: 1000,
      station: 'BAR',
      optionGroups: ['seker'],
    },
  ],
  optionGroups: [
    {
      id: 'seker',
      name: { tr: 'Şeker' },
      min: 0,
      max: 1,
      choices: [{ id: 'az', name: { tr: 'Az' } }],
    },
  ],
  menus: [
    {
      key: 'main',
      name: 'Ana',
      sections: [
        { id: 'icecek', name: { tr: 'İçecek' }, items: [{ productId: 'tea', priceMinor: 5000 }] },
      ],
      choiceOverrides: [{ groupId: 'seker', choiceId: 'az', available: true }],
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
          settings: { ordering: { notes: true } },
          areas: [
            {
              name: 'Salon',
              points: [
                { alias: name + '-1', label: { tr: 'Masa 1' }, kind: 'TABLE' },
                { alias: name + '-2', label: { tr: 'Masa 2' }, kind: 'TABLE' },
              ],
            },
          ],
        },
      ],
    },
  ],
});

/**
 * A round with one line and one selection at the first point of `tenant`, written as the guest
 * API writes it (qr_runtime), so that staff have orders to read.
 */
export async function placeRound(owner: pg.Client, runtimeUrl: string, tenant: WrittenTenant) {
  const point = Object.values(tenant.points)[0]!;
  const t = tenant.tenantId;
  const { visit, guest } = await withTenant(owner, t, async () => {
    const { rows } = await owner.query<{ id: string }>(
      'SELECT id FROM visits WHERE point_id = $1 AND closed_at IS NULL',
      [point.id],
    );
    const guestId = randomUUID();
    await owner.query(
      'INSERT INTO guests (tenant_id, id, visit_id, token_hash) VALUES ($1, $2, $3, $4)',
      [t, guestId, rows[0]!.id, randomUUID().replaceAll('-', '').padEnd(64, '0')],
    );
    return { visit: rows[0]!.id, guest: guestId };
  });
  const runtime = new Client({ connectionString: runtimeUrl });
  await runtime.connect();
  try {
    const id = randomUUID();
    await runtime.query('BEGIN');
    await runtime.query("SELECT set_config('qr.tenant', $1, true)", [t]);
    await runtime.query(
      `INSERT INTO rounds (tenant_id, id, visit_id, guest_id, point_id, menu_id, currency,
         request_key, fingerprint, payment_method, settings_version, settings, state, total_minor, note)
       VALUES ($1, $2, $3, $4, $5, $6, 'TRY', $7, 'f', 'PAY_LATER', $8, '{}', 'AWAITING_STAFF', 5000, '')`,
      [t, id, visit, guest, point.id, tenant.menus.main, randomUUID(), '0'.repeat(32)],
    );
    await runtime.query(
      `INSERT INTO lines (tenant_id, round_id, position, product_id, name, base_minor, unit_minor,
         tax_rate_bp, station, quantity, note)
       VALUES ($1, $2, 0, 'tea', 'Çay', 5000, 5000, 1000, 'BAR', 1, '')`,
      [t, id],
    );
    await runtime.query(
      `INSERT INTO line_selections (tenant_id, round_id, line_position, position, group_id,
         choice_id, group_name, choice_name, price_delta_minor)
       VALUES ($1, $2, 0, 0, 'seker', 'az', 'Şeker', 'Az', 0)`,
      [t, id],
    );
    await runtime.query('COMMIT');
    return id;
  } finally {
    await runtime.end();
  }
}
