import { randomBytes } from 'node:crypto';
import type { Client } from 'pg';
import { expect } from 'vitest';
import { adminCall, createMember, createOwner, loginStaff } from './admin-support.js';
import { fixture, setSettings, type Api } from './support.js';

/** Simulator credentials as the simulator's control API would hand them out. */
export const simCred = (buyerFields?: readonly string[]) => ({
  merchantId: 'sim_' + randomBytes(8).toString('hex'),
  secret: randomBytes(32).toString('base64url'),
  ...(buyerFields ? { buyerFields } : {}),
});

export interface PaymentsTenantOptions {
  /** Buyer fields the simulator account requires. */
  readonly buyerFields?: readonly string[];
  /** Online payment on at the point (default true). */
  readonly online?: boolean;
  /** The point's minimum online amount (default 5000). */
  readonly minAmountMinor?: number;
  /** Whether to configure a payment account (default true). */
  readonly account?: boolean;
}

/**
 * A tenant of the payments route tests: one branch with points `masa1` (fx.token) and `masa2`,
 * PAY_LATER and ONLINE allowed, an owner, a manager and a staff member logged in, and (unless
 * `account: false`) a SIMULATOR TEST payment account set through the API.
 */
export async function setupPaymentsTenant(api: Api, su: Client, opts: PaymentsTenantOptions = {}) {
  const fx = await fixture(api, {
    methods: ['PAY_LATER', 'ONLINE'],
    settings: { visit: { mode: 'AUTO', idleMinutes: 60 }, ordering: { staffApproval: false } },
    morePoints: ['masa2'],
  });
  if (opts.online !== false) {
    await setSettings(
      api,
      { tenantId: fx.tenant, level: 'POINT', scopeId: fx.pointId },
      { payment: { online: true, minAmountMinor: opts.minAmountMinor ?? 5000 } },
    );
  }
  const owner = await createOwner(api, fx.tenant);
  const { token: ownerCookie } = await loginStaff(api, owner);
  const manager = await createMember(su, fx.tenant, 'MANAGER');
  const { token: managerCookie } = await loginStaff(api, manager);
  const staff = await createMember(su, fx.tenant, 'STAFF');
  const { token: staffCookie } = await loginStaff(api, staff);
  const cred = simCred(opts.buyerFields);
  let account: Record<string, unknown> | null = null;
  if (opts.account !== false) {
    const put = await adminCall(api, 'PUT', 'payment-account', {
      cookie: ownerCookie,
      body: { provider: 'SIMULATOR', mode: 'TEST', credential: cred },
    });
    expect(put.status).toBe(200);
    account = put.data;
  }
  return { fx, ownerCookie, managerCookie, staffCookie, cred, account };
}

export type PaymentsTenant = Awaited<ReturnType<typeof setupPaymentsTenant>>;

/** A payment row as the superuser sees it: what must not change when a request is refused. */
export async function paymentState(su: Client, id: string) {
  const { rows } = await su.query<{ state: string; version: number; cancel: boolean }>(
    `SELECT state, version, cancel_requested_at IS NOT NULL AS cancel
       FROM ledger.payments WHERE id = $1`,
    [id],
  );
  return rows[0];
}

/** How many payments the tenant has (refused starts must not add one). */
export async function paymentCount(su: Client, tenant: string): Promise<number> {
  const { rows } = await su.query<{ n: string }>(
    'SELECT count(*) AS n FROM ledger.payments WHERE tenant_id = $1',
    [tenant],
  );
  return Number(rows[0]?.n ?? 0);
}

/** GET /v1/pay/{code}, with the guest's session headers when given. */
export async function payReturn(
  api: Api,
  code: string,
  session?: { readonly guest: string; readonly qrToken: string },
  headers: Record<string, string> = {},
) {
  const res = await fetch(`${api.origin}/v1/pay/${code}`, {
    headers: {
      ...(session
        ? { Authorization: 'Bearer ' + session.guest, 'X-QR-Token': session.qrToken }
        : {}),
      ...headers,
    },
  });
  const text = await res.text();
  return { status: res.status, headers: res.headers, data: text ? JSON.parse(text) : undefined };
}
