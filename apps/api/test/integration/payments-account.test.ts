import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.js';
import {
  PANEL_ORIGIN,
  adminCall,
  createOwner,
  loginStaff,
  useAdminApi,
  withPaymentsRole,
} from './admin-support.js';
import { setupPaymentsTenant, simCred } from './payments-api-support.js';
import { client, fixture, setSettings, useApi } from './support.js';

describe('payments API — unconfigured (503 PAYMENTS_UNAVAILABLE)', () => {
  const unconfigured = loadConfig({
    ...process.env,
    QR_RATE_LIMIT_FACTOR: '1000',
    QR_PANEL_ORIGIN: PANEL_ORIGIN,
    QR_STAFF_COOKIE_INSECURE: undefined,
    QR_HOOKS_DATABASE: undefined,
    QR_PAYMENTS_PUBLIC_KEY: undefined,
    QR_PAYMENTS_RETURN_BASE: undefined,
  });
  const api = useApi({ config: unconfigured });

  it('answers 503 on payment account write, guest payment start and POST return, and shows online: false on bill', async () => {
    expect(unconfigured.hooks).toBeNull();
    expect(unconfigured.paymentsReturnBase).toBeNull();
    const fx = await fixture(api, {
      methods: ['PAY_LATER', 'ONLINE'],
      settings: { visit: { mode: 'AUTO', idleMinutes: 60 }, ordering: { staffApproval: false } },
    });
    await setSettings(
      api,
      { tenantId: fx.tenant, level: 'POINT', scopeId: fx.pointId },
      { payment: { online: true } },
    );
    const owner = await createOwner(api, fx.tenant);
    const { token: cookie } = await loginStaff(api, owner);

    const putRes = await adminCall(api, 'PUT', 'payment-account', {
      cookie,
      body: { provider: 'SIMULATOR', mode: 'TEST', credential: simCred() },
    });
    expect(putRes.status).toBe(503);
    expect(putRes.data).toEqual({ statusCode: 503, message: 'PAYMENTS_UNAVAILABLE' });

    const g = client(api);
    const guest = await g.guest(fx.token);
    const billRes = await g.request(fx.token, 'bill', 'GET', guest);
    expect(billRes.status).toBe(200);
    expect(billRes.data.online).toBe(false);

    const startRes = await g.request(fx.token, 'payments', 'POST', guest, { scope: 'OWN' });
    expect(startRes.status).toBe(503);
    expect(startRes.data).toEqual({ statusCode: 503, message: 'PAYMENTS_UNAVAILABLE' });

    const postReturn = await fetch(`${api.origin}/v1/pay/${'a'.repeat(43)}`, {
      method: 'POST',
      redirect: 'manual',
    });
    expect(postReturn.status).toBe(503);
    expect(await postReturn.json()).toEqual({ statusCode: 503, message: 'PAYMENTS_UNAVAILABLE' });
  });
});

describe('payments API — the notification URL of the account', () => {
  const hookBase = 'https://hooks.example:10000';
  const configured = useAdminApi({ hookBase });
  const absent = useAdminApi();

  it('shows {hook base}/v1/hooks/payments/{id} when the base is configured', async () => {
    const { ownerCookie, account } = await setupPaymentsTenant(configured.api, configured.su);
    if (!account) throw new Error('account expected');
    expect(account.hookUrl).toBe(`${hookBase}/v1/hooks/payments/${account.id as string}`);
    const got = await adminCall(configured.api, 'GET', 'payment-account', { cookie: ownerCookie });
    expect(got.data.account.hookUrl).toBe(`${hookBase}/v1/hooks/payments/${account.id as string}`);
  });

  it('is null without a configured hook base', async () => {
    const { ownerCookie, account } = await setupPaymentsTenant(absent.api, absent.su);
    if (!account) throw new Error('account expected');
    expect(account.hookUrl).toBeNull();
    const got = await adminCall(absent.api, 'GET', 'payment-account', { cookie: ownerCookie });
    expect(got.data.account.hookUrl).toBeNull();
  });
});

