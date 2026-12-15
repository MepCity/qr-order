import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { HookEnvelope } from '../../src/service.js';
import { ORDER, SECRET, TOKEN, bound } from './iyzico-support.js';

describe('verify (X-IYZ-SIGNATURE-V3, HPP format)', () => {
  const body = (paymentId = '22483975', extra = '') =>
    `{"paymentConversationId":"${ORDER}","merchantId":3382172,"token":"${TOKEN}","status":"SUCCESS",` +
    `"iyziReferenceCode":"77e1635c","iyziEventType":"CHECKOUT_FORM_AUTH","iyziEventTime":1721825036103,` +
    `"iyziPaymentId":${paymentId}${extra}}`;
  const header = (paymentId = '22483975', status = 'SUCCESS') =>
    createHmac('sha256', SECRET)
      .update(SECRET + 'CHECKOUT_FORM_AUTH' + paymentId + TOKEN + ORDER + status)
      .digest('hex');
  const envelope = (raw: string, signature?: string): HookEnvelope => ({
    headers: signature === undefined ? {} : { 'x-iyz-signature-v3': signature },
    body: Buffer.from(raw),
  });
  const provider = bound([]).provider;

  it('accepts a valid notification', () => {
    expect(provider.verify(envelope(body(), header()))).toEqual({
      kind: 'valid',
      event: {
        reference: TOKEN,
        orderCode: ORDER,
        state: 'CAPTURED',
        amountMinor: null,
        currency: null,
        occurredAt: new Date(1721825036103),
      },
    });
    expect(provider.verify(envelope(body(), header().toUpperCase())).kind).toBe('valid');
  });

  it('maps FAILURE to FAILED and any other status to PENDING', () => {
    const failed = body().replace('"SUCCESS"', '"FAILURE"');
    expect(provider.verify(envelope(failed, header('22483975', 'FAILURE')))).toMatchObject({
      event: { state: 'FAILED' },
    });
    const init = body().replace('"SUCCESS"', '"INIT_BANK_TRANSFER"');
    expect(provider.verify(envelope(init, header('22483975', 'INIT_BANK_TRANSFER')))).toMatchObject(
      {
        event: { state: 'PENDING' },
      },
    );
  });

  it('refuses a missing or wrong signature, and a tampered field', () => {
    expect(provider.verify(envelope(body()))).toEqual({ kind: 'invalid', reason: 'BAD_SIGNATURE' });
    expect(provider.verify(envelope(body(), 'f'.repeat(64)))).toEqual({
      kind: 'invalid',
      reason: 'BAD_SIGNATURE',
    });
    const tampered = body().replace('"SUCCESS"', '"FAILURE"');
    expect(provider.verify(envelope(tampered, header()))).toEqual({
      kind: 'invalid',
      reason: 'BAD_SIGNATURE',
    });
    const otherOrder = body().replace(`"${ORDER}"`, '"ORD-9"');
    expect(provider.verify(envelope(otherOrder, header())).kind).toBe('invalid');
  });

  it('signs a payment id beyond 2^53 by its exact text', () => {
    const big = '22483975123456789012';
    expect(provider.verify(envelope(body(big), header(big))).kind).toBe('valid');
    // The float rounding of the same number does not verify.
    expect(provider.verify(envelope(body(big), header(String(Number(big)))))).toEqual({
      kind: 'invalid',
      reason: 'BAD_SIGNATURE',
    });
    expect(provider.verify(envelope(body('"22483975"'), header())).kind).toBe('valid');
  });

  it('refuses a malformed body', () => {
    for (const raw of [
      'not json',
      '[]',
      body().replace('"iyziEventType"', '"other"'),
      body().replace(`"token":"${TOKEN}"`, '"token":5'),
      body('1.5'),
    ])
      expect(provider.verify(envelope(raw, header()))).toEqual({
        kind: 'invalid',
        reason: 'MALFORMED',
      });
    // An absurd event time is dropped, not trusted.
    const odd = body().replace('1721825036103', '99');
    expect(provider.verify(envelope(odd, header()))).toMatchObject({
      event: { occurredAt: null },
    });
  });
});
