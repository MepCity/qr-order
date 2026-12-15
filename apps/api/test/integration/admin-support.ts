import { createHash, randomUUID } from 'node:crypto';
import { createFirstOwner, deriveStaffKey, newStaffSalt, type StaffKdf } from '@qr/database';
import { generateSealingKeyPair } from '@qr/payments';
import { Client } from 'pg';
import { afterAll, beforeAll } from 'vitest';
import { memoryAdminLimiters } from '../../src/admin/admin-limits.js';
import { loadConfig } from '../../src/config.js';
import { useApi, type Api } from './support.js';

const CHEAP_KDF: StaffKdf = { logN: 10, r: 8, p: 1 };
export const PANEL_ORIGIN = 'https://panel.example';
export const STOREFRONT_ORIGIN = 'https://storefront.example';

const adminSealingKeys = generateSealingKeyPair(1);

const configFor = (mail: 'log' | 'disabled', hookBase?: string) =>
  loadConfig({
    ...process.env,
    QR_RATE_LIMIT_FACTOR: '1000',
    QR_PANEL_ORIGIN: PANEL_ORIGIN,
    QR_STAFF_COOKIE_INSECURE: undefined,
    QR_MAIL_MODE: mail,
    ...(process.env.QR_TEST_HOOKS_DATABASE
      ? {
          QR_HOOKS_DATABASE: process.env.QR_TEST_HOOKS_DATABASE,
          QR_PAYMENTS_PUBLIC_KEY: adminSealingKeys.publicKey,
        }
      : {}),
    QR_PAYMENTS_RETURN_BASE: STOREFRONT_ORIGIN,
    QR_PAYMENTS_HOOK_BASE: hookBase,
  });

export interface StaffAccount {
  readonly id: string;
  readonly email: string;
  readonly password: string;
}

export interface AdminCallOptions {
  readonly cookie?: string | undefined;
  readonly body?: unknown;
  readonly headers?: Readonly<Record<string, string>> | undefined;
}

/** Starts an API configured for admin tests plus a superuser connection for test setup/assertions. */
export function useAdminApi(
  options: { readonly mail?: 'log' | 'disabled'; readonly hookBase?: string } = {},
) {
  const adminConfig = configFor(options.mail ?? 'log', options.hookBase);
  const api = useApi({
    config: adminConfig,
    adminLimiters: memoryAdminLimiters({
      ...adminConfig.staff.limits,
      adminPerClient: { capacity: 10_000, perMinute: 10_000 },
      loginPerClient: { capacity: 10_000, perMinute: 10_000 },
      loginPerAccountClient: { capacity: 10_000, perMinute: 10_000 },
      loginPerAccount: { capacity: 10_000, perMinute: 10_000 },
    }),
  });
  const su = new Client({ connectionString: process.env.QR_TEST_SUPERUSER ?? '' });
  beforeAll(async () => {
    await su.connect();
  });
  afterAll(async () => {
    await su.end();
  });
  return { api, su };
}

export async function createOwner(api: Api, tenantId: string): Promise<StaffAccount> {
  const email = `owner-${randomUUID().slice(0, 8)}@example.com`;
  const password = 'owner-pass-' + randomUUID().slice(0, 8);
  const id = await createFirstOwner(api.admin, {
    tenantId,
    email,
    displayName: 'Owner',
    password,
  });
  return { id, email, password };
}

