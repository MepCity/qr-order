import type { BuyerField } from '../buyer-fields.js';
import { IYZICO_HOOK_PROFILE, type HookEnvelope } from '../hooks.js';
import { HTTP_DEFAULTS, ProviderHttp, type HttpClientOptions } from '../http-client.js';
import type {
  BoundProvider,
  CallKind,
  CancelResult,
  Capabilities,
  ListResult,
  PaymentRef,
  ProviderAdapter,
  RefundInput,
  RefundRef,
  RefundResult,
  RefundStatus,
  StartInput,
  StartResult,
  StatusResult,
  TimeWindow,
  VerifyResult,
} from '../provider.js';
import { IyzicoClient, reply, unknownOf, unsentOf } from './client.js';
import { IYZICO_BUYER_FIELDS, parseIyzicoCredential, type IyzicoCredential } from './credential.js';
import { initializeRequest } from './initialize.js';
import { classifyRetrieve, webhookState } from './mapping.js';
import {
  IYZICO_HOSTS,
  IYZICO_PATHS,
  IYZICO_SESSION_OUTLIVES_MS,
  IYZICO_SIGNATURE_HEADER,
  epochMs,
  errorCode,
  newRandomKey,
  parseIyzicoJson,
  signatureMatches,
  str,
  text,
} from './protocol.js';
import { refund } from './refunds.js';
import { listTransactions, lookUpRefund, reportedPayments } from './reporting.js';

export interface IyzicoAdapterOptions {
  /**
   * Whether the reporting service may be used (QR_IYZICO_REPORTING, off by default: reporting in
   * sandbox is UNCONFIRMED): the status of a payment whose start answer was lost, a refund's
   * status by our refund id (capabilities.refundLookup) and the daily list.
   */
  readonly reporting?: boolean;
  readonly http?: Partial<Omit<HttpClientOptions, 'origins'>>;
  /** Tests: the random key of IYZWSv2. */
  readonly randomKey?: () => string;
}

const REFERENCE = /^[\x21-\x7e]{1,128}$/;

/**
 * iyzico's Checkout Form (hosted page) in sandbox only (docs/tahsilat.md "G4a"). Registered by
 * the payments service always; the database hands out an iyzico account's work only while
 * payments.iyzicoEnabled is on (decision 58). There is no LIVE adapter.
 *
 * Capabilities: iyzico cannot close an open form (cancel false; the form's token expires on its
 * own) and a second initialize makes a new token (resumeSession false). The daily list names a
 * payment by iyzico's paymentId, not by the token our payments store, so reconciliation cannot
 * use it (list false).
 */
export class IyzicoAdapter implements ProviderAdapter {
  readonly provider = 'IYZICO' as const;
  readonly mode = 'TEST' as const;
  readonly capabilities: Capabilities;
  /** An open form cannot be closed: an ended payment is asked about once more (0014). */
  readonly sessionOutlivesMs = IYZICO_SESSION_OUTLIVES_MS;
  private readonly clients = new Map<string, ProviderHttp>();

  constructor(private readonly options: IyzicoAdapterOptions = {}) {
    this.capabilities = Object.freeze({
      partialRefund: true,
      list: false,
      fetch: true,
      cancel: false,
      resumeSession: false,
      refundLookup: options.reporting === true,
    });
  }

  requiredBuyerFields(credential: Buffer): readonly BuyerField[] | null {
    return parseIyzicoCredential(credential, this.mode) ? IYZICO_BUYER_FIELDS : null;
  }

  acknowledge() {
    return IYZICO_HOOK_PROFILE.reply;
  }

  bind(credential: Buffer, accountId: string): BoundProvider | null {
    const parsed = parseIyzicoCredential(credential, this.mode);
    if (!parsed) return null;
    let http = this.clients.get(accountId);
    if (!http) {
      http = new ProviderHttp({
        ...HTTP_DEFAULTS,
        ...this.options.http,
        origins: [IYZICO_HOSTS.TEST.api],
      });
      this.clients.set(accountId, http);
    }
    return new BoundIyzico(
      new IyzicoClient(http, parsed, this.options.randomKey ?? newRandomKey),
      this.options.reporting === true,
    );
  }
}

/** Whether the guest may be sent to `url`: exactly the sandbox payment page's origin. */
export function iyzicoPageAllowed(url: string): boolean {
  if (!URL.canParse(url)) return false;
  const parsed = new URL(url);
  return (
    parsed.protocol === 'https:' &&
    parsed.username === '' &&
    parsed.password === '' &&
    parsed.origin === IYZICO_HOSTS.TEST.page
  );
}

class BoundIyzico implements BoundProvider {
  private readonly credential: IyzicoCredential;

  constructor(
    private readonly client: IyzicoClient,
    private readonly reporting: boolean,
  ) {
    this.credential = client.credential;
  }

  worstCaseMs(kind: CallKind): number {
    // A read is one safe request with its retries; a write is at most three single attempts
    // (a refund: the payment's retrieve, or without a token its reporting read, the refund, and
    // a cancel after "end of day required"); a write's reads are single attempts too.
    return kind === 'read'
      ? this.client.http.worstCaseMs(true)
      : 3 * this.client.http.worstCaseMs(false);
  }

