import { verifyHmacHex } from '../digest.js';
import type { BuyerField } from '../buyer-fields.js';
import { SIMULATOR_HOOK_PROFILE, type HookEnvelope } from '../hooks.js';
import {
  HTTP_DEFAULTS,
  ProviderHttp,
  type HttpClientOptions,
  type HttpResult,
} from '../http-client.js';
import type {
  BoundProvider,
  CallKind,
  CancelResult,
  NotSent,
  ListResult,
  PaymentRef,
  ProviderAdapter,
  RefundResult,
  RefundStatus,
  StartResult,
  StatusResult,
  Unknown,
  VerifyResult,
} from '../provider.js';
import {
  SIGNATURE_HEADER,
  parseSimulatorCredential,
  signRequest,
  type SimulatorCredential,
} from './protocol.js';
import { parseJson, readPayment, readRefund, readTransactions } from './wire.js';

export interface SimulatorAdapterOptions {
  /** The simulator's origin (QR_SIMULATOR_ORIGIN): the only host the adapter calls or redirects to. */
  readonly origin: string;
  readonly http?: Partial<Omit<HttpClientOptions, 'origins'>>;
  /**
   * Whether the adapter claims capabilities.refundLookup (default true). Tests turn it off to play
   * a provider that cannot look refunds up (decision 60).
   */
  readonly refundLookup?: boolean;
}

const unknown = (result: HttpResult): Unknown => ({
  kind: 'unknown',
  reason: result.ok ? (result.status >= 500 ? 'unavailable' : 'malformed') : result.reason,
});

/** A write that certainly never left: not_sent; anything else that failed: unknown. */
const unsent = (result: HttpResult): NotSent | Unknown =>
  !result.ok && !result.sent ? { kind: 'not_sent', reason: result.reason } : unknown(result);

/**
 * The simulator's adapter: a provider like any other (docs/tahsilat.md, principle 7), with a
 * hosted page and its own notifications. Registered by the payments service only when the
 * simulator's origin is configured, which only local mode allows; the database hands out a
 * simulator account's work only while payments.simulatorEnabled is on (decision 58).
 */
export class SimulatorAdapter implements ProviderAdapter {
  readonly provider = 'SIMULATOR' as const;
  readonly mode = 'TEST' as const;
  readonly capabilities: Readonly<{
    partialRefund: boolean;
    list: boolean;
    fetch: boolean;
    cancel: boolean;
    resumeSession: boolean;
    refundLookup: boolean;
  }>;
  /** The simulator closes its sessions: an ended one is never paid. */
  readonly sessionOutlivesMs = null;
  /** One client (and breaker) per account: one merchant's outage does not stop another's work. */
  private readonly clients = new Map<string, ProviderHttp>();

  constructor(private readonly options: SimulatorAdapterOptions) {
    if (!URL.canParse(options.origin) || new URL(options.origin).origin !== options.origin)
      throw new TypeError('the simulator origin is an origin');
    this.capabilities = Object.freeze({
      partialRefund: true,
      list: true,
      fetch: true,
      cancel: true,
      resumeSession: true,
      refundLookup: options.refundLookup ?? true,
    });
  }

  requiredBuyerFields(credential: Buffer): readonly BuyerField[] | null {
    return parseSimulatorCredential(credential)?.buyerFields ?? null;
  }

  acknowledge() {
    return SIMULATOR_HOOK_PROFILE.reply;
  }

  bind(credential: Buffer, accountId: string): BoundProvider | null {
    const parsed = parseSimulatorCredential(credential);
    if (!parsed) return null;
    let http = this.clients.get(accountId);
    if (!http) {
      http = new ProviderHttp({
        ...HTTP_DEFAULTS,
        ...this.options.http,
        origins: [this.options.origin],
      });
      this.clients.set(accountId, http);
    }
    return new BoundSimulator(this.options.origin, http, parsed);
  }
}

class BoundSimulator implements BoundProvider {
  constructor(
    private readonly origin: string,
    private readonly http: ProviderHttp,
    private readonly credential: SimulatorCredential,
  ) {}

  private call(method: 'GET' | 'POST', path: string, payload: object | null, safe: boolean) {
    const body = payload === null ? '' : JSON.stringify(payload);
    return this.http.request({
      method,
      url: this.origin + path,
      safe,
      headers: {
        ...signRequest(this.credential, method, path, body),
        ...(payload === null ? {} : { 'content-type': 'application/json' }),
      },
      ...(payload === null ? {} : { body }),
    });
  }

  worstCaseMs(kind: CallKind): number {
    return this.http.worstCaseMs(kind === 'read');
  }

