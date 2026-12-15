import { describe, expect, it } from 'vitest';
import { classifyRetrieve } from '../../src/service.js';
import { parseIyzicoJson } from '../../src/iyzico/protocol.js';
import {
  BUYER,
  ORDER,
  PAGE,
  SECRET,
  START,
  TOKEN,
  bound,
  failure,
  initialized,
  retrieved,
  sign,
} from './iyzico-support.js';

describe('start (Checkout Form initialize)', () => {
  it('sends the documented body and opens the hosted page', async () => {
    const t = bound([{ body: initialized() }]);
    expect(await t.provider.start(START)).toEqual({
      kind: 'opened',
      reference: TOKEN,
      redirect: { kind: 'url', url: PAGE },
    });
    expect(t.seen).toHaveLength(1);
    expect(t.seen[0]?.method).toBe('POST');
    expect(JSON.parse(t.seen[0]?.body ?? '')).toEqual({
      locale: 'tr',
      conversationId: ORDER,
      price: '123.45',
      paidPrice: '123.45',
      currency: 'TRY',
      basketId: ORDER,
      paymentGroup: 'PRODUCT',
      callbackUrl: 'https://shop.example/odeme/abc',
      enabledInstallments: [1],
      buyer: {
        id: ORDER,
        name: 'Ada',
        surname: 'Lovelace',
        identityNumber: '74300864791',
        email: 'ada@example.com',
        gsmNumber: '+905551234567',
        registrationAddress: 'Deneme Mah. 1',
        city: 'Istanbul',
        country: 'Turkey',
      },
      billingAddress: {
        contactName: 'Ada Lovelace',
        city: 'Istanbul',
        country: 'Turkey',
        address: 'Deneme Mah. 1',
      },
      basketItems: [
        {
          id: ORDER,
          name: 'Siparis ' + ORDER,
          category1: 'Yiyecek ve Icecek',
          itemType: 'VIRTUAL',
          price: '123.45',
        },
      ],
    });
    // Neither the buyer's IP nor a shipping address is sent.
    expect(t.seen[0]?.body).not.toContain('shippingAddress');
    expect(t.seen[0]?.body).not.toContain('"ip"');
  });

  it('accepts an answer without a signature', async () => {
    const t = bound([{ body: initialized({ signature: undefined }) }]);
    expect((await t.provider.start(START)).kind).toBe('opened');
  });

  it.each([
    ['name', { name: '' }, 'BUYER_NAME'],
    ['surname', { surname: undefined }, 'BUYER_SURNAME'],
    ['email', { email: 'not-an-email' }, 'BUYER_EMAIL'],
    ['long email', { email: 'a'.repeat(95) + '@x.com' }, 'BUYER_EMAIL'],
    ['phone without +', { phone: '05551234567' }, 'BUYER_PHONE'],
    ['short phone', { phone: '+90 555' }, 'BUYER_PHONE'],
    ['long phone', { phone: '+1234567890123456' }, 'BUYER_PHONE'],
    ['phone letters', { phone: '+90555abc4567' }, 'BUYER_PHONE'],
    ['short identity', { identityNumber: '1234' }, 'BUYER_IDENTITY_NUMBER'],
    ['long identity', { identityNumber: '1'.repeat(51) }, 'BUYER_IDENTITY_NUMBER'],
    ['address', { address: '   ' }, 'BUYER_ADDRESS'],
    ['city', { city: undefined }, 'BUYER_CITY'],
    ['country', { country: '' }, 'BUYER_COUNTRY'],
  ])('refuses a missing or invalid %s without calling iyzico', async (_name, change, code) => {
    const t = bound([]);
    const buyer: Record<string, string | undefined> = { ...BUYER, ...change };
    for (const key of Object.keys(buyer)) if (buyer[key] === undefined) delete buyer[key];
    expect(await t.provider.start({ ...START, buyer })).toEqual({ kind: 'refused', code });
    expect(t.seen).toHaveLength(0);
  });

  it('refuses a currency or an amount iyzico does not take, without a call', async () => {
    const t = bound([]);
    expect(await t.provider.start({ ...START, currency: 'JPY' })).toEqual({
      kind: 'refused',
      code: 'CURRENCY_UNSUPPORTED',
    });
    for (const amountMinor of [0, -5, 10_000_000, 1.5])
      expect(await t.provider.start({ ...START, amountMinor })).toEqual({
        kind: 'refused',
        code: 'AMOUNT_OUT_OF_RANGE',
      });
    expect(t.seen).toHaveLength(0);
    const ok = bound([{ body: initialized() }]);
    await ok.provider.start({ ...START, amountMinor: 9_999_999, currency: 'EUR' });
    expect(JSON.parse(ok.seen[0]?.body ?? '')).toMatchObject({
      price: '99999.99',
      currency: 'EUR',
    });
  });

  it('turns a failure envelope into a refusal, on any HTTP status', async () => {
    for (const status of [200, 400])
      expect(await bound([{ status, body: failure('5062') }]).provider.start(START)).toEqual({
        kind: 'refused',
        code: 'IYZICO_5062',
      });
    expect(await bound([{ body: failure(1000) }]).provider.start(START)).toEqual({
      kind: 'refused',
      code: 'IYZICO_1000',
    });
  });

  it.each([
    ['a wrong signature', { body: initialized({ signature: sign(ORDER, 'other') }) }, 'malformed'],
    ['a signature of another kind', { body: initialized({ signature: 5 }) }, 'malformed'],
    ['no token', { body: initialized({ token: undefined }) }, 'malformed'],
    ['no page', { body: initialized({ paymentPageUrl: undefined }) }, 'malformed'],
    ['another conversation', { body: initialized({ conversationId: 'X' }) }, 'malformed'],
    ['a failure without code', { body: { status: 'failure' } }, 'malformed'],
    ['a body that is not JSON', { body: '<html>oops</html>' }, 'malformed'],
    ['a shapeless JSON body', { body: { ok: true } }, 'malformed'],
    ['a 5xx without envelope', { status: 502, body: 'Bad gateway' }, 'unavailable'],
  ])('answers unknown for %s', async (_name, answer, reason) => {
    expect(await bound([answer]).provider.start(START)).toEqual({ kind: 'unknown', reason });
  });

  it.each([
    ['live page', 'https://cpp.iyzipay.com?token=x'],
    ['another host', 'https://evil.example/?token=x'],
    ['http', 'http://sandbox-cpp.iyzipay.com?token=x'],
    ['credentials', 'https://u:p@sandbox-cpp.iyzipay.com?token=x'],
    ['port', 'https://sandbox-cpp.iyzipay.com:8443?token=x'],
    ['pay with iyzico page', 'https://sandbox-ode.iyzico.com/?token=x'],
  ])('refuses to send the guest to a %s', async (_name, url) => {
    const t = bound([{ body: initialized({ paymentPageUrl: url }) }]);
    expect(await t.provider.start(START)).toEqual({ kind: 'unknown', reason: 'refused_host' });
  });

  it('maps transport problems like the simulator adapter', async () => {
    expect(await bound(['timeout']).provider.start(START)).toEqual({
      kind: 'unknown',
      reason: 'timeout',
    });
    expect(await bound(['reset']).provider.start(START)).toEqual({
      kind: 'unknown',
      reason: 'network',
    });
    expect(await bound(['refused']).provider.start(START)).toEqual({
      kind: 'not_sent',
      reason: 'network',
    });
    // A redirect is never followed: the request reached iyzico.
    expect(await bound([{ status: 302, body: '' }]).provider.start(START)).toEqual({
      kind: 'unknown',
      reason: 'redirect',
    });
  });
});

