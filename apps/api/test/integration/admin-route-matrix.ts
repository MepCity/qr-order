import { randomBytes, randomUUID } from 'node:crypto';
import type { StaffAction } from '@qr/domain';
import type { Client } from 'pg';
import { SAFE_METHODS } from '../../src/admin/admin-http.js';
import { ADMIN_PREFIX, SERVED_ROUTES } from '../../src/http.js';
import {
  addMembership,
  adminCall,
  createMember,
  createOwner,
  loginStaff,
  readMail,
  snapshotTenantMenu,
  withPaymentsRole,
  type StaffAccount,
} from './admin-support.js';
import { fixture, type Api, type Fixture } from './support.js';

/**
 * One descriptor per admin route (every route of SERVED_ROUTES under ADMIN_PREFIX), keyed by
 * `VERB route`: who may call it, how to build a valid request for it, how it behaves across
 * tenants, and the trail a write leaves. admin-security-matrix.test.ts and
 * admin-audit-matrix.test.ts generate their cases from this table and fail when a served admin
 * route has no entry, or an entry names a route that is not served.
 *
 * The truth comes from the code: each service calls requirePermission(context, action) first
 * (staff-errors.ts), and @qr/domain's staff table grants catalog.read to every role,
 * structure.write, settings.write and menu.write to OWNER and MANAGER, staff.manage and
 * audit.read to OWNER only. The identity functions check staff.manage again (staff_manager,
 * 0007_staff_admin.sql). Routes under /auth/ and invitations/join act on the caller's own
 * account or session (identity.staff_context), or take no session at all.
 */

export type Role = 'OWNER' | 'MANAGER' | 'STAFF';
export const ROLES: readonly Role[] = ['OWNER', 'MANAGER', 'STAFF'];
const ALL: readonly Role[] = ROLES;
const OWNER_MANAGER: readonly Role[] = ['OWNER', 'MANAGER'];
const OWNER_ONLY: readonly Role[] = ['OWNER'];

export interface Actor {
  readonly account: StaffAccount;
  readonly cookie: string;
}

/** A tenant whose owner session builds the resources a request needs. */
export interface Tenant {
  readonly api: Api;
  readonly su: Client;
  readonly fx: Fixture;
  readonly owner: Actor;
  /** A second tenant with its own owner, where invitations to join come from. */
  readonly inviter: { readonly fx: Fixture; readonly owner: Actor };
  /** Every id this tenant's builders created: what a list of another tenant must never show. */
  readonly ids: Set<string>;
  /** Every account created for this tenant (its trail is looked up by these). */
  readonly users: Set<string>;
}

export async function makeTenant(api: Api, su: Client): Promise<Tenant> {
  const fx = await fixture(api, { methods: ['ONLINE', 'PAY_LATER', 'ROOM_CHARGE'] });
  const inviterFx = await fixture(api);
  const owner = await loginAs(api, await createOwner(api, fx.tenant));
  const inviterOwner = await loginAs(api, await createOwner(api, inviterFx.tenant));
  const ids = new Set([fx.tenant, fx.branchId, fx.areaId, fx.pointId, fx.menuId, owner.account.id]);
  return {
    api,
    su,
    fx,
    owner,
    inviter: { fx: inviterFx, owner: inviterOwner },
    ids,
    users: new Set([owner.account.id, inviterOwner.account.id]),
  };
}

export async function loginAs(api: Api, account: StaffAccount): Promise<Actor> {
  const { token, status } = await loginStaff(api, account);
  if (status !== 200 || !token) throw new Error(`login of ${account.email} failed: ${status}`);
  return { account, cookie: token };
}

/** A new member of `t` with `role`, signed in. */
export async function memberOf(t: Tenant, role: Role): Promise<Actor> {
  const account = await createMember(t.su, t.fx.tenant, role);
  t.users.add(account.id);
  t.ids.add(account.id);
  return loginAs(t.api, account);
}

/** An account that is a member of two tenants: its session has no tenant selected. */
export async function memberOfTwo(t: Tenant): Promise<Actor> {
  const account = await createMember(t.su, t.fx.tenant, 'OWNER');
  await addMembership(t.su, t.inviter.fx.tenant, account.id, 'OWNER');
  t.users.add(account.id);
  return loginAs(t.api, account);
}

export interface Prepared {
  /** Relative to ADMIN_PREFIX. */
  readonly path: string;
  readonly body?: unknown;
  readonly headers?: Readonly<Record<string, string>>;
  /** Raw secrets the request carries or creates: never in any trail. */
  readonly secrets?: readonly string[];
  /** Ids the trail expectations need. */
  readonly refs?: Readonly<Record<string, string>>;
}

/** Who may call a route. */
export type Access =
  /** No session at all (the route is under /auth/ and takes credentials or a token). */
  | { readonly kind: 'anonymous'; readonly reason: string }
  /** Any signed-in account, whatever its role or selected tenant: it acts on itself only. */
  | { readonly kind: 'session'; readonly reason: string }
  /** A selected tenant and a role that may perform `action` there. */
  | { readonly kind: 'tenant'; readonly action: StaffAction; readonly roles: readonly Role[] };

/** What tenant A's session gets for a request built in tenant B. */
export type CrossTenant =
  /** The uniform refusal: 404 NOT_FOUND, tenant B unchanged. */
  | { readonly kind: 'refused' }
  /** A list: 200, and nothing of tenant B in it. */
  | { readonly kind: 'list' }
  /**
   * Names no resource: it acts in the caller's own tenant (tenant B unchanged). `status`, when the
   * caller's own state answers otherwise than `ok` (with the reason why).
   */
  | {
      readonly kind: 'own-tenant';
      readonly reason: string;
      readonly status?: { readonly code: number; readonly reason: string };
    }
  /** Not tenant-bound: nothing to send across. */
  | { readonly kind: 'not-tenant-bound'; readonly reason: string };

export type AuditAction = 'INSERT' | 'UPDATE' | 'DELETE';

export interface ExpectedAudit {
  readonly tenant: string;
  readonly entity: string;
  readonly entityId: string;
  readonly action: AuditAction;
}

export interface ExpectedAuthEvent {
  readonly kind: string;
  readonly userId: string;
  readonly tenantId: string | null;
}

export interface TrailContext {
  readonly t: Tenant;
  /** The caller; undefined for anonymous routes. */
  readonly actor: Actor | undefined;
  readonly prepared: Prepared;
  readonly response: { readonly status: number; readonly data: unknown };
}

/** The trail a write leaves: audit_log rows, auth_events rows, or a reason for neither. */
export interface Trail {
  readonly audit?: (
    c: TrailContext,
  ) => Promise<readonly ExpectedAudit[]> | readonly ExpectedAudit[];
  readonly authEvents?: (
    c: TrailContext,
  ) => Promise<readonly ExpectedAuthEvent[]> | readonly ExpectedAuthEvent[];
  /** Required when the route leaves neither. */
  readonly none?: string;
}

export interface RouteCase {
  readonly access: Access;
  readonly crossTenant: CrossTenant;
  /** The status of a request the caller may make. */
  readonly ok: number;
  /** What a request without a session gets, when not 401 SESSION_REQUIRED. */
  readonly noSession?: { readonly status: number; readonly reason: string };
  /**
   * Builds, in `t` (through its owner session), whatever the request needs and returns it. `actor`
   * is the caller: session routes act on the caller's own account.
   */
  readonly prepare: (t: Tenant, actor: Actor | undefined) => Promise<Prepared>;
  /** Required for every route whose verb changes state. */
  readonly trail?: Trail;
  /** True for Server-Sent Events routes that keep the HTTP response open on 200. */
  readonly streaming?: true;
}

// -----------------------------------------------------------------------------------------------
// Builders: each makes fresh resources through the owner session of `t`.

const tag = (prefix: string) => `${prefix}-${randomUUID().slice(0, 8)}`;
const ifMatch = (version: number) => ({ 'If-Match': `"${version}"` });
/** If-Match and a fresh Idempotency-Key (mandatory on refund requests). */
const refundHeaders = (version: number) => ({
  ...ifMatch(version),
  'Idempotency-Key': randomUUID(),
});
const fresh = () => `${tag('m')}@example.com`;
const strongPassword = () => 'Np-' + randomUUID();

function stringField(data: unknown, field: string): string {
  if (data !== null && typeof data === 'object' && field in data) {
    const value = (data as Record<string, unknown>)[field];
    if (typeof value === 'string') return value;
  }
  throw new Error(`response has no string ${field}: ${JSON.stringify(data)}`);
}

/** An owner call that must succeed; records the created id. */
async function own(
  t: Tenant,
  method: string,
  path: string,
  body?: unknown,
  headers?: Record<string, string>,
) {
  const r = await adminCall(t.api, method, path, { cookie: t.owner.cookie, body, headers });
  if (r.status >= 300) throw new Error(`setup ${method} ${path}: ${r.status} ${r.text}`);
  const id: unknown = r.data?.id;
  if (typeof id === 'string') t.ids.add(id);
  return r;
}

