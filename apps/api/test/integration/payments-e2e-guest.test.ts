import { describe, expect, it } from 'vitest';
import { useE2eStack } from './payments-e2e-support.js';

/** Guest payments end to end: HTTP, the simulator and the payments service --once. */
describe('payments end-to-end: guest payments through HTTP + simulator + payments service --once', () => {
  const e2e = useE2eStack();
  const {
    runPaymentsOnce,
    simControl,
    adminReq,
    guestReq,
    refFromRedirect,
    makeVenue,
    placeOrder,
  } = e2e;

  it('pays OWN rounds, split amount and whole TABLE via simulator; settles rounds and updates bill & panel', async () => {
    const v = await makeVenue();
    const token = v.points.paylater!.token;
    const g1 = (await guestReq(token, 'POST', 'sessions')).data.token as string;
    const g2 = (await guestReq(token, 'POST', 'sessions')).data.token as string;

    await placeOrder(token, g1, 'PAY_LATER', 'latte'); // 10000
    await placeOrder(token, g2, 'PAY_LATER', 'cake'); // 15000

    // Guest 1 pays own rounds (10000).
    const ownStart = await guestReq(token, 'POST', 'payments', g1, { scope: 'OWN' });
    expect(ownStart.status).toBe(201);
    expect(ownStart.data.state).toBe('CREATED');
    await runPaymentsOnce();

    const ownPending = await guestReq(token, 'GET', `payments/${ownStart.data.id}`, g1);
    expect(ownPending.data.state).toBe('PENDING');
    expect(ownPending.data.redirect?.url).toContain(e2e.simOrigin);
    await simControl('POST', `/control/sessions/${refFromRedirect(ownPending.data)}/complete`, {
      scenario: 'SUCCESS',
    });
    await runPaymentsOnce();

    const ownDone = await guestReq(token, 'GET', `payments/${ownStart.data.id}`, g1);
    expect(ownDone.data.state).toBe('CAPTURED');
    expect(ownDone.data.redirect).toBeNull();

    // Guest 2 splits table payment: 6000 first, then remaining 9000 with TABLE scope.
    const split1 = await guestReq(token, 'POST', 'payments', g2, {
      scope: 'TABLE',
      amountMinor: 6000,
    });
    expect(split1.status).toBe(201);
    await runPaymentsOnce();
    const split1Pending = await guestReq(token, 'GET', `payments/${split1.data.id}`, g2);
    await simControl('POST', `/control/sessions/${refFromRedirect(split1Pending.data)}/complete`, {
      scenario: 'SUCCESS',
    });
    await runPaymentsOnce();

    const billMid = await guestReq(token, 'GET', 'bill', g2);
    expect(billMid.data.tablePayableMinor).toBe(9000);
    expect(billMid.data.ownPayableMinor).toBe(9000);

    const rest = await guestReq(token, 'POST', 'payments', g2, { scope: 'TABLE' });
    expect(rest.status).toBe(201);
    expect(rest.data.amountMinor).toBe(9000);
    await runPaymentsOnce();
    const restPending = await guestReq(token, 'GET', `payments/${rest.data.id}`, g2);
    await simControl('POST', `/control/sessions/${refFromRedirect(restPending.data)}/complete`, {
      scenario: 'SUCCESS',
    });
    await runPaymentsOnce();

    const billEnd = await guestReq(token, 'GET', 'bill', g1);
    expect(billEnd.data.tablePayableMinor).toBe(0);
    expect(billEnd.data.ownPayableMinor).toBe(0);

    const list = await adminReq('GET', `branches/${v.branchId}/payments`, v.cookie);
    expect(list.status).toBe(200);
    expect(list.data.items).toHaveLength(3);
    expect(list.data.items.every((p: { state: string }) => p.state === 'CAPTURED')).toBe(true);

    // Visit detail exposes updated payableMinor = 0 and provider settlements.
    const visits = await adminReq('GET', `branches/${v.branchId}/visits`, v.cookie);
    const visitId = visits.data.visits[0].id as string;
    const visitDetail = await adminReq('GET', `visits/${visitId}`, v.cookie);
    expect(visitDetail.status).toBe(200);
    expect(visitDetail.data.payableMinor).toBe(0);
    expect(visitDetail.data.rounds[0].settlements).toHaveLength(1);
    expect(visitDetail.data.rounds[1].settlements).toHaveLength(2);
  }, 60_000);

  it('releases prepaid ONLINE orders only after capture, handles decline and cancel in CREATED & PENDING', async () => {
    const v = await makeVenue();
    const token = v.points.paynow!.token;
    const g = (await guestReq(token, 'POST', 'sessions')).data.token as string;

    // 1. Prepaid order + DECLINED -> rejected (PAYMENT_FAILED), no kitchen tickets.
    const declinedOrder = await placeOrder(token, g, 'ONLINE', 'latte');
    expect(declinedOrder.state).toBe('AWAITING_PAYMENT');
    const boardBefore = await adminReq('GET', `branches/${v.branchId}/board`, v.cookie);
    expect(boardBefore.data.tickets).toHaveLength(0);

    const pDecline = await guestReq(token, 'POST', 'payments', g, {
      scope: 'ROUND',
      roundId: declinedOrder.id,
    });
    await runPaymentsOnce();
    const pDeclinePending = await guestReq(token, 'GET', `payments/${pDecline.data.id}`, g);
    await simControl(
      'POST',
      `/control/sessions/${refFromRedirect(pDeclinePending.data)}/complete`,
      { scenario: 'DECLINED' },
    );
    await runPaymentsOnce();

    expect((await guestReq(token, 'GET', `payments/${pDecline.data.id}`, g)).data.state).toBe(
      'FAILED',
    );
    const roundsAfterDecline = (await guestReq(token, 'GET', 'rounds', g)).data.rounds;
    expect(roundsAfterDecline[0]).toMatchObject({
      id: declinedOrder.id,
      state: 'REJECTED',
      reasonCode: 'PAYMENT_FAILED',
    });
    expect(
      (await adminReq('GET', `branches/${v.branchId}/board`, v.cookie)).data.tickets,
    ).toHaveLength(0);

    // 2. Cancel in CREATED -> immediate CANCELLED, prepaid round PAYMENT_CANCELLED.
    const cancelCreatedOrder = await placeOrder(token, g, 'ONLINE', 'latte');
    const pCreated = await guestReq(token, 'POST', 'payments', g, {
      scope: 'ROUND',
      roundId: cancelCreatedOrder.id,
    });
    const cancelledNow = await guestReq(token, 'POST', `payments/${pCreated.data.id}/cancel`, g);
    expect(cancelledNow.status).toBe(200);
    expect(cancelledNow.data.state).toBe('CANCELLED');

    // 3. Cancel in PENDING -> cancelRequested: true -> service closes simulator session -> CANCELLED.
    const cancelPendingOrder = await placeOrder(token, g, 'ONLINE', 'latte');
    const pPend = await guestReq(token, 'POST', 'payments', g, {
      scope: 'ROUND',
      roundId: cancelPendingOrder.id,
    });
    await runPaymentsOnce();
    const cancelReq = await guestReq(token, 'POST', `payments/${pPend.data.id}/cancel`, g);
    expect(cancelReq.status).toBe(200);
    expect(cancelReq.data).toMatchObject({ state: 'PENDING', cancelRequested: true });
    await runPaymentsOnce();
    expect((await guestReq(token, 'GET', `payments/${pPend.data.id}`, g)).data.state).toBe(
      'CANCELLED',
    );

    // 4. Prepaid order + SUCCESS -> ACCEPTED and kitchen ticket released.
    const okOrder = await placeOrder(token, g, 'ONLINE', 'latte');
    const pOk = await guestReq(token, 'POST', 'payments', g, {
      scope: 'ROUND',
      roundId: okOrder.id,
    });
    await runPaymentsOnce();
    const pOkPending = await guestReq(token, 'GET', `payments/${pOk.data.id}`, g);
    // Still AWAITING_PAYMENT before capture.
    expect(
      (await adminReq('GET', `branches/${v.branchId}/board`, v.cookie)).data.tickets,
    ).toHaveLength(0);
    await simControl('POST', `/control/sessions/${refFromRedirect(pOkPending.data)}/complete`, {
      scenario: 'SUCCESS',
    });
    await runPaymentsOnce();
    expect(
      (await adminReq('GET', `branches/${v.branchId}/board`, v.cookie)).data.tickets,
    ).toHaveLength(1);
  }, 60_000);

  it('resolves NOTIFY_NEVER via return-code GET immediate check without waiting for expiry', async () => {
    const v = await makeVenue();
    const token = v.points.paylater!.token;
    const g = (await guestReq(token, 'POST', 'sessions')).data.token as string;
    await placeOrder(token, g, 'PAY_LATER', 'latte');

    const started = await guestReq(token, 'POST', 'payments', g, { scope: 'OWN' });
    await runPaymentsOnce();
    const pending = await guestReq(token, 'GET', `payments/${started.data.id}`, g);
    await simControl('POST', `/control/sessions/${refFromRedirect(pending.data)}/complete`, {
      scenario: 'NOTIFY_NEVER',
    });
    // Without notification or return-code check, a service cycle leaves it PENDING.
    await runPaymentsOnce();
    expect((await guestReq(token, 'GET', `payments/${started.data.id}`, g)).data.state).toBe(
      'PENDING',
    );

    // Guest lands on return page: GET /v1/pay/:returnCode triggers guest_check_payment.
    const ret1 = await fetch(`${e2e.apiOrigin}/v1/pay/${started.data.returnCode}`, {
      headers: { Authorization: 'Bearer ' + g, 'X-QR-Token': token },
    });
    expect(ret1.status).toBe(200);
    expect((await ret1.json()).state).toBe('PENDING');

    // Next service cycle asks the simulator immediately and captures it!
    await runPaymentsOnce();
    const ret2 = await fetch(`${e2e.apiOrigin}/v1/pay/${started.data.returnCode}`, {
      headers: { Authorization: 'Bearer ' + g, 'X-QR-Token': token },
    });
    expect(ret2.status).toBe(200);
    expect((await ret2.json()).state).toBe('CAPTURED');
  }, 60_000);

  it('seals buyer fields for requireBuyer merchants, clears them once opened and never logs secrets', async () => {
    const v = await makeVenue({ requireBuyer: true });
    const token = v.points.paylater!.token;
    const g = (await guestReq(token, 'POST', 'sessions')).data.token as string;
    await placeOrder(token, g, 'PAY_LATER', 'latte');

    const buyerName = 'MARKER_E2E_BUYER_7731';
    const buyerEmail = 'marker.e2e.7731@example.com';

    const bill = await guestReq(token, 'GET', 'bill', g);
    expect(bill.data.buyerFields).toEqual(['name', 'email']);

    const started = await guestReq(token, 'POST', 'payments', g, {
      scope: 'OWN',
      buyer: { name: buyerName, email: buyerEmail },
      buyerConsent: true,
    });
    expect(started.status).toBe(201);
    await runPaymentsOnce();

    const pending = await guestReq(token, 'GET', `payments/${started.data.id}`, g);
    expect(pending.data.state).toBe('PENDING');
    const simSession = (await simControl(
      'GET',
      `/control/sessions/${refFromRedirect(pending.data)}`,
    )) as { buyerGiven: boolean };
    expect(simSession.buyerGiven).toBe(true);

    // buyer_sealed is wiped from the database once the provider session opens.
    const { rows } = await e2e.suDb.query<{ buyer_sealed: Buffer | null }>(
      'SELECT buyer_sealed FROM ledger.payments WHERE id = $1',
      [started.data.id],
    );
    expect(rows[0]?.buyer_sealed).toBeNull();

    // Neither buyer markers nor merchant secret appear in API or service logs.
    const combinedLogs = JSON.stringify(e2e.apiLogs) + e2e.serviceLogs.join('\n');
    expect(combinedLogs).not.toContain(buyerName);
    expect(combinedLogs).not.toContain(buyerEmail);
    expect(combinedLogs).not.toContain(v.merchant.secret);
  }, 60_000);
});
