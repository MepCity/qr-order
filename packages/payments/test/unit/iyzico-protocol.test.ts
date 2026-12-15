import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  BUYER_FIELDS,
  HOOK_PROFILES,
  IYZICO_HOOK_PROFILE,
  parseIyzicoCredential,
  requiredBuyerFields,
} from '../../src/index.js';
import {
  authHeaders,
  decimalToMinor,
  minorToDecimal,
  parseIyzicoJson,
  plainDecimal,
  text,
} from '../../src/iyzico/protocol.js';
import {
  DEFAULT_CALLBACK,
  REDACTED,
  parseProbeArgs,
  redact,
  sandboxKey,
} from '../../src/iyzico/probe-support.js';
import { IyzicoAdapter } from '../../src/service.js';
import {
  API_KEY,
  RANDOM_KEY,
  SECRET,
  START,
  bound,
  credential,
  initialized,
} from './iyzico-support.js';

describe('IYZWSv2 request authentication', () => {
  it('matches a fixed vector computed from the documented formula', () => {
    const randomKey = '123456789';
    const path = '/payment/bin/check';
    const body = '{"locale":"tr","conversationId":"123456789","binNumber":"554960"}';
    const secret = 'sandbox-secret';
    const apiKey = 'sandbox-api';
    // Step 1: payload = randomKey + uri path + request body, no separators.
    const payload = '123456789' + '/payment/bin/check' + body;
    // Step 2: signature = lower-case hex HMAC-SHA-256 of the payload under the secret key.
    const signature = createHmac('sha256', 'sandbox-secret').update(payload, 'utf8').digest('hex');
    // Step 3: base64 of "apiKey:<key>&randomKey:<rnd>&signature:<sig>", after "IYZWSv2 ".
    const expected =
      'IYZWSv2 ' +
      Buffer.from(`apiKey:sandbox-api&randomKey:123456789&signature:${signature}`).toString(
        'base64',
      );
    const headers = authHeaders({ apiKey, secretKey: secret }, path, body, randomKey);
    expect(headers).toEqual({
      authorization: expected,
      'content-type': 'application/json',
      accept: 'application/json',
      'x-iyzi-rnd': '123456789',
      'x-iyzi-client-version': 'qr-platform-1',
    });
  });

  it('signs the sent body byte for byte, and a GET by its path only', async () => {
    const t = bound([{ body: initialized() }]);
    await t.provider.start(START);
    const call = t.seen[0];
    if (!call?.body) throw new Error('no call');
    const path = '/payment/iyzipos/checkoutform/initialize/auth/ecom';
    expect(call.url).toBe('https://sandbox-api.iyzipay.com' + path);
    const signature = createHmac('sha256', SECRET)
      .update(RANDOM_KEY + path + call.body)
      .digest('hex');
    const decoded = Buffer.from(
      (call.headers.authorization ?? '').slice('IYZWSv2 '.length),
      'base64',
    ).toString('utf8');
    expect(decoded).toBe(`apiKey:${API_KEY}&randomKey:${RANDOM_KEY}&signature:${signature}`);
    expect(call.headers['x-iyzi-rnd']).toBe(RANDOM_KEY);

    const r = bound([{ body: { status: 'success', payments: [] } }], { reporting: true });
    await r.provider.fetch({ orderCode: 'ORD-1', reference: null });
    const get = r.seen[0];
    expect(get?.method).toBe('GET');
    expect(get?.url).toBe(
      'https://sandbox-api.iyzipay.com/v2/reporting/payment/details?paymentConversationId=ORD-1',
    );
    expect(get?.body).toBeUndefined();
    const getSignature = createHmac('sha256', SECRET)
      .update(RANDOM_KEY + '/v2/reporting/payment/details')
      .digest('hex');
    expect(
      Buffer.from((get?.headers.authorization ?? '').slice(8), 'base64').toString('utf8'),
    ).toBe(`apiKey:${API_KEY}&randomKey:${RANDOM_KEY}&signature:${getSignature}`);
  });
});

describe('money as decimal strings', () => {
  it('writes minor units with two decimals by string arithmetic', () => {
    expect(minorToDecimal(12345)).toBe('123.45');
    expect(minorToDecimal(100)).toBe('1.00');
    expect(minorToDecimal(5)).toBe('0.05');
    expect(minorToDecimal(0)).toBe('0.00');
    expect(minorToDecimal(9_999_999)).toBe('99999.99');
    expect(minorToDecimal(Number.MAX_SAFE_INTEGER)).toBe('90071992547409.91');
    for (const bad of [-1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1])
      expect(() => minorToDecimal(bad)).toThrow(RangeError);
  });

  it('reads plain decimals to whole minor units only', () => {
    expect(decimalToMinor('5.20000000')).toBe(520);
    expect(decimalToMinor('5.2')).toBe(520);
    expect(decimalToMinor('5')).toBe(500);
    expect(decimalToMinor('0.01')).toBe(1);
    expect(decimalToMinor('123.45')).toBe(12345);
    expect(decimalToMinor('0')).toBe(0);
    for (const bad of [
      '5.201',
      '5.123456789',
      '1e2',
      '-5.20',
      '+5',
      '05.20',
      '5.',
      '.5',
      '',
      ' 5',
      '5,20',
      'NaN',
      '90071992547409.92',
      '1.000000001',
    ])
      expect(decimalToMinor(bad), bad).toBeNull();
  });

  it('strips trailing zeros as iyzico signs numbers', () => {
    expect(plainDecimal('5.20000000')).toBe('5.2');
    expect(plainDecimal('50.00')).toBe('50');
    expect(plainDecimal('10.510')).toBe('10.51');
    expect(plainDecimal('100')).toBe('100');
    expect(plainDecimal('0E-8')).toBe('0');
    expect(plainDecimal('0.00')).toBe('0');
    expect(plainDecimal('5.2E+1')).toBe('52');
    expect(plainDecimal('520E-2')).toBe('5.2');
    expect(plainDecimal('abc')).toBeNull();
  });

  it('keeps the exact text of JSON numbers', () => {
    const json = parseIyzicoJson('{"a":5.20000000,"b":22483975123456789012,"c":"x"}');
    expect(text(json?.a)).toBe('5.20000000');
    expect(text(json?.b)).toBe('22483975123456789012');
    expect(text(json?.c)).toBe('x');
    expect(parseIyzicoJson('[1]')).toBeNull();
    expect(parseIyzicoJson('<html>')).toBeNull();
  });
});