async function brand(t: Tenant) {
  return stringField((await own(t, 'POST', 'brands', { name: tag('Brand') })).data, 'id');
}
async function branch(t: Tenant) {
  const brandId = await brand(t);
  const body = {
    brandId,
    name: tag('Branch'),
    currency: 'TRY',
    timeZone: 'Europe/Istanbul',
    locales: ['tr'],
    defaultLocale: 'tr',
  };
  return stringField((await own(t, 'POST', 'branches', body)).data, 'id');
}
async function area(t: Tenant) {
  const branchId = await branch(t);
  const areaId = stringField(
    (await own(t, 'POST', 'areas', { branchId, name: tag('Area') })).data,
    'id',
  );
  return { branchId, areaId };
}
async function point(t: Tenant) {
  const { branchId, areaId } = await area(t);
  const body = { branchId, areaId, kind: 'TABLE', label: { tr: tag('P') } };
  return {
    branchId,
    areaId,
    pointId: stringField((await own(t, 'POST', 'points', body)).data, 'id'),
  };
}
async function qrLink(t: Tenant) {
  const { pointId } = await point(t);
  const created = (await own(t, 'POST', `points/${pointId}/qr-links`)).data;
  return { pointId, linkId: stringField(created, 'id'), token: stringField(created, 'token') };
}
async function product(t: Tenant) {
  const id = tag('prod');
  await own(t, 'POST', 'products', { id, name: { tr: id }, taxRateBp: 1000, station: 'BAR' });
  return id;
}
async function group(t: Tenant) {
  const id = tag('grp');
  await own(t, 'POST', 'option-groups', { id, name: { tr: id }, min: 0, max: 1 });
  return id;
}
async function choice(t: Tenant, groupId?: string) {
  const g = groupId ?? (await group(t));
  const id = tag('ch');
  await own(t, 'POST', `option-groups/${g}/choices`, { id, name: { tr: id } });
  return { groupId: g, choiceId: id };
}
async function menu(t: Tenant) {
  return stringField((await own(t, 'POST', 'menus', { name: tag('Menu') })).data, 'id');
}
async function section(t: Tenant, menuId?: string) {
  const m = menuId ?? (await menu(t));
  const id = tag('sec');
  await own(t, 'POST', `menus/${m}/sections`, { id, name: { tr: id } });
  return { menuId: m, sectionId: id };
}
async function item(t: Tenant, at?: { menuId: string; sectionId: string }) {
  const { menuId, sectionId } = at ?? (await section(t));
  const productId = await product(t);
  await own(t, 'POST', `menus/${menuId}/sections/${sectionId}/items`, {
    productId,
    priceMinor: 12000,
  });
  return { menuId, sectionId, productId };
}
async function override(t: Tenant) {
  const { menuId } = await item(t);
  const { groupId, choiceId } = await choice(t);
  await own(
    t,
    'PUT',
    `menus/${menuId}/choice-overrides/${groupId}/${choiceId}`,
    { available: false },
    ifMatch(0),
  );
  return { menuId, groupId, choiceId };
}
/** A branch bound to a menu that has an item (a menu must be ready to be bound). */
async function binding(t: Tenant) {
  const branchId = await branch(t);
  const { menuId } = await item(t);
  await own(t, 'PUT', `menu-bindings/branch/${branchId}`, { menuId }, ifMatch(0));
  return { branchId, menuId };
}
/** Archives what `path` names (version 1) and returns the version after. */
async function archived(t: Tenant, path: string) {
  await own(t, 'POST', `${path}/archive`, undefined, ifMatch(1));
  return 2;
}
async function invitation(t: Tenant) {
  const email = fresh();
  const created = await own(t, 'POST', 'invitations', { email, role: 'STAFF' });
  return { id: stringField(created.data, 'id'), email };
}
/** An invitation token as its addressee reads it from the mail. */
async function invitationToken(t: Tenant, email: string, from: Actor = t.owner) {
  const r = await adminCall(t.api, 'POST', 'invitations', {
    cookie: from.cookie,
    body: { email, role: 'STAFF' },
  });
  if (r.status !== 201) throw new Error(`invitation to ${email}: ${r.status} ${r.text}`);
  const token = await readMail(email, 'INVITATION');
  if (!token) throw new Error('no invitation mail for ' + email);
  return { token, invitationId: stringField(r.data, 'id') };
}

/** A member of `t` the owner may change: a fresh STAFF account. */
async function target(t: Tenant) {
  const account = await createMember(t.su, t.fx.tenant, 'STAFF');
  t.users.add(account.id);
  t.ids.add(account.id);
  return account.id;
}

async function freshStation(t: Tenant) {
  const branchId = await branch(t);
  const res = await own(t, 'POST', `branches/${branchId}/stations`, {
    name: tag('Station'),
    position: 1,
  });
  return { branchId, stationId: stringField(res.data, 'id') };
}

async function freshRoute(t: Tenant) {
  const { branchId, stationId } = await freshStation(t);
  const key = 'BAR';
  const res = await own(t, 'PUT', `branches/${branchId}/station-routes`, {
    routingKey: key,
    stationId,
  });
  return { branchId, stationId, routingKey: key, routeId: stringField(res.data, 'id') };
}

async function freshStockOut(t: Tenant) {
  const branchId = await branch(t);
  const productId = await product(t);
  await own(t, 'PUT', `branches/${branchId}/stock-outs/${productId}`, {});
  return { branchId, productId };
}

async function freshStaffVisit(t: Tenant) {
  const { branchId, pointId } = await point(t);
  const visit = await own(t, 'POST', `points/${pointId}/visits`, { mode: 'STAFF' });
  return { branchId, pointId, visitId: stringField(visit.data, 'id') };
}

async function freshGuestOrder(
  t: Tenant,
  opts: {
    payment?: 'PAY_LATER' | 'ONLINE' | 'ROOM_CHARGE';
    staffApproval?: boolean;
    lines?: number;
  } = {},
) {
  const payment = opts.payment ?? 'PAY_LATER';
  const createdPoint = await own(t, 'POST', 'points', {
    branchId: t.fx.branchId,
    areaId: t.fx.areaId,
    kind: 'TABLE',
    label: { tr: tag('Op') },
  });
  const pointId = stringField(createdPoint.data, 'id');
  await own(
    t,
    'PUT',
    `settings/point/${pointId}`,
    {
      visit: { mode: 'AUTO', idleMinutes: 60 },
      ordering: { staffApproval: opts.staffApproval ?? false },
      // Guest calls (freshGuestCall) need it; it changes nothing for orders.
      service: { callWaiter: true },
    },
    ifMatch(0),
  );
  const qr = (await own(t, 'POST', `points/${pointId}/qr-links`)).data;
  const qrToken = stringField(qr, 'token');
  const menuRes = await fetch(`${t.api.origin}/v1/q/${qrToken}/menu`);
  const menuData = (await menuRes.json()) as {
    currency: string;
    settings: { version: string };
  };
  const sessRes = await fetch(`${t.api.origin}/v1/q/${qrToken}/sessions`, { method: 'POST' });
  const sessData = (await sessRes.json()) as { token: string };
  const lineCount = opts.lines ?? 1;
  const items = Array.from({ length: lineCount }, () => ({
    productId: 'iced-latte',
    expectedUnitMinor: 18000,
    quantity: 1,
  }));
  const orderRes = await fetch(`${t.api.origin}/v1/q/${qrToken}/orders`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Bearer ' + sessData.token,
      'Idempotency-Key': randomUUID(),
    },
    body: JSON.stringify({
      payment,
      policyVersion: menuData.settings.version,
      currency: menuData.currency,
      items,
    }),
  });
  const orderData = (await orderRes.json()) as { id: string; totalMinor: number };
  if (orderRes.status !== 201) throw new Error(`guest order setup failed: ${orderRes.status}`);
  t.ids.add(orderData.id);
  const { rows: ticketRows } = await t.su.query<{ id: string }>(
    'SELECT id FROM tickets WHERE round_id = $1 ORDER BY created_at LIMIT 1',
    [orderData.id],
  );
  const ticketId = ticketRows[0]?.id;
  if (ticketId) t.ids.add(ticketId);
  return {
    branchId: t.fx.branchId,
    pointId,
    qrToken,
    guestToken: sessData.token,
    roundId: orderData.id,
    totalMinor: orderData.totalMinor,
    ticketId,
  };
}

async function freshGuestCall(t: Tenant) {
  const { qrToken, guestToken, branchId } = await freshGuestOrder(t, { staffApproval: true });
  const callRes = await fetch(`${t.api.origin}/v1/q/${qrToken}/calls`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Bearer ' + guestToken,
    },
    body: JSON.stringify({ kind: 'WAITER' }),
  });
  const callData = (await callRes.json()) as { id: string };
  if (callRes.status !== 200) throw new Error(`guest call setup failed: ${callRes.status}`);
  t.ids.add(callData.id);
  return { branchId, callId: callData.id };
}

function fakeSimulatorCredential() {
  const merchantId = 'sim_' + randomBytes(8).toString('hex');
  const secret = randomBytes(32).toString('base64url');
  return { merchantId, secret };
}

async function ensureActivePaymentAccount(t: Tenant) {
  const current = await own(t, 'GET', 'payment-account');
  const existing = current.data?.account as { id: string; version: number } | null;
  if (existing) return { accountId: existing.id, version: existing.version };
  const cred = fakeSimulatorCredential();
  const created = await own(t, 'PUT', 'payment-account', {
    provider: 'SIMULATOR',
    mode: 'TEST',
    credential: cred,
  });
  const id = stringField(created.data, 'id');
  return { accountId: id, version: created.data.version as number };
}