export async function createMember(
  su: Client,
  tenantId: string,
  role: 'OWNER' | 'MANAGER' | 'STAFF',
): Promise<StaffAccount> {
  const email = `${role.toLowerCase()}-${randomUUID().slice(0, 8)}@example.com`;
  const password = 'member-pass-' + randomUUID().slice(0, 8);
  const salt = newStaffSalt();
  const key = await deriveStaffKey(password, salt, CHEAP_KDF);
  const verifier = createHash('sha256').update(key).digest();
  const { rows } = await su.query<{ id: string }>(
    `INSERT INTO identity.staff_users
       (email, display_name, password_salt, password_verifier, kdf_log_n, kdf_r, kdf_p)
     VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
    [email, role, salt, verifier, CHEAP_KDF.logN, CHEAP_KDF.r, CHEAP_KDF.p],
  );
  const account = { id: rows[0]!.id, email, password };
  await addMembership(su, tenantId, account.id, role);
  return account;
}

export async function addMembership(
  su: Client,
  tenantId: string,
  userId: string,
  role: 'OWNER' | 'MANAGER' | 'STAFF',
) {
  await su.query(
    'INSERT INTO identity.memberships (tenant_id, user_id, role) VALUES ($1, $2, $3)',
    [tenantId, userId, role],
  );
}

/** Sends an HTTP request to `/v1/admin/${path}` with panel origin/header by default. */
export async function adminCall(
  api: Api,
  method: string,
  path: string,
  options: AdminCallOptions = {},
) {
  const headers: Record<string, string> = {
    Origin: PANEL_ORIGIN,
    'X-QR-Panel': '1',
    ...(options.body === undefined ? {} : { 'Content-Type': 'application/json' }),
    ...(options.cookie ? { Cookie: '__Host-qr-staff=' + options.cookie } : {}),
    ...options.headers,
  };
  const r = await fetch(api.origin + '/v1/admin/' + path.replace(/^\/+/, ''), {
    method,
    headers,
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
  });
  const text = Buffer.from(await r.arrayBuffer()).toString('utf8');
  const isJson = r.headers.get('content-type')?.includes('application/json') ?? false;
  return {
    status: r.status,
    headers: r.headers,
    text,
    data: text && isJson ? JSON.parse(text) : undefined,
  };
}

export async function loginStaff(
  api: Api,
  account: Pick<StaffAccount, 'email' | 'password'>,
): Promise<{ token: string; status: number; data: unknown }> {
  const r = await adminCall(api, 'POST', 'auth/login', {
    body: { email: account.email, password: account.password },
  });
  const cookie = r.headers.get('set-cookie') ?? '';
  const token = /^__Host-qr-staff=([^;]*)/.exec(cookie)?.[1] ?? '';
  return { token, status: r.status, data: r.data };
}

export interface AuditRow {
  id: string;
  actor_id: string | null;
  session_id: string | null;
  action: string;
  entity: string;
  entity_id: string;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  correlation_id: string | null;
}

export async function auditRows(
  su: Client,
  tenantId: string,
  entity: string,
  entityId: string,
): Promise<AuditRow[]> {
  const { rows } = await su.query<AuditRow>(
    `SELECT id, actor_id, session_id, action, entity, entity_id, before, after, correlation_id
     FROM identity.audit_log
     WHERE tenant_id = $1 AND entity = $2 AND entity_id = $3
     ORDER BY id ASC`,
    [tenantId, entity, entityId],
  );
  return rows;
}

export async function settingsHistoryRows(
  su: Client,
  tenantId: string,
  scopeType: string,
  scopeId: string,
) {
  const { rows } = await su.query<{
    version: number;
    old_document: unknown;
    new_document: unknown;
    actor_id: string | null;
  }>(
    `SELECT version, old_document, new_document, actor_id
     FROM settings_history
     WHERE tenant_id = $1 AND scope_type = $2 AND scope_id = $3
     ORDER BY version ASC`,
    [tenantId, scopeType, scopeId],
  );
  return rows;
}

/** Deterministic snapshot of every K2-managed row of `tenantId` for byte-for-byte equality checks. */
export async function snapshotTenantK2(su: Client, tenantId: string): Promise<string> {
  const tables = [
    ['brands', 'id'],
    ['branches', 'id'],
    ['areas', 'id'],
    ['service_points', 'id'],
    ['qr_links', 'id'],
    ['settings', 'scope_type, scope_id'],
    ['settings_history', 'id'],
  ] as const;
  const out: Record<string, unknown[]> = {};
  for (const [table, orderBy] of tables) {
    const { rows } = await su.query(
      `SELECT * FROM ${table} WHERE tenant_id = $1 ORDER BY ${orderBy}`,
      [tenantId],
    );
    out[table] = rows;
  }
  return JSON.stringify(out);
}

/** Deterministic snapshot of every K2 + K3 managed row of `tenantId` for byte-for-byte checks. */
export async function snapshotTenantMenu(su: Client, tenantId: string): Promise<string> {
  const tables = [
    ['brands', 'id'],
    ['branches', 'id'],
    ['areas', 'id'],
    ['service_points', 'id'],
    ['qr_links', 'id'],
    ['settings', 'scope_type, scope_id'],
    ['settings_history', 'id'],
    ['products', 'id'],
    ['menus', 'id'],
    ['menu_sections', 'menu_id, id'],
    ['menu_items', 'menu_id, product_id'],
    ['menu_bindings', 'scope_type, scope_id'],
    ['option_groups', 'id'],
    ['option_choices', 'group_id, id'],
    ['product_option_groups', 'product_id, group_id'],
    ['menu_choice_overrides', 'menu_id, group_id, choice_id'],
  ] as const;
  const out: Record<string, unknown[]> = {};
  for (const [table, orderBy] of tables) {
    const { rows } = await su.query(
      `SELECT * FROM ${table} WHERE tenant_id = $1 ORDER BY ${orderBy}`,
      [tenantId],
    );
    out[table] = rows;
  }
  return JSON.stringify(out);
}

/**
 * The token of the due mail to `address`, read the way the worker reads it: claimed as qr_mailer
 * (identity.claim_mail) and reported sent, which erases it from the outbox. The API itself never
 * sees a token; tests that need one take it from here. Null when nothing is due.
 */
export async function readMail(
  address: string,
  kind?: 'INVITATION' | 'PASSWORD_RESET',
): Promise<string | null> {
  const mailer = new Client({ connectionString: process.env.QR_MAILER_DATABASE ?? '' });
  await mailer.connect();
  try {
    const { rows } = await mailer.query<{ id: string; kind: string; token: string }>(
      'SELECT id::text AS id, kind, token FROM identity.claim_mail(10, $1)',
      [address.trim().toLowerCase()],
    );
    for (const row of rows) await mailer.query('SELECT identity.mail_sent($1::bigint)', [row.id]);
    return rows.filter((row) => kind === undefined || row.kind === kind).at(-1)?.token ?? null;
  } finally {
    await mailer.end();
  }
}

/** Runs one callback connected as `qr_payments` (for matrix setup of captured payments and UNKNOWN refunds). */
export async function withPaymentsRole<T>(fn: (db: Client) => Promise<T>): Promise<T> {
  const url = process.env.QR_TEST_PAYMENTS_DATABASE ?? '';
  if (!url || new URL(url).username !== 'qr_payments') throw new Error('Use pnpm verify');
  const db = new Client({ connectionString: url });
  await db.connect();
  try {
    return await fn(db);
  } finally {
    await db.end();
  }
}