describe('payments API — the payment account', () => {
  const { api, su } = useAdminApi();

  it('manages payment accounts: rotate, disable, never leaks credentials, refuses disabled providers', async () => {
    const { ownerCookie, cred, account } = await setupPaymentsTenant(api, su);
    if (!account) throw new Error('account expected');
    const secretMarker = 'MARKER_CRED_SECRET_4482_NEVER_LOG_OR_RETURN';
    expect(secretMarker.length).toBe(43);

    // GET returns active account without any credential bytes.
    const get1 = await adminCall(api, 'GET', 'payment-account', { cookie: ownerCookie });
    expect(get1.status).toBe(200);
    expect(get1.headers.get('etag')).toBe('"1"');
    expect(get1.data.account).toMatchObject({
      id: account.id,
      provider: 'SIMULATOR',
      mode: 'TEST',
      credentialVersion: 1,
      status: 'ACTIVE',
      usable: true,
      blockedReason: null,
    });
    expect(get1.text).not.toContain(cred.secret);
    expect(get1.text).not.toContain(cred.merchantId);

    // Invalid credential never reflects secret marker in error or logs.
    const badCred = await adminCall(api, 'PUT', 'payment-account', {
      cookie: ownerCookie,
      body: {
        provider: 'SIMULATOR',
        mode: 'TEST',
        credential: { merchantId: 'bad', secret: secretMarker },
      },
    });
    expect(badCred.status).toBe(400);
    expect(badCred.text).not.toContain(secretMarker);

    // A provider or mode without an adapter (PAYTR, iyzico LIVE), or whose platform switch is
    // off (iyzico TEST here), is refused with 409 PROVIDER_DISABLED.
    const sandboxCred = {
      merchantId: 'sandbox-' + secretMarker,
      secret: 'sandbox-' + secretMarker,
    };
    for (const [provider, mode, credential] of [
      ['IYZICO', 'LIVE', { apiKey: secretMarker }],
      ['IYZICO', 'TEST', sandboxCred],
      ['PAYTR', 'TEST', { apiKey: secretMarker }],
    ] as const) {
      const refused = await adminCall(api, 'PUT', 'payment-account', {
        cookie: ownerCookie,
        headers: { 'If-Match': `"${account.version as number}"` },
        body: { provider, mode, credential },
      });
      expect(refused.status).toBe(409);
      expect(refused.data).toEqual({ statusCode: 409, message: 'PROVIDER_DISABLED' });
      expect(refused.text).not.toContain(secretMarker);
    }
    // An iyzico TEST credential that is not two sandbox keys is no credential (before any switch).
    const notSandbox = await adminCall(api, 'PUT', 'payment-account', {
      cookie: ownerCookie,
      headers: { 'If-Match': `"${account.version as number}"` },
      body: { provider: 'IYZICO', mode: 'TEST', credential: { apiKey: secretMarker } },
    });
    expect(notSandbox.status).toBe(400);
    expect(notSandbox.text).not.toContain(secretMarker);

    // Rotate credential: credentialVersion bumps to 2, version bumps to 2. The account exists, so
    // the write names its version (finding 9 of the G2b review; tested on its own below).
    const rotated = await adminCall(api, 'PUT', 'payment-account', {
      cookie: ownerCookie,
      headers: { 'If-Match': '"1"' },
      body: {
        provider: 'SIMULATOR',
        mode: 'TEST',
        credential: { merchantId: cred.merchantId, secret: secretMarker },
      },
    });
    expect(rotated.status).toBe(200);
    expect(rotated.data.credentialVersion).toBe(2);
    expect(rotated.data.version).toBe(2);
    expect(rotated.headers.get('etag')).toBe('"2"');
    expect(rotated.text).not.toContain(secretMarker);

    // Disable requires If-Match (428), refuses stale version (412), succeeds with current version.
    const noMatch = await adminCall(api, 'POST', 'payment-account/disable', {
      cookie: ownerCookie,
    });
    expect(noMatch.status).toBe(428);
    const stale = await adminCall(api, 'POST', 'payment-account/disable', {
      cookie: ownerCookie,
      headers: { 'If-Match': '"1"' },
    });
    expect(stale.status).toBe(412);
    const disabled = await adminCall(api, 'POST', 'payment-account/disable', {
      cookie: ownerCookie,
      headers: { 'If-Match': '"2"' },
    });
    expect(disabled.status).toBe(200);
    expect(disabled.data.status).toBe('DISABLED');
    expect(disabled.data.usable).toBe(false);
    expect(disabled.data.blockedReason).toBe('DISABLED');

    const afterDisable = await adminCall(api, 'GET', 'payment-account', { cookie: ownerCookie });
    expect(afterDisable.data.account).toBeNull();
    expect(afterDisable.data.history).toHaveLength(1);
    const disableAgain = await adminCall(api, 'POST', 'payment-account/disable', {
      cookie: ownerCookie,
      headers: { 'If-Match': '"3"' },
    });
    expect(disableAgain.status).toBe(404);

    // Secret marker never appears in any API log line.
    expect(JSON.stringify(api.logs)).not.toContain(secretMarker);
    expect(JSON.stringify(api.logs)).not.toContain(cred.secret);
  });

  it('requires If-Match on a write over an existing account: 428 without, 412 when stale', async () => {
    const t = await setupPaymentsTenant(api, su, { account: false });
    const body = { provider: 'SIMULATOR', mode: 'TEST', credential: simCred() };
    // No account yet: a version names nothing (412); without one the account is created.
    const phantom = await adminCall(api, 'PUT', 'payment-account', {
      cookie: t.ownerCookie,
      headers: { 'If-Match': '"1"' },
      body,
    });
    expect(phantom.status).toBe(412);
    expect(phantom.data).toEqual({ statusCode: 412, message: 'VERSION_MISMATCH' });
    expect(
      (await adminCall(api, 'GET', 'payment-account', { cookie: t.ownerCookie })).data.account,
    ).toBeNull();
    const created = await adminCall(api, 'PUT', 'payment-account', { cookie: t.ownerCookie, body });
    expect(created.status).toBe(200);
    expect(created.headers.get('etag')).toBe('"1"');
    const rotate = { provider: 'SIMULATOR', mode: 'TEST', credential: simCred() };
    const missing = await adminCall(api, 'PUT', 'payment-account', {
      cookie: t.ownerCookie,
      body: rotate,
    });
    expect(missing.status).toBe(428);
    expect(missing.data).toEqual({ statusCode: 428, message: 'PRECONDITION_REQUIRED' });
    const stale = await adminCall(api, 'PUT', 'payment-account', {
      cookie: t.ownerCookie,
      headers: { 'If-Match': '"7"' },
      body: rotate,
    });
    expect(stale.status).toBe(412);
    const weak = await adminCall(api, 'PUT', 'payment-account', {
      cookie: t.ownerCookie,
      headers: { 'If-Match': 'W/"1"' },
      body: rotate,
    });
    expect(weak.status).toBe(400);
    // Nothing changed by the refusals.
    const after = await adminCall(api, 'GET', 'payment-account', { cookie: t.ownerCookie });
    expect(after.data.account).toMatchObject({ version: 1, credentialVersion: 1 });
    const ok = await adminCall(api, 'PUT', 'payment-account', {
      cookie: t.ownerCookie,
      headers: { 'If-Match': '"1"' },
      body: rotate,
    });
    expect(ok.status).toBe(200);
    expect(ok.data).toMatchObject({ version: 2, credentialVersion: 2 });
  });

  it('answers 409 TRY_AGAIN to the loser of two concurrent writes, and keeps the winner', async () => {
    const t = await setupPaymentsTenant(api, su);
    const account = t.account as { id: string; version: number };
    const put = () =>
      adminCall(api, 'PUT', 'payment-account', {
        cookie: t.ownerCookie,
        headers: { 'If-Match': `"${account.version}"` },
        body: { provider: 'SIMULATOR', mode: 'TEST', credential: simCred() },
      });
    // Hold the account's row so both writes read the same versions and then queue on its lock.
    await su.query('BEGIN');
    let both: Promise<Awaited<ReturnType<typeof put>>[]>;
    try {
      await su.query('SELECT 1 FROM ledger.payment_accounts WHERE id = $1 FOR UPDATE', [
        account.id,
      ]);
      both = Promise.all([put(), put()]);
      for (let i = 0; i < 100; i++) {
        const { rows } = await su.query<{ n: string }>(
          `SELECT count(*) AS n FROM pg_stat_activity
            WHERE wait_event_type = 'Lock' AND query LIKE '%set_payment_account%'`,
        );
        if (Number(rows[0]?.n) === 2) break;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    } finally {
      await su.query('COMMIT');
    }
    const results = await both;
    const statuses = results.map((r) => r.status).sort();
    expect(statuses).toEqual([200, 409]);
    const loser = results.find((r) => r.status === 409)!;
    expect(loser.data).toEqual({ statusCode: 409, message: 'TRY_AGAIN' });
    expect(loser.headers.get('retry-after')).toBe('1');
    const after = await adminCall(api, 'GET', 'payment-account', { cookie: t.ownerCookie });
    expect(after.data.account).toMatchObject({ version: 2, credentialVersion: 2 });
  });

  it('marks an account unusable after a provider refusal, until its credentials are rotated', async () => {
    const t = await setupPaymentsTenant(api, su);
    const account = t.account as { id: string; version: number };
    await withPaymentsRole((db) =>
      db.query(
        "SELECT ledger.record_finding($1::uuid, 'ACCOUNT_UNUSABLE', $2, NULL, NULL, NULL, NULL, $3::jsonb)",
        [account.id, 'unusable:' + randomUUID(), JSON.stringify({ reason: 'auth' })],
      ),
    );
    const failed = await adminCall(api, 'GET', 'payment-account', { cookie: t.ownerCookie });
    expect(failed.data.account).toMatchObject({
      usable: false,
      blockedReason: 'UNUSABLE',
      unusableAt: expect.any(String),
    });
    const rotated = await adminCall(api, 'PUT', 'payment-account', {
      cookie: t.ownerCookie,
      headers: { 'If-Match': `"${account.version}"` },
      body: { provider: 'SIMULATOR', mode: 'TEST', credential: simCred() },
    });
    expect(rotated.status).toBe(200);
    // The finding stays on record, older than the new credentials: usable again.
    expect(rotated.data).toMatchObject({ usable: true, blockedReason: null, credentialVersion: 2 });
    expect(Date.parse(rotated.data.unusableAt)).toBeLessThan(Date.parse(rotated.data.updatedAt));
    const again = await adminCall(api, 'GET', 'payment-account', { cookie: t.ownerCookie });
    expect(again.data.account).toMatchObject({ usable: true, blockedReason: null });
  });

  it('takes an iyzico sandbox account with eight buyer fields, and stores its notifications', async () => {
    const eight = [
      'name',
      'surname',
      'email',
      'phone',
      'identityNumber',
      'address',
      'city',
      'country',
    ];
    const marker = 'MARKER-IYZICO-' + randomUUID();
    await api.admin.query("SELECT ledger.set_platform_switch('payments.iyzicoEnabled', true)");
    try {
      const t = await setupPaymentsTenant(api, su, { account: false });
      // A live key on a TEST account is refused like any unusable credential.
      for (const credential of [
        { merchantId: 'live-' + marker, secret: 'sandbox-' + marker },
        { merchantId: 'sandbox-' + marker, secret: marker },
        { merchantId: 'sandbox-' + marker, secret: 'sandbox-' + marker, extra: 'x' },
      ]) {
        const refused = await adminCall(api, 'PUT', 'payment-account', {
          cookie: t.ownerCookie,
          body: { provider: 'IYZICO', mode: 'TEST', credential },
        });
        expect(refused.status).toBe(400);
        expect(refused.data).toMatchObject({ message: 'INVALID_REQUEST' });
        expect(refused.text).not.toContain(marker);
      }
      const put = await adminCall(api, 'PUT', 'payment-account', {
        cookie: t.ownerCookie,
        body: {
          provider: 'IYZICO',
          mode: 'TEST',
          credential: { merchantId: 'sandbox-' + marker, secret: 'sandbox-s-' + marker },
        },
      });
      expect(put.status).toBe(200);
      expect(put.data).toMatchObject({
        provider: 'IYZICO',
        mode: 'TEST',
        buyerFields: eight,
        usable: true,
      });
      expect(put.text).not.toContain(marker);
      const accountId = put.data.id as string;

      // Its notification URL takes iyzico's body with the signature header and stores it.
      const body = JSON.stringify({ paymentConversationId: 'x', token: 't', status: 'SUCCESS' });
      const hook = await fetch(`${api.origin}/v1/hooks/payments/${accountId}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-iyz-signature-v3': 'a'.repeat(64) },
        body,
      });
      expect(hook.status).toBe(200);
      expect(await hook.text()).toBe('OK');
      const stored = await su.query(
        'SELECT count(*)::int AS n FROM ledger.payment_events WHERE account_id = $1',
        [accountId],
      );
      expect(stored.rows[0].n).toBe(1);
      // The iyzico profile's body limit (8 KiB) holds.
      const big = await fetch(`${api.origin}/v1/hooks/payments/${accountId}`, {
        method: 'POST',
        body: 'x'.repeat(8 * 1024 + 1),
      });
      expect(big.status).toBe(413);

      // The guest is asked for the eight fields; a start without the city is refused.
      const g = client(api);
      const guest = await g.guest(t.fx.token);
      const bill = await g.request(t.fx.token, 'bill', 'GET', guest);
      expect(bill.data.buyerFields).toEqual(eight);
      const order = await g.submit(t.fx.token, guest, await g.cartFor(t.fx.token, 'PAY_LATER'));
      expect(order.status).toBe(201);
      const buyer = {
        name: 'Ada',
        surname: 'Lovelace',
        email: 'ada@example.com',
        phone: '+905551234567',
        identityNumber: '74300864791',
        address: 'Deneme Mah. 1',
        country: 'Turkey',
      };
      const start = await fetch(`${api.origin}/v1/q/${t.fx.token}/payments`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer ' + guest,
          'Idempotency-Key': randomUUID(),
        },
        body: JSON.stringify({ scope: 'OWN', buyer, buyerConsent: true }),
      });
      expect(start.status).toBe(422);
      expect(await start.json()).toEqual({ statusCode: 422, message: 'BUYER_DATA_REQUIRED' });
    } finally {
      await api.admin.query("SELECT ledger.set_platform_switch('payments.iyzicoEnabled', false)");
    }
  });
});