async function freshCapturedPayment(t: Tenant, opts: { voidAfterCapture?: boolean } = {}) {
  await ensureActivePaymentAccount(t);
  const { branchId, pointId, qrToken, guestToken, roundId, totalMinor, ticketId } =
    await freshGuestOrder(t, { payment: 'PAY_LATER', staffApproval: false });
  await own(
    t,
    'PUT',
    `settings/point/${pointId}`,
    {
      visit: { mode: 'AUTO', idleMinutes: 60 },
      ordering: { staffApproval: false },
      payment: { online: true },
      service: { callWaiter: true },
    },
    ifMatch(1),
  );
  const payRes = await fetch(`${t.api.origin}/v1/q/${qrToken}/payments`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Bearer ' + guestToken,
      'Idempotency-Key': randomUUID(),
    },
    body: JSON.stringify({ scope: 'OWN' }),
  });
  const payData = (await payRes.json()) as { id: string; version: number };
  if (payRes.status !== 201) throw new Error(`guest payment setup failed: ${payRes.status}`);
  t.ids.add(payData.id);
  await withPaymentsRole(async (db) => {
    await db.query("SELECT ledger.record_outcome($1::uuid, 'CAPTURED', $2::bigint, 'TRY', $3)", [
      payData.id,
      String(totalMinor),
      'sim_ref_' + randomUUID().slice(0, 12),
    ]);
  });
  if (opts.voidAfterCapture && ticketId) {
    await own(
      t,
      'POST',
      `tickets/${ticketId}/items/1/void`,
      { reason: 'Matrix void for refund' },
      ifMatch(1),
    );
  }
  const detail = await own(t, 'GET', `payments/${payData.id}`);
  const { rows: roundRows } = await t.su.query<{ version: number }>(
    'SELECT version FROM rounds WHERE id = $1',
    [roundId],
  );
  return {
    branchId,
    roundId,
    roundVersion: roundRows[0]!.version,
    paymentId: payData.id,
    paymentVersion: detail.data.version as number,
    amountMinor: totalMinor,
  };
}

async function freshUnknownRefund(t: Tenant) {
  const { paymentId, paymentVersion, amountMinor } = await freshCapturedPayment(t, {
    voidAfterCapture: true,
  });
  const created = await own(
    t,
    'POST',
    `payments/${paymentId}/refunds`,
    { amountMinor, reason: 'Matrix unknown refund' },
    refundHeaders(paymentVersion),
  );
  const refundId = stringField(created.data, 'id');
  // The service's claim takes work of every tenant; here it would also move the refunds other
  // tests, running in parallel on this database, are watching. This one refund is put in the
  // state a claim leaves it in instead, and its outcome is recorded through the contract.
  const { rows: claimed } = await t.su.query<{ claim_token: string }>(
    `UPDATE ledger.refunds
     SET state = 'SENDING', sent_at = now(), claimed_until = now() + interval '60 seconds',
         claim_token = gen_random_uuid(), attempts = attempts + 1
     WHERE id = $1 AND state = 'REQUESTED' RETURNING claim_token`,
    [refundId],
  );
  if (!claimed[0]) throw new Error('the refund was not waiting to be sent');
  const version = await withPaymentsRole(async (db) => {
    const completed = await db.query<{ r: { version: number } }>(
      "SELECT ledger.complete_refund($1::uuid, 'UNKNOWN', NULL, $2::uuid) AS r",
      [refundId, claimed[0]!.claim_token],
    );
    return completed.rows[0]!.r.version;
  });
  return { refundId, version };
}

const requireActor = (actor: Actor | undefined): Actor => {
  if (!actor) throw new Error('this route needs a caller');
  return actor;
};

// -----------------------------------------------------------------------------------------------
// Trail helpers.

const row =
  (entity: string, action: AuditAction, id: (c: TrailContext) => string) =>
  (c: TrailContext): readonly ExpectedAudit[] => [
    { tenant: c.t.fx.tenant, entity, entityId: id(c), action },
  ];
const created = (entity: string) =>
  row(entity, 'INSERT', (c) => stringField(c.response.data, 'id'));
const ref = (name: string) => (c: TrailContext) => {
  const value = c.prepared.refs?.[name];
  if (value === undefined) throw new Error('prepared request has no ref ' + name);
  return value;
};
const refs =
  (...names: string[]) =>
  (c: TrailContext) =>
    names.map((n) => ref(n)(c)).join(':');
const event =
  (kind: string, tenant: 'tenant' | 'none' = 'tenant') =>
  (c: TrailContext): readonly ExpectedAuthEvent[] => [
    {
      kind,
      userId: requireActor(c.actor).account.id,
      tenantId: tenant === 'tenant' ? c.t.fx.tenant : null,
    },
  ];

// -----------------------------------------------------------------------------------------------
// Shared shapes of the K2/K3 resources.

const listRoute = (action: StaffAction, path: string): RouteCase => ({
  access: { kind: 'tenant', action, roles: action === 'catalog.read' ? ALL : OWNER_ONLY },
  crossTenant: { kind: 'list' },
  ok: 200,
  prepare: () => Promise.resolve({ path }),
});

const readRoute = (prepare: RouteCase['prepare']): RouteCase => ({
  access: { kind: 'tenant', action: 'catalog.read', roles: ALL },
  crossTenant: { kind: 'refused' },
  ok: 200,
  prepare,
});

const writeRoute = (
  action: StaffAction,
  ok: number,
  prepare: RouteCase['prepare'],
  trail: Trail,
  crossTenant: CrossTenant = { kind: 'refused' },
): RouteCase => ({
  access: { kind: 'tenant', action, roles: OWNER_MANAGER },
  crossTenant,
  ok,
  prepare,
  trail,
});

/** GET/PATCH/archive/restore of a top-level resource whose builder returns its id. */
function topLevel(
  base: string,
  entity: string,
  action: StaffAction,
  build: (t: Tenant) => Promise<string>,
  patch: unknown,
): Record<string, RouteCase> {
  const update = { audit: row(entity, 'UPDATE', ref('id')) };
  return {
    [`GET /v1/admin/${base}/:id`]: readRoute(async (t) => ({ path: `${base}/${await build(t)}` })),
    [`PATCH /v1/admin/${base}/:id`]: writeRoute(
      action,
      200,
      async (t) => {
        const id = await build(t);
        return { path: `${base}/${id}`, body: patch, headers: ifMatch(1), refs: { id } };
      },
      update,
    ),
    [`POST /v1/admin/${base}/:id/archive`]: writeRoute(
      action,
      200,
      async (t) => {
        const id = await build(t);
        return { path: `${base}/${id}/archive`, headers: ifMatch(1), refs: { id } };
      },
      update,
    ),
    [`POST /v1/admin/${base}/:id/restore`]: writeRoute(
      action,
      200,
      async (t) => {
        const id = await build(t);
        const version = await archived(t, `${base}/${id}`);
        return { path: `${base}/${id}/restore`, headers: ifMatch(version), refs: { id } };
      },
      update,
    ),
  };
}

/** GET/PATCH/archive/restore of a child: `build` returns the path of one and its audit key. */
function child(
  base: string,
  entity: string,
  build: (t: Tenant) => Promise<{ path: string; key: string }>,
  patch: unknown,
): Record<string, RouteCase> {
  const update = { audit: row(entity, 'UPDATE', ref('key')) };
  return {
    [`GET /v1/admin/${base}`]: readRoute(async (t) => ({ path: (await build(t)).path })),
    [`PATCH /v1/admin/${base}`]: writeRoute(
      'menu.write',
      200,
      async (t) => {
        const { path, key } = await build(t);
        return { path, body: patch, headers: ifMatch(1), refs: { key } };
      },
      update,
    ),
    [`POST /v1/admin/${base}/archive`]: writeRoute(
      'menu.write',
      200,
      async (t) => {
        const { path, key } = await build(t);
        return { path: `${path}/archive`, headers: ifMatch(1), refs: { key } };
      },
      update,
    ),
    [`POST /v1/admin/${base}/restore`]: writeRoute(
      'menu.write',
      200,
      async (t) => {
        const { path, key } = await build(t);
        const version = await archived(t, path);
        return { path: `${path}/restore`, headers: ifMatch(version), refs: { key } };
      },
      update,
    ),
  };
}

// -----------------------------------------------------------------------------------------------
// The table.

const ownAccount = 'acts on the caller’s own account or session only (identity.staff_context)';

