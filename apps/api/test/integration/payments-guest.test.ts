import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { STOREFRONT_ORIGIN, useAdminApi } from './admin-support.js';
import { setupPaymentsTenant } from './payments-api-support.js';
import { client } from './support.js';

describe('payments API — the guest flow', () => {
  const { api, su } = useAdminApi();

  it('handles guest bill, start, buyer sealing, idempotency, ETag 304, cancel and pay-return routes', async () => {
    const { fx } = await setupPaymentsTenant(api, su, { buyerFields: ['name', 'email'] });
    const g = client(api);
    const guest1 = await g.guest(fx.token);
    const guest2 = await g.guest(fx.token);
    const otherVisitGuest = await g.guest(fx.tokens.masa2!);

    const order1 = await g.submit(fx.token, guest1, await g.cartFor(fx.token, 'PAY_LATER'));
    expect(order1.status).toBe(201);
    const order2 = await g.submit(fx.token, guest2, await g.cartFor(fx.token, 'PAY_LATER'));
    expect(order2.status).toBe(201);

    // Bill shows guest1's own round itemized and guest2's as one total, plus buyerFields.
    const bill1 = await g.request(fx.token, 'bill', 'GET', guest1);
    expect(bill1.status).toBe(200);
    expect(bill1.data).toMatchObject({
      currency: 'TRY',
      online: true,
      buyerFields: ['name', 'email'],
      minAmountMinor: 5000,
      ownPayableMinor: 18000,
      othersPayableMinor: 18000,
      tablePayableMinor: 36000,
      tableAvailableMinor: 36000,
    });
    expect(bill1.data.own).toHaveLength(1);
    const billEtag = bill1.headers.get('etag') ?? '';
    expect(billEtag).toMatch(/^"[a-f0-9]{32}"$/);

    // Conditional GET /bill -> 304.
    const bill304 = await fetch(`${api.origin}/v1/q/${fx.token}/bill`, {
      headers: { Authorization: 'Bearer ' + guest1, 'If-None-Match': billEtag },
    });
    expect(bill304.status).toBe(304);

    // Client-supplied sealed blob is refused (400).
    const forgedBlob = await g.request(fx.token, 'payments', 'POST', guest1, {
      scope: 'OWN',
      buyerSealed: Buffer.from('forged').toString('base64'),
    });
    expect(forgedBlob.status).toBe(400);

    // Missing Idempotency-Key -> 400.
    const noKey = await fetch(`${api.origin}/v1/q/${fx.token}/payments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + guest1 },
      body: JSON.stringify({ scope: 'OWN' }),
    });
    expect(noKey.status).toBe(400);

    // Missing buyer fields -> 422 BUYER_DATA_REQUIRED; missing consent -> 422; extra buyer field -> 400.
    const buyerNameMarker = 'MARKER_BUYER_NAME_8821';
    const buyerEmailMarker = 'marker.buyer.8821@example.com';
    const noBuyer = await g.request(fx.token, 'payments', 'POST', guest1, { scope: 'OWN' });
    expect(noBuyer.status).toBe(422);
    expect(noBuyer.data).toEqual({ statusCode: 422, message: 'BUYER_DATA_REQUIRED' });

    const noConsent = await g.request(fx.token, 'payments', 'POST', guest1, {
      scope: 'OWN',
      buyer: { name: buyerNameMarker, email: buyerEmailMarker },
    });
    expect(noConsent.status).toBe(422);
    expect(JSON.stringify(noConsent.data)).not.toContain(buyerNameMarker);

    const extraField = await g.request(fx.token, 'payments', 'POST', guest1, {
      scope: 'OWN',
      buyer: { name: buyerNameMarker, email: buyerEmailMarker, phone: '+905551112233' },
      buyerConsent: true,
    });
    expect(extraField.status).toBe(400);
    expect(JSON.stringify(extraField.data)).not.toContain(buyerNameMarker);

    // Amount below minAmountMinor -> 422 AMOUNT_OUT_OF_RANGE.
    const tooSmall = await g.request(fx.token, 'payments', 'POST', guest1, {
      scope: 'OWN',
      amountMinor: 1000,
      buyer: { name: buyerNameMarker, email: buyerEmailMarker },
      buyerConsent: true,
    });
    expect(tooSmall.status).toBe(422);
    expect(tooSmall.data).toEqual({ statusCode: 422, message: 'AMOUNT_OUT_OF_RANGE' });

    // Valid start with Idempotency-Key -> 201 CREATED; replay returns same; different body -> 409.
    const payKey = randomUUID();
    const started = await g.request(
      fx.token,
      'payments',
      'POST',
      guest1,
      {
        scope: 'OWN',
        amountMinor: 10000,
        buyer: { name: buyerNameMarker, email: buyerEmailMarker },
        buyerConsent: true,
      },
      payKey,
    );
    expect(started.status).toBe(201);
    expect(started.data).toMatchObject({
      state: 'CREATED',
      scope: 'OWN',
      amountMinor: 10000,
      currency: 'TRY',
      redirect: null,
      cancelRequested: false,
    });
    expect(started.data.returnCode).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(JSON.stringify(started.data)).not.toContain(buyerNameMarker);
    expect(JSON.stringify(started.data)).not.toContain(buyerEmailMarker);

    const replayed = await g.request(
      fx.token,
      'payments',
      'POST',
      guest1,
      {
        scope: 'OWN',
        amountMinor: 10000,
        buyer: { name: buyerNameMarker, email: buyerEmailMarker },
        buyerConsent: true,
      },
      payKey,
    );
    expect(replayed.status).toBe(201);
    expect(replayed.data.id).toBe(started.data.id);

    const keyReused = await g.request(
      fx.token,
      'payments',
      'POST',
      guest1,
      {
        scope: 'OWN',
        amountMinor: 12000,
        buyer: { name: buyerNameMarker, email: buyerEmailMarker },
        buyerConsent: true,
      },
      payKey,
    );
    expect(keyReused.status).toBe(409);
    expect(keyReused.data).toEqual({ statusCode: 409, message: 'REQUEST_KEY_REUSED' });

    // GET /payments/:id + ETag 304 + other visit -> 404.
    const read1 = await g.request(fx.token, `payments/${started.data.id}`, 'GET', guest1);
    expect(read1.status).toBe(200);
    expect(read1.data.redirect).toBeNull();
    const payEtag = read1.headers.get('etag') ?? '';
    const read304 = await fetch(`${api.origin}/v1/q/${fx.token}/payments/${started.data.id}`, {
      headers: { Authorization: 'Bearer ' + guest1, 'If-None-Match': payEtag },
    });
    expect(read304.status).toBe(304);
    const otherVisitRead = await g.request(
      fx.tokens.masa2!,
      `payments/${started.data.id}`,
      'GET',
      otherVisitGuest,
    );
    expect(otherVisitRead.status).toBe(404);

    // GET /v1/pay/:returnCode without a session on the device: the state alone (finding 4 of the
    // G2b review, ledger.payment_by_return; was 401 SESSION_REQUIRED). One header alone stays 401.
    const noAuthReturn = await fetch(`${api.origin}/v1/pay/${started.data.returnCode}`);
    expect(noAuthReturn.status).toBe(200);
    expect(await noAuthReturn.json()).toEqual({
      state: 'CREATED',
      amountMinor: 10000,
      currency: 'TRY',
      expiresAt: started.data.expiresAt,
      version: started.data.version,
    });
    const halfSession = await fetch(`${api.origin}/v1/pay/${started.data.returnCode}`, {
      headers: { Authorization: 'Bearer ' + guest1 },
    });
    expect(halfSession.status).toBe(401);
    const badCodeReturn = await fetch(`${api.origin}/v1/pay/short`, {
      headers: { Authorization: 'Bearer ' + guest1, 'X-QR-Token': fx.token },
    });
    expect(badCodeReturn.status).toBe(400);
    const okReturn = await fetch(`${api.origin}/v1/pay/${started.data.returnCode}`, {
      headers: { Authorization: 'Bearer ' + guest1, 'X-QR-Token': fx.token },
    });
    expect(okReturn.status).toBe(200);
    const returnBody = await okReturn.json();
    expect(returnBody).toEqual({
      id: started.data.id,
      version: started.data.version,
      state: 'CREATED',
      amountMinor: 10000,
      currency: 'TRY',
      createdAt: started.data.createdAt,
      expiresAt: started.data.expiresAt,
      cancelRequested: false,
    });
    expect(JSON.stringify(returnBody)).not.toContain(fx.token);
    const return304 = await fetch(`${api.origin}/v1/pay/${started.data.returnCode}`, {
      headers: {
        Authorization: 'Bearer ' + guest1,
        'X-QR-Token': fx.token,
        'If-None-Match': okReturn.headers.get('etag') ?? '',
      },
    });
    expect(return304.status).toBe(304);

    // POST /v1/pay/:returnCode ignores form POST body & Host, answers 303 to configured storefront.
    const postReturn = await fetch(`${api.origin}/v1/pay/${started.data.returnCode}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Host: 'attacker.example',
      },
      body: 'mdStatus=1&token=provider-post-body',
      redirect: 'manual',
    });
    expect(postReturn.status).toBe(303);
    expect(postReturn.headers.get('location')).toBe(
      `${STOREFRONT_ORIGIN}/odeme/${started.data.returnCode}`,
    );

    // Cancel: same table's other guest gets 404 (decision 57); initiator cancels immediately.
    const cancelByOther = await g.request(
      fx.token,
      `payments/${started.data.id}/cancel`,
      'POST',
      guest2,
    );
    expect(cancelByOther.status).toBe(404);
    const cancelled = await g.request(
      fx.token,
      `payments/${started.data.id}/cancel`,
      'POST',
      guest1,
    );
    expect(cancelled.status).toBe(200);
    expect(cancelled.data.state).toBe('CANCELLED');

    // Buyer markers and returnCode never appear in API logs.
    const allLogs = JSON.stringify(api.logs);
    expect(allLogs).not.toContain(buyerNameMarker);
    expect(allLogs).not.toContain(buyerEmailMarker);
    expect(allLogs).not.toContain(started.data.returnCode);
  });
});