describe('iyzico credential and buyer fields', () => {
  it('reads exactly two sandbox keys', () => {
    expect(parseIyzicoCredential(credential())).toEqual({ apiKey: API_KEY, secretKey: SECRET });
    const json = (value: unknown) => Buffer.from(JSON.stringify(value));
    for (const bad of [
      json({ merchantId: 'live-key', secret: SECRET }),
      json({ merchantId: API_KEY, secret: 'live-secret' }),
      json({ merchantId: API_KEY }),
      json({ merchantId: API_KEY, secret: SECRET, extra: 1 }),
      json({ merchantId: '', secret: SECRET }),
      json({ merchantId: 'sandbox-' + 'x'.repeat(121), secret: SECRET }),
      json({ merchantId: 5, secret: SECRET }),
      json([API_KEY, SECRET]),
      Buffer.from('not json'),
    ])
      expect(parseIyzicoCredential(bad)).toBeNull();
    // 128 characters is the limit.
    expect(
      parseIyzicoCredential(json({ merchantId: 'sandbox-' + 'x'.repeat(120), secret: SECRET })),
    ).not.toBeNull();
    // No LIVE adapter: a LIVE credential is never this adapter's.
    expect(parseIyzicoCredential(credential(), 'LIVE')).toBeNull();
  });

  it('requires all eight buyer fields, TEST only', () => {
    expect(BUYER_FIELDS).toEqual([
      'name',
      'surname',
      'email',
      'phone',
      'identityNumber',
      'address',
      'city',
      'country',
    ]);
    // The mode is required (G4a-fix E): no default that could hide a LIVE account.
    expect(requiredBuyerFields('IYZICO', credential(), 'TEST')).toEqual(BUYER_FIELDS);
    expect(requiredBuyerFields('IYZICO', credential(), 'LIVE')).toBeNull();
    expect(requiredBuyerFields('IYZICO', credential('live-key', 'live-secret'), 'TEST')).toBeNull();
    expect(requiredBuyerFields('PAYTR', credential(), 'TEST')).toBeNull();
    const adapter = new IyzicoAdapter();
    expect(adapter.requiredBuyerFields(credential())).toEqual(BUYER_FIELDS);
    expect(adapter.bind(credential('live-key'), 'a')).toBeNull();
  });

  it('answers notifications as its profile says', () => {
    const adapter = new IyzicoAdapter();
    expect(HOOK_PROFILES.IYZICO).toBe(IYZICO_HOOK_PROFILE);
    expect(adapter.acknowledge()).toEqual(IYZICO_HOOK_PROFILE.reply);
    expect(IYZICO_HOOK_PROFILE).toMatchObject({
      headers: ['x-iyz-signature-v3'],
      reply: { status: 200, body: 'OK' },
      bodyLimit: 8 * 1024,
    });
  });
});

describe('iyzico probe, pure parts', () => {
  it('parses its arguments', () => {
    expect(parseProbeArgs(['--out', 'r.json'])).toEqual({
      callback: DEFAULT_CALLBACK,
      out: 'r.json',
      refund: false,
      noWait: false,
    });
    expect(
      parseProbeArgs(['--', '--out', 'r.json', '--callback', 'https://x.test/cb', '--refund']),
    ).toEqual({ callback: 'https://x.test/cb', out: 'r.json', refund: true, noWait: false });
    expect(parseProbeArgs(['--out', 'r.json', '--no-wait'])).toMatchObject({ noWait: true });
    for (const bad of [
      [],
      ['--out'],
      ['--out', '--refund'],
      ['--out', 'r.json', '--callback', 'http://x.test'],
      ['--out', 'r.json', '--callback', 'nope'],
      ['--out', 'r.json', '--secret', 'x'],
      ['--out', 'r.json', '--refund', '--no-wait'],
    ])
      expect(parseProbeArgs(bad)).toHaveProperty('error');
  });

  it('accepts sandbox keys only', () => {
    expect(sandboxKey('sandbox-abc')).toBe(true);
    expect(sandboxKey('abc')).toBe(false);
    expect(sandboxKey('sandbox-a b')).toBe(false);
  });

  it('redacts keys and card data from what it writes', () => {
    const report = redact(
      {
        status: 'success',
        echo: `apiKey:${API_KEY}`,
        binNumber: '552879',
        LastFourDigits: '0008',
        cardHolderName: 'A',
        nested: [{ cardUserKey: 'k', price: 1, note: `x${SECRET}y` }],
        [SECRET]: 'key named after the secret',
      },
      [API_KEY, SECRET],
    );
    expect(report).toEqual({
      status: 'success',
      echo: REDACTED,
      nested: [{ price: 1, note: REDACTED }],
    });
    expect(JSON.stringify(report)).not.toContain(SECRET);
    expect(JSON.stringify(report)).not.toContain(API_KEY);
  });
});