describe('fetch (retrieve by token)', () => {
  const ref = { orderCode: ORDER, reference: TOKEN };
  const fetchWith = (body: string | object, status = 200) =>
    bound([{ status, body }]).provider.fetch(ref);

  it('asks with our order code and token', async () => {
    const t = bound([{ body: retrieved() }]);
    await t.provider.fetch(ref);
    expect(t.seen[0]?.url).toBe(
      'https://sandbox-api.iyzipay.com/payment/iyzipos/checkoutform/auth/ecom/detail',
    );
    expect(JSON.parse(t.seen[0]?.body ?? '')).toEqual({
      locale: 'tr',
      conversationId: ORDER,
      token: TOKEN,
    });
  });

  it('maps SUCCESS with fraud status 1 to CAPTURED for the price', async () => {
    expect(await fetchWith(retrieved())).toEqual({
      kind: 'payment',
      state: 'CAPTURED',
      reference: TOKEN,
      orderCode: ORDER,
      amountMinor: 12345,
      currency: 'TRY',
      capturedAt: new Date(1765800000000),
    });
    // Price is what counts even if paidPrice differs (impossible with one instalment).
    expect(
      await fetchWith(
        retrieved({
          price: '5.20000000',
          paidPrice: '5.72000000',
          signedPrice: '5.2',
          signedPaid: '5.72',
        }),
      ),
    ).toMatchObject({ state: 'CAPTURED', amountMinor: 520 });
  });

  it.each([
    [{ paymentStatus: 'SUCCESS', fraudStatus: 0 }, 'PENDING'],
    [{ paymentStatus: 'SUCCESS', fraudStatus: -1 }, 'FAILED'],
    [{ paymentStatus: 'FAILURE', fraudStatus: 1 }, 'FAILED'],
    [{ paymentStatus: 'INIT_THREEDS' }, 'PENDING'],
    [{ paymentStatus: 'CALLBACK_THREEDS' }, 'PENDING'],
    [{ paymentStatus: 'INIT_BANK_TRANSFER' }, 'PENDING'],
    [{ paymentStatus: 'SOMETHING_NEW' }, 'PENDING'],
  ])('maps %o to %s', async (fields, state) => {
    expect(await fetchWith(retrieved(fields))).toEqual({
      kind: 'payment',
      state,
      reference: TOKEN,
      orderCode: ORDER,
    });
  });

  it('refuses an unknown fraud status or a price that is not money', async () => {
    expect(await fetchWith(retrieved({ fraudStatus: 2 }))).toEqual({
      kind: 'unknown',
      reason: 'malformed',
    });
    expect(
      await fetchWith(retrieved({ price: '1.234', signedPrice: '1.234', signature: null })),
    ).toEqual({ kind: 'unknown', reason: 'malformed' });
  });

  it('verifies the signature over numbers without trailing zeros; absent is tolerated', async () => {
    expect(
      await fetchWith(
        retrieved({
          price: '5.20000000',
          signedPrice: '5.2',
          signedPaid: '5.2',
          paidPrice: '5.20000000',
        }),
      ),
    ).toMatchObject({ amountMinor: 520 });
    // Signed with the zeros kept: not what iyzico signs.
    expect(
      await fetchWith(
        retrieved({
          price: '5.20000000',
          paidPrice: '5.20000000',
          signedPrice: '5.20000000',
          signedPaid: '5.20000000',
        }),
      ),
    ).toEqual({ kind: 'unknown', reason: 'malformed' });
    expect(await fetchWith(retrieved({ signature: 'f'.repeat(64) }))).toEqual({
      kind: 'unknown',
      reason: 'malformed',
    });
    expect(await fetchWith(retrieved({ signature: null }))).toMatchObject({ state: 'CAPTURED' });
  });

  it('refuses an answer about another order or token', async () => {
    for (const fields of [{ conversationId: 'ORD-2' }, { basketId: 'ORD-2' }, { token: 'tok-2' }])
      expect(await fetchWith(retrieved(fields))).toEqual({ kind: 'unknown', reason: 'malformed' });
  });

  it('maps failure codes: 5087 and 5086 not found, anything else unknown', async () => {
    expect(await fetchWith(failure('5087'), 400)).toEqual({ kind: 'not_found' });
    expect(await fetchWith(failure(5086))).toEqual({ kind: 'not_found' });
    expect(await fetchWith(failure('5099'))).toEqual({ kind: 'unknown', reason: 'malformed' });
    // The probe sees the code of an unknown failure.
    expect(classifyRetrieve(failure('5099'), { orderCode: ORDER, token: TOKEN }, SECRET)).toEqual({
      kind: 'malformed',
      why: 'FAILURE_CODE',
      errorCode: '5099',
    });
    expect(classifyRetrieve(failure('9999'), { orderCode: ORDER, token: TOKEN }, SECRET)).toEqual({
      kind: 'malformed',
      why: 'FAILURE_CODE',
      errorCode: '9999',
    });
    // 5122: no completed payment for the token (observed in the test account).
    expect(await fetchWith(failure('5122'))).toEqual({ kind: 'not_found' });
    expect(classifyRetrieve(failure('5122'), { orderCode: ORDER, token: TOKEN }, SECRET)).toEqual({
      kind: 'not_found',
      errorCode: '5122',
    });
    expect(
      classifyRetrieve(parseIyzicoJson(retrieved()), { orderCode: ORDER, token: TOKEN }, SECRET),
    ).toMatchObject({ kind: 'payment' });
  });

  it('answers unknown for transport problems and shapeless bodies', async () => {
    expect(await bound(['timeout']).provider.fetch(ref)).toEqual({
      kind: 'unknown',
      reason: 'timeout',
    });
    expect(await fetchWith('nope', 503)).toEqual({ kind: 'unknown', reason: 'unavailable' });
    expect(await fetchWith('nope')).toEqual({ kind: 'unknown', reason: 'malformed' });
  });

  it('cannot cancel: answers the payment as it is', async () => {
    const t = bound([{ body: retrieved({ paymentStatus: 'INIT_THREEDS' }) }]);
    expect(t.adapter.capabilities).toMatchObject({ cancel: false, resumeSession: false });
    expect(await t.provider.cancel(ref)).toEqual({
      kind: 'not_cancellable',
      status: { kind: 'payment', state: 'PENDING', reference: TOKEN, orderCode: ORDER },
    });
    expect(await bound([{ body: failure('5087') }]).provider.cancel(ref)).toEqual({
      kind: 'not_found',
    });
    expect(await bound(['timeout']).provider.cancel(ref)).toEqual({
      kind: 'unknown',
      reason: 'timeout',
    });
  });
});