export const ADMIN_ROUTE_CASES: Readonly<Record<string, RouteCase>> = {
  // ---- Authentication: no tenant permission involved.
  'POST /v1/admin/auth/login': {
    access: { kind: 'anonymous', reason: 'takes credentials; opens the session' },
    crossTenant: { kind: 'not-tenant-bound', reason: 'no session; the account decides the tenant' },
    ok: 200,
    prepare: async (t) => {
      const account = await createMember(t.su, t.fx.tenant, 'STAFF');
      t.users.add(account.id);
      return {
        path: 'auth/login',
        body: { email: account.email, password: account.password },
        secrets: [account.password],
        refs: { user: account.id },
      };
    },
    trail: {
      audit: () => [],
      authEvents: (c) => [{ kind: 'LOGIN_OK', userId: ref('user')(c), tenantId: c.t.fx.tenant }],
    },
  },
  'POST /v1/admin/auth/logout': {
    access: { kind: 'session', reason: ownAccount },
    crossTenant: { kind: 'not-tenant-bound', reason: 'ends the caller’s own session' },
    ok: 204,
    noSession: { status: 204, reason: 'clears the cookie whatever the session’s state' },
    prepare: () => Promise.resolve({ path: 'auth/logout' }),
    trail: { audit: () => [], authEvents: event('LOGOUT') },
  },
  'GET /v1/admin/auth/me': {
    access: { kind: 'session', reason: ownAccount },
    crossTenant: { kind: 'not-tenant-bound', reason: 'describes the caller only' },
    ok: 200,
    prepare: () => Promise.resolve({ path: 'auth/me' }),
  },
  'POST /v1/admin/auth/tenant': {
    access: { kind: 'session', reason: ownAccount },
    // Selecting a tenant the caller is no member of looks like one that does not exist.
    crossTenant: { kind: 'refused' },
    ok: 200,
    prepare: (t) => Promise.resolve({ path: 'auth/tenant', body: { tenantId: t.fx.tenant } }),
    trail: { audit: () => [], authEvents: event('TENANT_SWITCHED') },
  },
  'GET /v1/admin/auth/sessions': {
    access: { kind: 'session', reason: ownAccount },
    crossTenant: { kind: 'not-tenant-bound', reason: 'lists the caller’s own sessions' },
    ok: 200,
    prepare: () => Promise.resolve({ path: 'auth/sessions' }),
  },
  'DELETE /v1/admin/auth/sessions': {
    access: { kind: 'session', reason: ownAccount },
    crossTenant: { kind: 'not-tenant-bound', reason: 'ends the caller’s own other sessions' },
    ok: 200,
    prepare: () => Promise.resolve({ path: 'auth/sessions' }),
    trail: { audit: () => [], authEvents: event('SESSIONS_REVOKED') },
  },
  'DELETE /v1/admin/auth/sessions/:id': {
    access: { kind: 'session', reason: ownAccount },
    // Another account's session is not the caller's: 404, and it stays live.
    crossTenant: { kind: 'refused' },
    ok: 204,
    prepare: async (t, actor) => {
      const caller = actor ?? t.owner;
      await loginAs(t.api, caller.account);
      const r = await adminCall(t.api, 'GET', 'auth/sessions', { cookie: caller.cookie });
      const sessions = r.data as { id: string; current: boolean }[];
      const other = sessions.find((s) => !s.current);
      if (!other) throw new Error('no second session');
      return { path: `auth/sessions/${other.id}`, refs: { session: other.id } };
    },
    trail: { audit: () => [], authEvents: event('SESSION_REVOKED') },
  },
  'POST /v1/admin/auth/password': {
    access: { kind: 'session', reason: ownAccount },
    crossTenant: { kind: 'not-tenant-bound', reason: 'changes the caller’s own password' },
    ok: 204,
    prepare: (_t, actor) => {
      const caller = requireActor(actor);
      const newPassword = strongPassword();
      return Promise.resolve({
        path: 'auth/password',
        body: { currentPassword: caller.account.password, newPassword },
        secrets: [caller.account.password, newPassword],
      });
    },
    trail: { audit: () => [], authEvents: event('PASSWORD_CHANGED') },
  },
  'POST /v1/admin/auth/invitations/inspect': {
    access: { kind: 'anonymous', reason: 'the invitation token is the credential' },
    crossTenant: { kind: 'not-tenant-bound', reason: 'no session; the token names the tenant' },
    ok: 200,
    prepare: async (t) => {
      const { token } = await invitationToken(t, fresh());
      return { path: 'auth/invitations/inspect', body: { token }, secrets: [token] };
    },
    trail: { none: 'reads what the token stands for; writes nothing' },
  },
  'POST /v1/admin/auth/invitations/accept': {
    access: { kind: 'anonymous', reason: 'the invitation token is the credential' },
    crossTenant: { kind: 'not-tenant-bound', reason: 'no session; the token names the tenant' },
    ok: 200,
    prepare: async (t) => {
      const email = fresh();
      const { token, invitationId } = await invitationToken(t, email);
      const password = strongPassword();
      return {
        path: 'auth/invitations/accept',
        body: { token, password, displayName: 'Yeni' },
        secrets: [token, password],
        refs: { email, invitation: invitationId },
      };
    },
    trail: {
      audit: async (c) => [
        {
          tenant: c.t.fx.tenant,
          entity: 'memberships',
          entityId: await accountOf(c.t, ref('email')(c)),
          action: 'INSERT',
        },
        {
          tenant: c.t.fx.tenant,
          entity: 'invitations',
          entityId: ref('invitation')(c),
          action: 'UPDATE',
        },
      ],
      authEvents: async (c) => {
        const userId = await accountOf(c.t, ref('email')(c));
        return [
          { kind: 'USER_CREATED', userId, tenantId: c.t.fx.tenant },
          { kind: 'INVITATION_ACCEPTED', userId, tenantId: c.t.fx.tenant },
        ];
      },
    },
  },
  'POST /v1/admin/auth/password-reset/request': {
    access: { kind: 'anonymous', reason: 'the address is all it takes; the answer never differs' },
    crossTenant: { kind: 'not-tenant-bound', reason: 'accounts are platform-wide' },
    ok: 202,
    prepare: async (t) => {
      const account = await createMember(t.su, t.fx.tenant, 'STAFF');
      t.users.add(account.id);
      return {
        path: 'auth/password-reset/request',
        body: { email: account.email },
        refs: { user: account.id },
      };
    },
    trail: {
      audit: () => [],
      authEvents: (c) => [
        { kind: 'PASSWORD_RESET_REQUESTED', userId: ref('user')(c), tenantId: null },
      ],
    },
  },
  'POST /v1/admin/auth/password-reset/confirm': {
    access: { kind: 'anonymous', reason: 'the reset token is the credential' },
    crossTenant: { kind: 'not-tenant-bound', reason: 'accounts are platform-wide' },
    ok: 204,
    prepare: async (t) => {
      const account = await createMember(t.su, t.fx.tenant, 'STAFF');
      t.users.add(account.id);
      const asked = await adminCall(t.api, 'POST', 'auth/password-reset/request', {
        body: { email: account.email },
      });
      if (asked.status !== 202) throw new Error('reset request: ' + asked.status);
      const token = await readMail(account.email, 'PASSWORD_RESET');
      if (!token) throw new Error('no reset mail');
      const newPassword = strongPassword();
      return {
        path: 'auth/password-reset/confirm',
        body: { token, newPassword },
        secrets: [token, newPassword, account.password],
        refs: { user: account.id },
      };
    },
    trail: {
      audit: () => [],
      authEvents: (c) => [{ kind: 'PASSWORD_RESET', userId: ref('user')(c), tenantId: null }],
    },
  },

  // ---- Staff and invitations (K4): staff.manage, OWNER only; joining is the caller's own act.
  'GET /v1/admin/staff': listRoute('staff.manage', 'staff'),
  'GET /v1/admin/staff/:id': {
    access: { kind: 'tenant', action: 'staff.manage', roles: OWNER_ONLY },
    crossTenant: { kind: 'refused' },
    ok: 200,
    prepare: async (t) => ({ path: `staff/${await target(t)}` }),
  },
  'PATCH /v1/admin/staff/:id': {
    access: { kind: 'tenant', action: 'staff.manage', roles: OWNER_ONLY },
    crossTenant: { kind: 'refused' },
    ok: 200,
    prepare: async (t) => {
      const id = await target(t);
      return { path: `staff/${id}`, body: { role: 'MANAGER' }, headers: ifMatch(1), refs: { id } };
    },
    trail: { audit: row('memberships', 'UPDATE', ref('id')) },
  },
  'POST /v1/admin/staff/:id/revoke': {
    access: { kind: 'tenant', action: 'staff.manage', roles: OWNER_ONLY },
    crossTenant: { kind: 'refused' },
    ok: 204,
    prepare: async (t) => {
      const id = await target(t);
      return { path: `staff/${id}/revoke`, headers: ifMatch(1), refs: { id } };
    },
    trail: { audit: row('memberships', 'UPDATE', ref('id')) },
  },
  'GET /v1/admin/invitations': listRoute('staff.manage', 'invitations'),
  'POST /v1/admin/invitations': {
    access: { kind: 'tenant', action: 'staff.manage', roles: OWNER_ONLY },
    crossTenant: {
      kind: 'own-tenant',
      reason: 'names an address only; invites to the caller’s tenant',
    },
    ok: 201,
    prepare: () =>
      Promise.resolve({
        path: 'invitations',
        body: { email: fresh(), role: 'STAFF' },
        headers: { 'Idempotency-Key': randomUUID() },
      }),
    trail: { audit: created('invitations') },
  },
  'POST /v1/admin/invitations/join': {
    access: {
      kind: 'session',
      reason: 'any signed-in account joins with an invitation addressed to itself',
    },
    crossTenant: {
      kind: 'not-tenant-bound',
      reason:
        'the token names the tenant and is taken only by the account it is addressed to (admin-staff.test.ts)',
    },
    ok: 200,
    prepare: async (t, actor) => {
      const caller = requireActor(actor);
      const { token, invitationId } = await invitationToken(
        t,
        caller.account.email,
        t.inviter.owner,
      );
      return {
        path: 'invitations/join',
        body: { token },
        secrets: [token],
        refs: { invitation: invitationId },
      };
    },
    trail: {
      audit: (c) => [
        {
          tenant: c.t.inviter.fx.tenant,
          entity: 'memberships',
          entityId: requireActor(c.actor).account.id,
          action: 'INSERT',
        },
        {
          tenant: c.t.inviter.fx.tenant,
          entity: 'invitations',
          entityId: ref('invitation')(c),
          action: 'UPDATE',
        },
      ],
      authEvents: (c) => [
        {
          kind: 'INVITATION_ACCEPTED',
          userId: requireActor(c.actor).account.id,
          tenantId: c.t.inviter.fx.tenant,
        },
      ],
    },
  },
  'POST /v1/admin/invitations/:id/revoke': {
    access: { kind: 'tenant', action: 'staff.manage', roles: OWNER_ONLY },
    crossTenant: { kind: 'refused' },
    ok: 204,
    prepare: async (t) => {
      const { id } = await invitation(t);
      return { path: `invitations/${id}/revoke`, refs: { id } };
    },
    trail: { audit: row('invitations', 'UPDATE', ref('id')) },
  },

  // ---- Structure (K2): catalog.read, structure.write, settings.write.
  'GET /v1/admin/brands': listRoute('catalog.read', 'brands'),
  'POST /v1/admin/brands': writeRoute(
    'structure.write',
    201,
    () => Promise.resolve({ path: 'brands', body: { name: tag('Brand') } }),
    { audit: created('brands') },
    { kind: 'own-tenant', reason: 'names no other resource; creates in the caller’s tenant' },
  ),
  ...topLevel('brands', 'brands', 'structure.write', brand, { name: 'Renamed' }),
  'GET /v1/admin/branches': listRoute('catalog.read', 'branches'),
  'POST /v1/admin/branches': writeRoute(
    'structure.write',
    201,
    async (t) => ({
      path: 'branches',
      body: {
        brandId: await brand(t),
        name: tag('Branch'),
        currency: 'TRY',
        timeZone: 'Europe/Istanbul',
        locales: ['tr'],
        defaultLocale: 'tr',
      },
    }),
    {
      // A branch comes with its default station and route (default_station, 0009_operations.sql),
      // written in the same transaction and recorded like any other change.
      audit: async (c) => {
        const branchId = stringField(c.response.data, 'id');
        const station = await defaultStationOf(c.t, branchId);
        return [
          { tenant: c.t.fx.tenant, entity: 'branches', entityId: branchId, action: 'INSERT' },
          { tenant: c.t.fx.tenant, entity: 'stations', entityId: station.id, action: 'INSERT' },
          {
            tenant: c.t.fx.tenant,
            entity: 'station_routes',
            entityId: station.routeId,
            action: 'INSERT',
          },
        ];
      },
    },
  ),
  ...topLevel('branches', 'branches', 'structure.write', branch, { name: 'Renamed' }),
  'GET /v1/admin/areas': listRoute('catalog.read', 'areas'),
  'POST /v1/admin/areas': writeRoute(
    'structure.write',
    201,
    async (t) => ({ path: 'areas', body: { branchId: await branch(t), name: tag('Area') } }),
    { audit: created('areas') },
  ),
  ...topLevel('areas', 'areas', 'structure.write', async (t) => (await area(t)).areaId, {
    name: 'Renamed',
  }),
  'GET /v1/admin/points': listRoute('catalog.read', 'points'),
  'POST /v1/admin/points': writeRoute(
    'structure.write',
    201,
    async (t) => {
      const { branchId, areaId } = await area(t);
      return { path: 'points', body: { branchId, areaId, kind: 'TABLE', label: { tr: 'X' } } };
    },
    { audit: created('service_points') },
  ),
  ...topLevel(
    'points',
    'service_points',
    'structure.write',
    async (t) => (await point(t)).pointId,
    {
      kind: 'ROOM',
    },
  ),
  'GET /v1/admin/points/:id/qr-links': readRoute(async (t) => ({
    path: `points/${(await point(t)).pointId}/qr-links`,
  })),
  'POST /v1/admin/points/:id/qr-links': writeRoute(
    'structure.write',
    201,
    async (t) => ({
      path: `points/${(await point(t)).pointId}/qr-links`,
      headers: { 'Idempotency-Key': randomUUID() },
    }),
    { audit: created('qr_links') },
  ),
  'POST /v1/admin/qr-links/:id/revoke': writeRoute(
    'structure.write',
    200,
    async (t) => {
      const { linkId, token } = await qrLink(t);
      return {
        path: `qr-links/${linkId}/revoke`,
        headers: ifMatch(1),
        secrets: [token],
        refs: { id: linkId },
      };
    },
    { audit: row('qr_links', 'UPDATE', ref('id')) },
  ),
  'GET /v1/admin/settings/:scope/:id': readRoute(async (t) => ({
    path: `settings/branch/${await branch(t)}`,
  })),
  'PUT /v1/admin/settings/:scope/:id': {
    access: { kind: 'tenant', action: 'settings.write', roles: OWNER_MANAGER },
    crossTenant: { kind: 'refused' },
    ok: 200,
    prepare: async (t) => {
      const id = await branch(t);
      return {
        path: `settings/branch/${id}`,
        body: { ordering: { notes: false } },
        headers: ifMatch(0),
        refs: { id },
      };
    },
    trail: { audit: row('settings', 'INSERT', (c) => 'BRANCH:' + ref('id')(c)) },
  },

  // ---- Menu (K3): catalog.read, menu.write.
  'GET /v1/admin/products': listRoute('catalog.read', 'products'),
  'POST /v1/admin/products': writeRoute(
    'menu.write',
    201,
    () => {
      const id = tag('prod');
      return Promise.resolve({
        path: 'products',
        body: { id, name: { tr: id }, taxRateBp: 1000, station: 'BAR' },
      });
    },
    { audit: created('products') },
    { kind: 'own-tenant', reason: 'a slug is per tenant: the same one in B is another product' },
  ),
  ...topLevel('products', 'products', 'menu.write', product, { station: 'KITCHEN' }),
  'GET /v1/admin/products/:id/option-groups': readRoute(async (t) => ({
    path: `products/${await product(t)}/option-groups`,
  })),
  'PUT /v1/admin/products/:id/option-groups': writeRoute(
    'menu.write',
    200,
    async (t) => {
      const productId = await product(t);
      const groupId = await group(t);
      return {
        path: `products/${productId}/option-groups`,
        body: { groupIds: [groupId] },
        headers: ifMatch(1),
        refs: { product: productId, group: groupId },
      };
    },
    {
      // The link, and the product's version (bumped so concurrent writes serialize).
      audit: (c) => [
        ...row('product_option_groups', 'INSERT', refs('product', 'group'))(c),
        ...row('products', 'UPDATE', ref('product'))(c),
      ],
    },
  ),
  'GET /v1/admin/option-groups': listRoute('catalog.read', 'option-groups'),
  'POST /v1/admin/option-groups': writeRoute(
    'menu.write',
    201,
    () => {
      const id = tag('grp');
      return Promise.resolve({
        path: 'option-groups',
        body: { id, name: { tr: id }, min: 0, max: 1 },
      });
    },
    { audit: created('option_groups') },
    { kind: 'own-tenant', reason: 'a slug is per tenant: the same one in B is another group' },
  ),
  ...topLevel('option-groups', 'option_groups', 'menu.write', group, { max: 2 }),
  'GET /v1/admin/option-groups/:groupId/choices': readRoute(async (t) => ({
    path: `option-groups/${await group(t)}/choices`,
  })),
  'POST /v1/admin/option-groups/:groupId/choices': writeRoute(
    'menu.write',
    201,
    async (t) => {
      const groupId = await group(t);
      const id = tag('ch');
      return {
        path: `option-groups/${groupId}/choices`,
        body: { id, name: { tr: id } },
        refs: { key: `${groupId}:${id}` },
      };
    },
    { audit: row('option_choices', 'INSERT', ref('key')) },
  ),
  'PUT /v1/admin/option-groups/:groupId/choices/order': writeRoute(
    'menu.write',
    200,
    async (t) => {
      const { groupId, choiceId: first } = await choice(t);
      const { choiceId: second } = await choice(t, groupId);
      return {
        path: `option-groups/${groupId}/choices/order`,
        body: { choiceIds: [second, first] },
        refs: { first: `${groupId}:${first}`, second: `${groupId}:${second}` },
      };
    },
    {
      audit: (c) => [
        ...row('option_choices', 'UPDATE', ref('first'))(c),
        ...row('option_choices', 'UPDATE', ref('second'))(c),
      ],
    },
  ),
  ...child(
    'option-groups/:groupId/choices/:choiceId',
    'option_choices',
    async (t) => {
      const { groupId, choiceId } = await choice(t);
      return {
        path: `option-groups/${groupId}/choices/${choiceId}`,
        key: `${groupId}:${choiceId}`,
      };
    },
    { available: false },
  ),
  'GET /v1/admin/menus': listRoute('catalog.read', 'menus'),
  'POST /v1/admin/menus': writeRoute(
    'menu.write',
    201,
    () => Promise.resolve({ path: 'menus', body: { name: tag('Menu') } }),
    { audit: created('menus') },
    { kind: 'own-tenant', reason: 'names no other resource; creates in the caller’s tenant' },
  ),
  ...topLevel('menus', 'menus', 'menu.write', menu, { name: 'Renamed' }),
  'GET /v1/admin/menus/:menuId/sections': readRoute(async (t) => ({
    path: `menus/${await menu(t)}/sections`,
  })),
  'POST /v1/admin/menus/:menuId/sections': writeRoute(
    'menu.write',
    201,
    async (t) => {
      const menuId = await menu(t);
      const id = tag('sec');
      return {
        path: `menus/${menuId}/sections`,
        body: { id, name: { tr: id } },
        refs: { key: `${menuId}:${id}` },
      };
    },
    { audit: row('menu_sections', 'INSERT', ref('key')) },
  ),
  'PUT /v1/admin/menus/:menuId/sections/order': writeRoute(
    'menu.write',
    200,
    async (t) => {
      const { menuId, sectionId: first } = await section(t);
      const { sectionId: second } = await section(t, menuId);
      return {
        path: `menus/${menuId}/sections/order`,
        body: { sectionIds: [second, first] },
        refs: { first: `${menuId}:${first}`, second: `${menuId}:${second}` },
      };
    },
    {
      audit: (c) => [
        ...row('menu_sections', 'UPDATE', ref('first'))(c),
        ...row('menu_sections', 'UPDATE', ref('second'))(c),
      ],
    },
  ),
  ...child(
    'menus/:menuId/sections/:sectionId',
    'menu_sections',
    async (t) => {
      const { menuId, sectionId } = await section(t);
      return { path: `menus/${menuId}/sections/${sectionId}`, key: `${menuId}:${sectionId}` };
    },
    { name: { tr: 'Yeni' } },
  ),
  'GET /v1/admin/menus/:menuId/sections/:sectionId/items': readRoute(async (t) => {
    const { menuId, sectionId } = await item(t);
    return { path: `menus/${menuId}/sections/${sectionId}/items` };
  }),
  'POST /v1/admin/menus/:menuId/sections/:sectionId/items': writeRoute(
    'menu.write',
    201,
    async (t) => {
      const { menuId, sectionId } = await section(t);
      const productId = await product(t);
      return {
        path: `menus/${menuId}/sections/${sectionId}/items`,
        body: { productId, priceMinor: 10000 },
        refs: { key: `${menuId}:${productId}` },
      };
    },
    { audit: row('menu_items', 'INSERT', ref('key')) },
  ),
  'PUT /v1/admin/menus/:menuId/sections/:sectionId/items/order': writeRoute(
    'menu.write',
    200,
    async (t) => {
      const at = await section(t);
      const { productId: first } = await item(t, at);
      const { productId: second } = await item(t, at);
      return {
        path: `menus/${at.menuId}/sections/${at.sectionId}/items/order`,
        body: { productIds: [second, first] },
        refs: { first: `${at.menuId}:${first}`, second: `${at.menuId}:${second}` },
      };
    },
    {
      audit: (c) => [
        ...row('menu_items', 'UPDATE', ref('first'))(c),
        ...row('menu_items', 'UPDATE', ref('second'))(c),
      ],
    },
  ),
  ...child(
    'menus/:menuId/items/:productId',
    'menu_items',
    async (t) => {
      const { menuId, productId } = await item(t);
      return { path: `menus/${menuId}/items/${productId}`, key: `${menuId}:${productId}` };
    },
    { priceMinor: 9000 },
  ),
  'GET /v1/admin/menus/:menuId/choice-overrides': readRoute(async (t) => ({
    path: `menus/${(await override(t)).menuId}/choice-overrides`,
  })),
  'GET /v1/admin/menus/:menuId/choice-overrides/:groupId/:choiceId': readRoute(async (t) => {
    const { menuId, groupId, choiceId } = await override(t);
    return { path: `menus/${menuId}/choice-overrides/${groupId}/${choiceId}` };
  }),
  'PUT /v1/admin/menus/:menuId/choice-overrides/:groupId/:choiceId': writeRoute(
    'menu.write',
    200,
    async (t) => {
      const { menuId } = await item(t);
      const { groupId, choiceId } = await choice(t);
      return {
        path: `menus/${menuId}/choice-overrides/${groupId}/${choiceId}`,
        body: { available: false },
        headers: ifMatch(0),
        refs: { key: `${menuId}:${groupId}:${choiceId}` },
      };
    },
    { audit: row('menu_choice_overrides', 'INSERT', ref('key')) },
  ),
  'DELETE /v1/admin/menus/:menuId/choice-overrides/:groupId/:choiceId': writeRoute(
    'menu.write',
    204,
    async (t) => {
      const { menuId, groupId, choiceId } = await override(t);
      return {
        path: `menus/${menuId}/choice-overrides/${groupId}/${choiceId}`,
        headers: ifMatch(1),
        refs: { key: `${menuId}:${groupId}:${choiceId}` },
      };
    },
    { audit: row('menu_choice_overrides', 'DELETE', ref('key')) },
  ),
  'GET /v1/admin/menu-bindings': listRoute('catalog.read', 'menu-bindings'),
  'GET /v1/admin/menu-bindings/:scope/:id': readRoute(async (t) => ({
    path: `menu-bindings/branch/${(await binding(t)).branchId}`,
  })),
  'PUT /v1/admin/menu-bindings/:scope/:id': writeRoute(
    'menu.write',
    200,
    async (t) => {
      const branchId = await branch(t);
      const { menuId } = await item(t);
      return {
        path: `menu-bindings/branch/${branchId}`,
        body: { menuId },
        headers: ifMatch(0),
        refs: { key: 'BRANCH:' + branchId },
      };
    },
    { audit: row('menu_bindings', 'INSERT', ref('key')) },
  ),
  'DELETE /v1/admin/menu-bindings/:scope/:id': writeRoute(
    'menu.write',
    204,
    async (t) => {
      const { branchId } = await binding(t);
      return {
        path: `menu-bindings/branch/${branchId}`,
        headers: ifMatch(1),
        refs: { key: 'BRANCH:' + branchId },
      };
    },
    { audit: row('menu_bindings', 'DELETE', ref('key')) },
  ),

  // ---- Audit (K6): audit.read, OWNER only.
  'GET /v1/admin/audit': listRoute('audit.read', 'audit'),

  // ---- Operations (E2): stations, routes, stock-outs, boards, rounds, tickets, visits, calls, feed & stream.
  'GET /v1/admin/branches/:id/stations': {
    access: { kind: 'tenant', action: 'orders.read', roles: ALL },
    crossTenant: { kind: 'refused' },
    ok: 200,
    prepare: (t) => Promise.resolve({ path: `branches/${t.fx.branchId}/stations` }),
  },
  'POST /v1/admin/branches/:id/stations': writeRoute(
    'stations.write',
    201,
    async (t) => ({
      path: `branches/${await branch(t)}/stations`,
      body: { name: tag('Station'), position: 1 },
      headers: { 'Idempotency-Key': randomUUID() },
    }),
    { audit: created('stations') },
  ),
  'PATCH /v1/admin/stations/:id': writeRoute(
    'stations.write',
    200,
    async (t) => {
      const { stationId } = await freshStation(t);
      return {
        path: `stations/${stationId}`,
        body: { name: tag('Renamed') },
        headers: ifMatch(1),
        refs: { id: stationId },
      };
    },
    { audit: row('stations', 'UPDATE', ref('id')) },
  ),
  'POST /v1/admin/stations/:id/archive': writeRoute(
    'stations.write',
    200,
    async (t) => {
      const { stationId } = await freshStation(t);
      return {
        path: `stations/${stationId}/archive`,
        headers: ifMatch(1),
        refs: { id: stationId },
      };
    },
    { audit: row('stations', 'UPDATE', ref('id')) },
  ),
  'PUT /v1/admin/branches/:id/station-routes': writeRoute(
    'stations.write',
    200,
    async (t) => {
      const { branchId, stationId } = await freshStation(t);
      return {
        path: `branches/${branchId}/station-routes`,
        body: { routingKey: 'BAR', stationId },
      };
    },
    { audit: created('station_routes') },
  ),
  'DELETE /v1/admin/branches/:id/station-routes': writeRoute(
    'stations.write',
    200,
    async (t) => {
      const { branchId, routingKey, routeId } = await freshRoute(t);
      return {
        path: `branches/${branchId}/station-routes?routingKey=${routingKey}`,
        refs: { id: routeId },
      };
    },
    { audit: row('station_routes', 'DELETE', ref('id')) },
  ),
  'PUT /v1/admin/branches/:id/stock-outs/:productId': {
    access: { kind: 'tenant', action: 'orders.manage', roles: ALL },
    crossTenant: { kind: 'refused' },
    ok: 200,
    prepare: async (t) => {
      const branchId = await branch(t);
      const productId = await product(t);
      return {
        path: `branches/${branchId}/stock-outs/${productId}`,
        body: {},
        refs: { key: `${branchId}:${productId}` },
      };
    },
    trail: { audit: row('branch_stock_outs', 'INSERT', ref('key')) },
  },
  'DELETE /v1/admin/branches/:id/stock-outs/:productId': {
    access: { kind: 'tenant', action: 'orders.manage', roles: ALL },
    crossTenant: { kind: 'refused' },
    ok: 200,
    prepare: async (t) => {
      const { branchId, productId } = await freshStockOut(t);
      return {
        path: `branches/${branchId}/stock-outs/${productId}`,
        refs: { key: `${branchId}:${productId}` },
      };
    },
    trail: { audit: row('branch_stock_outs', 'DELETE', ref('key')) },
  },
  'GET /v1/admin/branches/:id/board': {
    access: { kind: 'tenant', action: 'orders.read', roles: ALL },
    crossTenant: { kind: 'refused' },
    ok: 200,
    prepare: (t) => Promise.resolve({ path: `branches/${t.fx.branchId}/board` }),
  },
  'GET /v1/admin/branches/:id/pass': {
    access: { kind: 'tenant', action: 'orders.read', roles: ALL },
    crossTenant: { kind: 'refused' },
    ok: 200,
    prepare: (t) => Promise.resolve({ path: `branches/${t.fx.branchId}/pass` }),
  },
  'GET /v1/admin/branches/:id/inbox': {
    access: { kind: 'tenant', action: 'orders.read', roles: ALL },
    crossTenant: { kind: 'refused' },
    ok: 200,
    prepare: (t) => Promise.resolve({ path: `branches/${t.fx.branchId}/inbox` }),
  },
  'GET /v1/admin/branches/:id/feed': {
    access: { kind: 'tenant', action: 'orders.read', roles: ALL },
    crossTenant: { kind: 'refused' },
    ok: 200,
    prepare: (t) => Promise.resolve({ path: `branches/${t.fx.branchId}/feed?after=0` }),
  },
  'GET /v1/admin/branches/:id/stream': {
    access: { kind: 'tenant', action: 'orders.read', roles: ALL },
    crossTenant: { kind: 'refused' },
    ok: 200,
    streaming: true,
    prepare: (t) => Promise.resolve({ path: `branches/${t.fx.branchId}/stream` }),
  },
  'POST /v1/admin/rounds/:id/accept': {
    access: { kind: 'tenant', action: 'orders.manage', roles: ALL },
    crossTenant: { kind: 'refused' },
    ok: 200,
    prepare: async (t) => {
      const { roundId } = await freshGuestOrder(t, { staffApproval: true });
      return { path: `rounds/${roundId}/accept`, headers: ifMatch(1), refs: { id: roundId } };
    },
    trail: { audit: row('rounds', 'UPDATE', ref('id')) },
  },
  'POST /v1/admin/rounds/:id/reject': {
    access: { kind: 'tenant', action: 'orders.manage', roles: ALL },
    crossTenant: { kind: 'refused' },
    ok: 200,
    prepare: async (t) => {
      const { roundId } = await freshGuestOrder(t, { staffApproval: true });
      return {
        path: `rounds/${roundId}/reject`,
        body: { reason: 'Out of stock' },
        headers: ifMatch(1),
        refs: { id: roundId },
      };
    },
    trail: { audit: row('rounds', 'UPDATE', ref('id')) },
  },
  'POST /v1/admin/rounds/:id/cancel': writeRoute(
    'orders.void',
    200,
    async (t) => {
      const { roundId, ticketId } = await freshGuestOrder(t, { staffApproval: false });
      return {
        path: `rounds/${roundId}/cancel`,
        body: { reason: 'Guest cancelled' },
        headers: ifMatch(2),
        refs: { roundId, ticketId: ticketId! },
      };
    },
    {
      audit: (c) => [
        {
          tenant: c.t.fx.tenant,
          entity: 'line_voids',
          entityId: `${ref('roundId')(c)}:0`,
          action: 'INSERT',
        },
        {
          tenant: c.t.fx.tenant,
          entity: 'ticket_items',
          entityId: `${ref('ticketId')(c)}:1`,
          action: 'UPDATE',
        },
        // One change of the ticket (its item voided, then cancelled) and of the round
        // (cancelled): an intermediate state is not recorded (docs/operasyon.md).
        {
          tenant: c.t.fx.tenant,
          entity: 'tickets',
          entityId: ref('ticketId')(c),
          action: 'UPDATE',
        },
        { tenant: c.t.fx.tenant, entity: 'rounds', entityId: ref('roundId')(c), action: 'UPDATE' },
      ],
    },
  ),
  'POST /v1/admin/rounds/:id/settlement': writeRoute(
    'orders.settle',
    200,
    async (t) => {
      const { roundId, totalMinor } = await freshGuestOrder(t, { payment: 'ONLINE' });
      return {
        path: `rounds/${roundId}/settlement`,
        body: { method: 'CASH', amountMinor: totalMinor, reference: 'TILL-1' },
        headers: ifMatch(1),
        refs: { id: roundId },
      };
    },
    {
      audit: (c) => [
        ...row('round_settlements', 'INSERT', ref('id'))(c),
        ...row('rounds', 'UPDATE', ref('id'))(c),
      ],
    },
  ),
  'POST /v1/admin/rounds/:id/room-approval': writeRoute(
    'orders.settle',
    200,
    async (t) => {
      const { roundId } = await freshGuestOrder(t, { payment: 'ROOM_CHARGE' });
      return {
        path: `rounds/${roundId}/room-approval`,
        body: { reference: 'FOLIO-1' },
        headers: ifMatch(1),
        refs: { id: roundId },
      };
    },
    { audit: row('rounds', 'UPDATE', ref('id')) },
  ),
  'POST /v1/admin/tickets/:id/advance': {
    access: { kind: 'tenant', action: 'orders.manage', roles: ALL },
    crossTenant: { kind: 'refused' },
    ok: 200,
    prepare: async (t) => {
      const { ticketId } = await freshGuestOrder(t, { staffApproval: false });
      return { path: `tickets/${ticketId!}/advance`, headers: ifMatch(1), refs: { id: ticketId! } };
    },
    trail: { audit: row('tickets', 'UPDATE', ref('id')) },
  },
  'POST /v1/admin/tickets/:id/revert': {
    access: { kind: 'tenant', action: 'orders.manage', roles: ALL },
    crossTenant: { kind: 'refused' },
    ok: 200,
    prepare: async (t) => {
      const { ticketId } = await freshGuestOrder(t, { staffApproval: false });
      // Move NEW -> IN_PROGRESS -> READY so READY -> IN_PROGRESS exercises orders.manage.
      await own(t, 'POST', `tickets/${ticketId!}/advance`, undefined, ifMatch(1));
      await own(t, 'POST', `tickets/${ticketId!}/advance`, undefined, ifMatch(2));
      return { path: `tickets/${ticketId!}/revert`, headers: ifMatch(3), refs: { id: ticketId! } };
    },
    trail: { audit: row('tickets', 'UPDATE', ref('id')) },
  },
  'POST /v1/admin/tickets/:id/cancel': {
    access: { kind: 'tenant', action: 'orders.manage', roles: ALL },
    crossTenant: { kind: 'refused' },
    ok: 200,
    prepare: async (t) => {
      const { roundId, ticketId } = await freshGuestOrder(t, { staffApproval: false });
      return {
        path: `tickets/${ticketId!}/cancel`,
        body: { reason: 'Wrong item' },
        headers: ifMatch(1),
        refs: { roundId, ticketId: ticketId! },
      };
    },
    trail: {
      audit: (c) => [
        {
          tenant: c.t.fx.tenant,
          entity: 'line_voids',
          entityId: `${ref('roundId')(c)}:0`,
          action: 'INSERT',
        },
        {
          tenant: c.t.fx.tenant,
          entity: 'ticket_items',
          entityId: `${ref('ticketId')(c)}:1`,
          action: 'UPDATE',
        },
        // One change of the ticket (its item voided, then cancelled) and of the round
        // (cancelled): an intermediate state is not recorded (docs/operasyon.md).
        {
          tenant: c.t.fx.tenant,
          entity: 'tickets',
          entityId: ref('ticketId')(c),
          action: 'UPDATE',
        },
        { tenant: c.t.fx.tenant, entity: 'rounds', entityId: ref('roundId')(c), action: 'UPDATE' },
      ],
    },
  },
  'POST /v1/admin/tickets/:id/items/:itemNo/void': {
    access: { kind: 'tenant', action: 'orders.manage', roles: ALL },
    crossTenant: { kind: 'refused' },
    ok: 200,
    prepare: async (t) => {
      // Two lines on a NEW ticket: voiding item 1 keeps the ticket live.
      const { roundId, ticketId } = await freshGuestOrder(t, { staffApproval: false, lines: 2 });
      return {
        path: `tickets/${ticketId!}/items/1/void`,
        body: { reason: 'Guest changed mind' },
        headers: ifMatch(1),
        refs: { roundId, ticketId: ticketId! },
      };
    },
    trail: {
      audit: (c) => [
        {
          tenant: c.t.fx.tenant,
          entity: 'line_voids',
          entityId: `${ref('roundId')(c)}:0`,
          action: 'INSERT',
        },
        {
          tenant: c.t.fx.tenant,
          entity: 'ticket_items',
          entityId: `${ref('ticketId')(c)}:1`,
          action: 'UPDATE',
        },
        {
          tenant: c.t.fx.tenant,
          entity: 'tickets',
          entityId: ref('ticketId')(c),
          action: 'UPDATE',
        },
        { tenant: c.t.fx.tenant, entity: 'rounds', entityId: ref('roundId')(c), action: 'UPDATE' },
      ],
    },
  },
  'GET /v1/admin/branches/:id/visits': {
    access: { kind: 'tenant', action: 'orders.read', roles: ALL },
    crossTenant: { kind: 'refused' },
    ok: 200,
    prepare: (t) => Promise.resolve({ path: `branches/${t.fx.branchId}/visits` }),
  },
  'GET /v1/admin/visits/:id': {
    access: { kind: 'tenant', action: 'orders.read', roles: ALL },
    crossTenant: { kind: 'refused' },
    ok: 200,
    prepare: async (t) => ({ path: `visits/${(await freshStaffVisit(t)).visitId}` }),
  },
  'POST /v1/admin/points/:id/visits': {
    access: { kind: 'tenant', action: 'orders.manage', roles: ALL },
    crossTenant: { kind: 'refused' },
    ok: 201,
    prepare: async (t) => ({
      path: `points/${(await point(t)).pointId}/visits`,
      body: { mode: 'STAFF' },
    }),
    trail: { audit: created('visits') },
  },
  'POST /v1/admin/visits/:id/close': {
    access: { kind: 'tenant', action: 'orders.manage', roles: ALL },
    crossTenant: { kind: 'refused' },
    ok: 200,
    prepare: async (t) => {
      const { visitId } = await freshStaffVisit(t);
      return {
        path: `visits/${visitId}/close`,
        body: {},
        headers: ifMatch(1),
        refs: { id: visitId },
      };
    },
    trail: { audit: row('visits', 'UPDATE', ref('id')) },
  },
  'POST /v1/admin/calls/:id/acknowledge': {
    access: { kind: 'tenant', action: 'orders.manage', roles: ALL },
    crossTenant: { kind: 'refused' },
    ok: 200,
    prepare: async (t) => {
      const { callId } = await freshGuestCall(t);
      return { path: `calls/${callId}/acknowledge`, headers: ifMatch(1), refs: { id: callId } };
    },
    trail: { audit: row('service_calls', 'UPDATE', ref('id')) },
  },
  'POST /v1/admin/calls/:id/done': {
    access: { kind: 'tenant', action: 'orders.manage', roles: ALL },
    crossTenant: { kind: 'refused' },
    ok: 200,
    prepare: async (t) => {
      const { callId } = await freshGuestCall(t);
      return { path: `calls/${callId}/done`, headers: ifMatch(1), refs: { id: callId } };
    },
    trail: { audit: row('service_calls', 'UPDATE', ref('id')) },
  },

  // ---- Online payments (G2b): payment account, payments, refunds, day report, findings.
  'GET /v1/admin/payment-account': {
    access: { kind: 'tenant', action: 'payments.configure', roles: OWNER_ONLY },
    crossTenant: { kind: 'list' },
    ok: 200,
    prepare: async (t) => {
      await ensureActivePaymentAccount(t);
      return { path: 'payment-account' };
    },
  },
  'PUT /v1/admin/payment-account': {
    access: { kind: 'tenant', action: 'payments.configure', roles: OWNER_ONLY },
    crossTenant: {
      kind: 'own-tenant',
      reason: 'configures the caller’s own tenant payment account only',
      // B's request carries If-Match with B's account version; A has no account, and If-Match
      // on a missing account fails (RFC 9110): 412 in A, nothing of B touched.
      status: { code: 412, reason: 'If-Match names a version of B’s account; A has none' },
    },
    ok: 200,
    prepare: async (t) => {
      const current = await own(t, 'GET', 'payment-account');
      const existing = current.data?.account as {
        id: string;
        version: number;
        provider: string;
        mode: string;
      } | null;
      const cred = fakeSimulatorCredential();
      const rotating = existing?.provider === 'SIMULATOR' && existing.mode === 'TEST';
      return {
        path: 'payment-account',
        body: { provider: 'SIMULATOR', mode: 'TEST', credential: cred },
        // A write over an existing account names its version (If-Match, 428/412 otherwise).
        ...(existing ? { headers: ifMatch(existing.version) } : {}),
        secrets: [cred.secret],
        refs: { auditAction: rotating ? 'UPDATE' : 'INSERT' },
      };
    },
    trail: {
      audit: (c) => [
        {
          tenant: c.t.fx.tenant,
          entity: 'payment_accounts',
          entityId: stringField(c.response.data, 'id'),
          action: ref('auditAction')(c) as AuditAction,
        },
      ],
    },
  },
  'POST /v1/admin/payment-account/disable': {
    access: { kind: 'tenant', action: 'payments.configure', roles: OWNER_ONLY },
    crossTenant: {
      kind: 'own-tenant',
      reason: 'disables the caller’s own active payment account only',
      // A has no account (B's PUT above was refused there with 412), so nothing to disable.
      status: { code: 404, reason: 'A has no active payment account to disable' },
    },
    ok: 200,
    prepare: async (t) => {
      const { accountId, version } = await ensureActivePaymentAccount(t);
      return {
        path: 'payment-account/disable',
        headers: ifMatch(version),
        refs: { accountId },
      };
    },
    trail: { audit: row('payment_accounts', 'UPDATE', ref('accountId')) },
  },
  'GET /v1/admin/branches/:id/payments': {
    access: { kind: 'tenant', action: 'payments.read', roles: OWNER_MANAGER },
    crossTenant: { kind: 'refused' },
    ok: 200,
    prepare: (t) => Promise.resolve({ path: `branches/${t.fx.branchId}/payments` }),
  },
  'GET /v1/admin/payments/:id': {
    access: { kind: 'tenant', action: 'payments.read', roles: OWNER_MANAGER },
    crossTenant: { kind: 'refused' },
    ok: 200,
    prepare: async (t) => {
      const { paymentId } = await freshCapturedPayment(t);
      return { path: `payments/${paymentId}` };
    },
  },
  'POST /v1/admin/payments/:id/refunds': {
    access: { kind: 'tenant', action: 'payments.refund', roles: OWNER_MANAGER },
    crossTenant: { kind: 'refused' },
    ok: 201,
    prepare: async (t) => {
      const { paymentId, paymentVersion, amountMinor } = await freshCapturedPayment(t, {
        voidAfterCapture: true,
      });
      return {
        path: `payments/${paymentId}/refunds`,
        body: { amountMinor, reason: 'Guest refunded' },
        headers: refundHeaders(paymentVersion),
      };
    },
    trail: { audit: created('refunds') },
  },
  'POST /v1/admin/rounds/:id/manual-refund': {
    access: { kind: 'tenant', action: 'payments.refund', roles: OWNER_MANAGER },
    crossTenant: { kind: 'refused' },
    ok: 201,
    prepare: async (t) => {
      const { roundId, roundVersion, amountMinor } = await freshCapturedPayment(t, {
        voidAfterCapture: true,
      });
      return {
        path: `rounds/${roundId}/manual-refund`,
        body: { method: 'CASH', amountMinor, reason: 'Till refund' },
        headers: refundHeaders(roundVersion),
        refs: { roundId },
      };
    },
    trail: {
      audit: (c) => [
        { tenant: c.t.fx.tenant, entity: 'rounds', entityId: ref('roundId')(c), action: 'UPDATE' },
        {
          tenant: c.t.fx.tenant,
          entity: 'refunds',
          entityId: stringField(c.response.data, 'id'),
          action: 'INSERT',
        },
      ],
    },
  },
  'POST /v1/admin/refunds/:id/resolve': {
    access: { kind: 'tenant', action: 'payments.refund', roles: OWNER_MANAGER },
    crossTenant: { kind: 'refused' },
    ok: 200,
    prepare: async (t) => {
      const { refundId, version } = await freshUnknownRefund(t);
      return {
        path: `refunds/${refundId}/resolve`,
        body: { outcome: 'SUCCEEDED', reason: 'Confirmed on provider panel' },
        headers: ifMatch(version),
        refs: { refundId },
      };
    },
    trail: { audit: row('refunds', 'UPDATE', ref('refundId')) },
  },
  'GET /v1/admin/branches/:id/refunds': {
    access: { kind: 'tenant', action: 'payments.read', roles: OWNER_MANAGER },
    crossTenant: { kind: 'refused' },
    ok: 200,
    prepare: (t) => Promise.resolve({ path: `branches/${t.fx.branchId}/refunds` }),
  },
  'GET /v1/admin/branches/:id/day-report': {
    access: { kind: 'tenant', action: 'payments.read', roles: OWNER_MANAGER },
    crossTenant: { kind: 'refused' },
    ok: 200,
    prepare: (t) =>
      Promise.resolve({ path: `branches/${t.fx.branchId}/day-report?day=2026-12-14` }),
  },
  'GET /v1/admin/branches/:id/day-report.csv': {
    access: { kind: 'tenant', action: 'payments.read', roles: OWNER_MANAGER },
    crossTenant: { kind: 'refused' },
    ok: 200,
    prepare: (t) =>
      Promise.resolve({ path: `branches/${t.fx.branchId}/day-report.csv?day=2026-12-14` }),
  },
  'GET /v1/admin/findings': {
    access: { kind: 'tenant', action: 'payments.read', roles: OWNER_MANAGER },
    crossTenant: { kind: 'list' },
    ok: 200,
    prepare: () => Promise.resolve({ path: 'findings' }),
  },
};

