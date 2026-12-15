import { createHmac } from 'node:crypto';
import { IyzicoAdapter, type BoundProvider } from '../../src/service.js';

/** iyzico adapter tests: an injected fetch that answers from a script and records each call. */

export const API_KEY = 'sandbox-apikey-0123456789';
export const SECRET = 'sandbox-secret-abcdefghij';
export const ORDER = 'ORD-0001';
export const TOKEN = 'tok-1f2e3d4c-aaaa-bbbb-cccc-0123456789ab';
export const PAGE = `https://sandbox-cpp.iyzipay.com?token=${TOKEN}&lang=tr`;
export const RANDOM_KEY = 'fixedrandomkey0001';

export const credential = (merchantId = API_KEY, secret = SECRET) =>
  Buffer.from(JSON.stringify({ merchantId, secret }), 'utf8');

export interface Seen {
  readonly url: string;
  readonly method: string;
  readonly headers: Record<string, string>;
  readonly body: string | undefined;
}

export type Answer =
  { readonly status?: number; readonly body: string | object } | 'timeout' | 'refused' | 'reset';

export function script(answers: Answer[]) {
  const seen: Seen[] = [];
  const impl = (input: string | URL, init?: RequestInit): Promise<Response> => {
    seen.push({
      url: input.toString(),
      method: init?.method ?? 'GET',
      headers: { ...(init?.headers as Record<string, string>) },
      body: typeof init?.body === 'string' ? init.body : undefined,
    });
    const answer = answers.shift();
    if (answer === undefined) return Promise.reject(new Error('unexpected call'));
    if (answer === 'timeout')
      return new Promise((_, reject) =>
        init?.signal?.addEventListener('abort', () => reject(new Error('aborted'))),
      );
    if (answer === 'refused')
      return Promise.reject(
        Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }),
      );
    if (answer === 'reset')
      return Promise.reject(
        Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } }),
      );
    const body = typeof answer.body === 'string' ? answer.body : JSON.stringify(answer.body);
    return Promise.resolve(new Response(body, { status: answer.status ?? 200 }));
  };
  return { seen, impl: impl as unknown as typeof fetch, left: () => answers.length };
}

export function bound(
  answers: Answer[],
  options: { reporting?: boolean; safeRetries?: number } = {},
) {
  const fake = script(answers);
  const adapter = new IyzicoAdapter({
    reporting: options.reporting ?? false,
    randomKey: () => RANDOM_KEY,
    http: {
      fetch: fake.impl,
      timeoutMs: 80,
      safeRetries: options.safeRetries ?? 0,
      retryDelayMs: 1,
      breaker: { failureThreshold: 1000, openMs: 1000 },
    },
  });
  const provider = adapter.bind(credential(), 'account-1') as BoundProvider;
  return { ...fake, adapter, provider };
}

/** Lower-case hex HMAC-SHA-256 of `parts` joined by ':' under the test secret. */
export const sign = (...parts: string[]) =>
  createHmac('sha256', SECRET).update(parts.join(':')).digest('hex');

export const BUYER = {
  name: 'Ada',
  surname: 'Lovelace',
  email: 'ada@example.com',
  phone: '+90 555 123 45 67',
  identityNumber: '74300864791',
  address: 'Deneme Mah. 1',
  city: 'Istanbul',
  country: 'Turkey',
};

export const START = {
  orderCode: ORDER,
  amountMinor: 12345,
  currency: 'TRY',
  returnUrl: 'https://shop.example/odeme/abc',
  notifyUrl: 'https://api.example/v1/hooks/payments/x',
  sessionExpiresAt: new Date('2026-12-15T12:00:00Z'),
  buyer: BUYER,
};

export const initialized = (extra: Record<string, unknown> = {}) => ({
  status: 'success',
  locale: 'tr',
  systemTime: 1765800000000,
  conversationId: ORDER,
  token: TOKEN,
  tokenExpireTime: 1800,
  paymentPageUrl: PAGE,
  signature: sign(ORDER, TOKEN),
  ...extra,
});

/**
 * A retrieve answer as raw JSON text, so numbers keep their trailing zeros ("5.20000000"); the
 * signature is computed over the stripped forms, as iyzico documents.
 */
export function retrieved(
  fields: {
    paymentStatus?: string;
    fraudStatus?: number;
    price?: string;
    paidPrice?: string;
    signedPrice?: string;
    signedPaid?: string;
    signature?: string | null;
    conversationId?: string;
    basketId?: string;
    token?: string;
  } = {},
): string {
  const paymentStatus = fields.paymentStatus ?? 'SUCCESS';
  const price = fields.price ?? '123.45000000';
  const paidPrice = fields.paidPrice ?? price;
  const conversationId = fields.conversationId ?? ORDER;
  const basketId = fields.basketId ?? ORDER;
  const token = fields.token ?? TOKEN;
  const signature =
    fields.signature === undefined
      ? sign(
          paymentStatus,
          '22483975',
          'TRY',
          basketId,
          conversationId,
          fields.signedPaid ?? '123.45',
          fields.signedPrice ?? '123.45',
          token,
        )
      : fields.signature;
  const parts = [
    `"status":"success"`,
    `"paymentStatus":${JSON.stringify(paymentStatus)}`,
    `"paymentId":"22483975"`,
    `"conversationId":${JSON.stringify(conversationId)}`,
    `"basketId":${JSON.stringify(basketId)}`,
    `"token":${JSON.stringify(token)}`,
    `"price":${price}`,
    `"paidPrice":${paidPrice}`,
    `"currency":"TRY"`,
    `"fraudStatus":${fields.fraudStatus ?? 1}`,
    `"systemTime":1765800000000`,
    ...(signature === null ? [] : [`"signature":${JSON.stringify(signature)}`]),
  ];
  return '{' + parts.join(',') + '}';
}

export const failure = (code: string | number, extra: Record<string, unknown> = {}) => ({
  status: 'failure',
  errorCode: code,
  errorMessage: 'x',
  locale: 'tr',
  ...extra,
});
