import type { HttpResult, ProviderHttp } from '../http-client.js';
import type { NotSent, Unknown } from '../provider.js';
import type { IyzicoCredential } from './credential.js';
import { IYZICO_HOSTS, authHeaders, errorCode, parseIyzicoJson } from './protocol.js';

/**
 * One account's way to iyzico's sandbox API: signed requests through the account's ProviderHttp
 * (its own origin only, never a redirect followed, nothing logged), and iyzico's answers read
 * as JSON on any HTTP status (the SDKs trust the body's `status`, contract section 9).
 */
export class IyzicoClient {
  constructor(
    readonly http: ProviderHttp,
    readonly credential: IyzicoCredential,
    private readonly randomKey: () => string,
  ) {}

  /** POST of a JSON body built once, signed and sent byte-identical. */
  post(path: string, payload: object, safe: boolean): Promise<HttpResult> {
    const body = JSON.stringify(payload);
    return this.http.request({
      method: 'POST',
      url: IYZICO_HOSTS.TEST.api + path,
      safe,
      headers: authHeaders(this.credential, path, body, this.randomKey()),
      body,
    });
  }

  /**
   * GET with a query: only randomKey + path is signed (docs, Java and PHP SDKs). `safe`: retried
   * as a read; false inside a write, whose worst case counts single attempts (worstCaseMs).
   */
  get(path: string, query: Readonly<Record<string, string>>, safe = true): Promise<HttpResult> {
    const search = new URLSearchParams(query).toString();
    return this.http.request({
      method: 'GET',
      url: IYZICO_HOSTS.TEST.api + path + (search ? '?' + search : ''),
      safe,
      headers: authHeaders(this.credential, path, '', this.randomKey()),
    });
  }
}

/** A reply's JSON object, or why there is none (5xx without an envelope: unavailable). */
export type Reply =
  | {
      readonly ok: true;
      readonly json: Record<string, unknown>;
      readonly status: string;
      /** The HTTP status the envelope came with. */
      readonly httpStatus: number;
    }
  | { readonly ok: false; readonly result: HttpResult };

export function reply(result: HttpResult): Reply {
  if (!result.ok) return { ok: false, result };
  const json = parseIyzicoJson(result.body);
  const status = json && typeof json.status === 'string' ? json.status : null;
  if (!json || (status !== 'success' && status !== 'failure')) return { ok: false, result };
  return { ok: true, json, status, httpStatus: result.status };
}

/** iyzico's rate limit (too many requests): says nothing about whether a write was done. */
export const RATE_LIMITED = '50000';

/**
 * A write's `failure` envelope as a definite failure only when it proves nothing was done: an
 * HTTP status under 500, an error code, and not the rate limit. Anything else is unknown.
 */
export function writeFailure(
  answer: Extract<Reply, { ok: true }>,
): { readonly kind: 'failed'; readonly code: string } | Unknown {
  const code = errorCode(answer.json.errorCode);
  if (answer.httpStatus >= 500 || code === RATE_LIMITED)
    return { kind: 'unknown', reason: 'unavailable' };
  if (code === null) return { kind: 'unknown', reason: 'malformed' };
  return { kind: 'failed', code: 'IYZICO_' + code };
}

/** A failed or shapeless reply: the transport's reason, unavailable for a 5xx, else malformed. */
export const unknownOf = (result: HttpResult): Unknown => ({
  kind: 'unknown',
  reason: result.ok ? (result.status >= 500 ? 'unavailable' : 'malformed') : result.reason,
});

/** A write that certainly never left: not_sent; anything else that failed: unknown. */
export const unsentOf = (result: HttpResult): NotSent | Unknown =>
  !result.ok && !result.sent ? { kind: 'not_sent', reason: result.reason } : unknownOf(result);