async function defaultStationOf(t: Tenant, branchId: string) {
  const { rows } = await t.su.query<{ id: string; route_id: string }>(
    `SELECT s.id, r.id AS route_id FROM stations s
     JOIN station_routes r ON (r.tenant_id, r.station_id) = (s.tenant_id, s.id)
     WHERE s.branch_id = $1 AND r.area_id IS NULL AND r.routing_key IS NULL`,
    [branchId],
  );
  const station = rows[0];
  if (!station) throw new Error('no default station for branch ' + branchId);
  return { id: station.id, routeId: station.route_id };
}

async function accountOf(t: Tenant, email: string): Promise<string> {
  const { rows } = await t.su.query<{ id: string }>(
    'SELECT id FROM identity.staff_users WHERE email = $1',
    [email],
  );
  const id = rows[0]?.id;
  if (!id) throw new Error('no account for ' + email);
  t.users.add(id);
  return id;
}

/** `VERB route` of every served admin route. */
export function servedAdminRoutes(): string[] {
  return SERVED_ROUTES.filter((r) => r.route.startsWith(ADMIN_PREFIX)).map(
    (r) => `${r.verb} ${r.route}`,
  );
}

export const methodOf = (key: string) => key.split(' ')[0] ?? '';
/** Whether the route's verb changes state (admin/admin-http.ts treats the others as reads). */
export const isWrite = (key: string) => !SAFE_METHODS.has(methodOf(key));