  async start(input: StartInput): Promise<StartResult> {
    const request = initializeRequest(input);
    if (request.kind === 'refused') return request;
    const result = await this.client.post(IYZICO_PATHS.initialize, request.payload, false);
    const answer = reply(result);
    if (!answer.ok) return unsentOf(answer.result);
    const json = answer.json;
    if (answer.status === 'failure') {
      const code = errorCode(json.errorCode);
      return code === null ? unknownOf(result) : { kind: 'refused', code: 'IYZICO_' + code };
    }
    const token = str(json.token);
    const page = str(json.paymentPageUrl);
    if (token === null || !REFERENCE.test(token) || page === null)
      return { kind: 'unknown', reason: 'malformed' };
    if (
      (json.conversationId !== undefined && json.conversationId !== input.orderCode) ||
      (json.signature !== undefined &&
        json.signature !== null &&
        !signatureMatches(this.credential.secretKey, [input.orderCode, token], json.signature))
    )
      return { kind: 'unknown', reason: 'malformed' };
    // The guest is sent only to iyzico's own payment page (docs/tahsilat.md "Sağlayıcı arayüzü").
    if (!iyzicoPageAllowed(page)) return { kind: 'unknown', reason: 'refused_host' };
    return { kind: 'opened', reference: token, redirect: { kind: 'url', url: page } };
  }

  /**
   * HPP format (contract section 6): X-IYZ-SIGNATURE-V3 = hex HMAC-SHA-256 under the secret key
   * of secretKey + iyziEventType + iyziPaymentId + token + paymentConversationId + status. The
   * payment id is taken as its exact JSON text.
   */
  verify(envelope: HookEnvelope): VerifyResult {
    const signature = envelope.headers[IYZICO_SIGNATURE_HEADER];
    if (!signature) return { kind: 'invalid', reason: 'BAD_SIGNATURE' };
    const json = parseIyzicoJson(envelope.body);
    const eventType = str(json?.iyziEventType);
    const paymentId = text(json?.iyziPaymentId);
    const token = str(json?.token);
    const orderCode = str(json?.paymentConversationId);
    const status = str(json?.status);
    if (
      eventType === null ||
      paymentId === null ||
      !/^[0-9A-Za-z_-]{1,64}$/.test(paymentId) ||
      token === null ||
      orderCode === null ||
      status === null
    )
      return { kind: 'invalid', reason: 'MALFORMED' };
    const message = this.credential.secretKey + eventType + paymentId + token + orderCode + status;
    if (!signatureMatches(this.credential.secretKey, [message], signature))
      return { kind: 'invalid', reason: 'BAD_SIGNATURE' };
    return {
      kind: 'valid',
      event: {
        reference: token,
        orderCode,
        state: webhookState(status),
        amountMinor: null,
        currency: null,
        occurredAt: epochMs(json?.iyziEventTime),
      },
    };
  }

  async fetch(ref: PaymentRef): Promise<StatusResult> {
    if (ref.reference === null) return this.fetchByOrder(ref.orderCode);
    const result = await this.client.post(
      IYZICO_PATHS.retrieve,
      { locale: 'tr', conversationId: ref.orderCode, token: ref.reference },
      true,
    );
    const answer = reply(result);
    if (!answer.ok) return unknownOf(answer.result);
    const verdict = classifyRetrieve(
      answer.json,
      { orderCode: ref.orderCode, token: ref.reference },
      this.credential.secretKey,
    );
    if (verdict.kind === 'payment') return verdict.payment;
    if (verdict.kind === 'not_found') return { kind: 'not_found' };
    return { kind: 'unknown', reason: 'malformed' };
  }

  /** The start answer was lost: only reporting knows the payment by our order code. */
  private async fetchByOrder(orderCode: string): Promise<StatusResult> {
    if (!this.reporting) return { kind: 'unknown', reason: 'unavailable' };
    const payments = await reportedPayments(this.client, orderCode);
    if (!Array.isArray(payments)) return payments;
    if (payments.length === 0) return { kind: 'not_found' };
    // Reporting names a payment by iyzico's paymentId, never by the form's token our payments
    // store as their reference, and the port's answer must carry a reference (ProviderPayment):
    // a capture known only from reporting cannot be recorded without storing the wrong kind of
    // reference, so it is unknown (the payment keeps being asked about; docs/tahsilat.md "G4a").
    if (payments.some((payment) => payment.state === 'CAPTURED'))
      return { kind: 'unknown', reason: 'unavailable' };
    const chosen = payments[0];
    if (!chosen) return { kind: 'not_found' };
    // Still pending: nothing is recorded from a PENDING answer, so its reference is never kept.
    return { kind: 'payment', state: 'PENDING', reference: chosen.paymentId, orderCode };
  }

  /** iyzico cannot close an open form: the payment as it is, never `cancelled`. */
  async cancel(ref: PaymentRef): Promise<CancelResult> {
    const status = await this.fetch(ref);
    if (status.kind === 'payment') return { kind: 'not_cancellable', status };
    return status;
  }

  refund(input: RefundInput): Promise<RefundResult> {
    return refund(this.client, input, this.reporting);
  }

  async fetchRefund(ref: RefundRef): Promise<RefundStatus> {
    if (!this.reporting) return { kind: 'unknown', reason: 'unavailable' };
    return lookUpRefund(this.client, ref);
  }

  async list(window: TimeWindow): Promise<ListResult> {
    if (!this.reporting) return { kind: 'unknown', reason: 'unavailable' };
    return listTransactions(this.client, window);
  }
}