  async start(input: Parameters<BoundProvider['start']>[0]): Promise<StartResult> {
    // Only the fields this merchant requires leave the service.
    const buyer: Partial<Record<BuyerField, string>> = {};
    for (const field of this.credential.buyerFields) {
      const value = input.buyer[field];
      if (value !== undefined) buyer[field] = value;
    }
    const result = await this.call(
      'POST',
      '/api/sessions',
      {
        orderCode: input.orderCode,
        amountMinor: input.amountMinor,
        currency: input.currency,
        returnUrl: input.returnUrl,
        notifyUrl: input.notifyUrl,
        expiresAt: input.sessionExpiresAt.toISOString(),
        ...(this.credential.buyerFields.length > 0 ? { buyer } : {}),
      },
      false,
    );
    if (!result.ok) return unsent(result);
    if (result.status >= 500) return unknown(result);
    const json = parseJson(result.body);
    if (result.status === 422 || result.status === 409)
      return { kind: 'refused', code: typeof json?.error === 'string' ? json.error : 'REFUSED' };
    const reference = json?.reference;
    const redirect = json?.redirectUrl;
    if (result.status !== 201 && result.status !== 200) return unknown(result);
    if (typeof reference !== 'string' || typeof redirect !== 'string') return unknown(result);
    // The guest is sent only to the provider's own host (docs/tahsilat.md "Sağlayıcı arayüzü").
    if (!this.http.allows(redirect)) return { kind: 'unknown', reason: 'refused_host' };
    return { kind: 'opened', reference, redirect: { kind: 'url', url: redirect } };
  }

  verify(envelope: HookEnvelope): VerifyResult {
    const signature = envelope.headers[SIGNATURE_HEADER];
    if (!signature || !verifyHmacHex(this.credential.secret, envelope.body, signature))
      return { kind: 'invalid', reason: 'BAD_SIGNATURE' };
    const json = parseJson(envelope.body);
    const payment = readPayment(json);
    if (!json || !payment) return { kind: 'invalid', reason: 'MALFORMED' };
    if (json.merchantId !== this.credential.merchantId)
      return { kind: 'invalid', reason: 'WRONG_ACCOUNT' };
    const occurred = typeof json.occurredAt === 'string' ? new Date(json.occurredAt) : null;
    return {
      kind: 'valid',
      event: {
        reference: payment.reference,
        orderCode: payment.orderCode,
        state: payment.state,
        amountMinor: payment.amountMinor ?? null,
        currency: payment.currency ?? null,
        occurredAt: occurred && !Number.isNaN(occurred.getTime()) ? occurred : null,
      },
    };
  }

  async fetch(ref: PaymentRef): Promise<StatusResult> {
    const result = await this.call('GET', '/api/payments/' + ref.orderCode, null, true);
    if (result.ok && result.status === 404) return { kind: 'not_found' };
    if (!result.ok || result.status !== 200) return unknown(result);
    return readPayment(parseJson(result.body)) ?? unknown(result);
  }

  async cancel(ref: PaymentRef): Promise<CancelResult> {
    const result = await this.call('POST', `/api/payments/${ref.orderCode}/cancel`, {}, false);
    if (result.ok && result.status === 404) return { kind: 'not_found' };
    if (result.ok && result.status === 200) return { kind: 'cancelled' };
    if (result.ok && result.status === 409) {
      const status = readPayment(parseJson(result.body));
      if (status) return { kind: 'not_cancellable', status };
    }
    return unknown(result);
  }

  async refund(input: Parameters<BoundProvider['refund']>[0]): Promise<RefundResult> {
    const result = await this.call(
      'POST',
      '/api/refunds',
      {
        refundId: input.refundId,
        orderCode: input.payment.orderCode,
        amountMinor: input.amountMinor,
        currency: input.currency,
      },
      false,
    );
    if (!result.ok) return unsent(result);
    if (result.status >= 500) return unknown(result);
    const refund = readRefund(parseJson(result.body));
    if (result.status === 200 && refund?.state === 'SUCCEEDED')
      return { kind: 'succeeded', reference: refund.reference };
    if ((result.status === 200 && refund?.state === 'FAILED') || result.status === 422)
      return { kind: 'failed', code: 'DECLINED' };
    return unknown(result);
  }

  async fetchRefund(ref: Parameters<BoundProvider['fetchRefund']>[0]): Promise<RefundStatus> {
    const result = await this.call('GET', '/api/refunds/' + ref.refundId, null, true);
    if (result.ok && result.status === 404) return { kind: 'not_found' };
    if (!result.ok || result.status !== 200) return unknown(result);
    const refund = readRefund(parseJson(result.body));
    if (!refund) return unknown(result);
    if (refund.state === 'SUCCEEDED')
      return { kind: 'succeeded', reference: refund.reference, refundId: refund.refundId };
    return refund.state === 'FAILED' ? { kind: 'failed' } : { kind: 'pending' };
  }

  async list(window: Parameters<BoundProvider['list']>[0]): Promise<ListResult> {
    const query = `?from=${encodeURIComponent(window.from.toISOString())}&to=${encodeURIComponent(window.to.toISOString())}`;
    const result = await this.call('GET', '/api/transactions' + query, null, true);
    if (!result.ok || result.status !== 200) return unknown(result);
    const items = readTransactions(parseJson(result.body));
    return items ? { kind: 'list', items } : unknown(result);
  }
}