/** The case of `key`, or a failure naming the route that has none. */
export function caseOf(key: string): RouteCase {
  const found = ADMIN_ROUTE_CASES[key];
  if (!found) throw new Error(`no matrix entry for ${key}`);
  return found;
}

/**
 * Everything tenant `tenantId` owns that a request could change: the K2/K3 tables, its members,
 * invitations, and the sessions of `users` (whether each is still live, and which tenant it has).
 */
export async function snapshotTenant(
  su: Client,
  tenantId: string,
  users: Iterable<string>,
): Promise<string> {
  const menu = await snapshotTenantMenu(su, tenantId);
  const members = await su.query(
    'SELECT * FROM identity.memberships WHERE tenant_id = $1 ORDER BY user_id',
    [tenantId],
  );
  const invitations = await su.query(
    'SELECT * FROM identity.invitations WHERE tenant_id = $1 ORDER BY id',
    [tenantId],
  );
  const sessions = await su.query(
    `SELECT id, user_id, tenant_id, revoked_at FROM identity.staff_sessions
     WHERE user_id = ANY($1::uuid[]) ORDER BY id`,
    [[...users]],
  );
  const opsTables = [
    ['stations', 'id'],
    ['station_routes', 'id'],
    ['branch_stock_outs', 'branch_id, product_id'],
    ['visits', 'id'],
    ['rounds', 'id'],
    ['tickets', 'id'],
    ['ticket_items', 'ticket_id, item_no'],
    ['line_voids', 'round_id, line_position'],
    ['round_settlements', 'round_id'],
    ['service_calls', 'id'],
    ['branch_feed', 'id'],
    ['ledger.payment_accounts', 'id'],
    ['ledger.payments', 'id'],
    ['ledger.payment_holds', 'payment_id, round_id'],
    ['ledger.refunds', 'id'],
    ['ledger.refund_allocations', 'refund_id, round_id'],
    ['ledger.payment_events', 'id'],
    ['ledger.reconciliation_findings', 'id'],
  ] as const;
  const ops: Record<string, unknown[]> = {};
  for (const [table, orderBy] of opsTables) {
    const { rows } = await su.query(
      `SELECT * FROM ${table} WHERE tenant_id = $1 ORDER BY ${orderBy}`,
      [tenantId],
    );
    ops[table] = rows;
  }
  return JSON.stringify({
    menu,
    members: members.rows,
    invitations: invitations.rows,
    sessions: sessions.rows,
    ops,
  });
}
