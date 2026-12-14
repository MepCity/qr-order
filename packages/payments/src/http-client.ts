import { CircuitBreaker, type BreakerOptions } from './breaker.js';
import type { UnknownReason } from './provider.js';

/**
 * The only way an adapter talks to its provider: one request at a time with a deadline, the
 * answer read up to a size limit, never a redirect followed, only to the adapter's own origins,
 * retried only when the caller says the request is safe to repeat (a status query, never a start
 * or a refund), and behind a circuit breaker so a provider that is down costs nothing but a fast
 * `breaker_open`. Nothing here logs: the request and answer may carry credentials or buyer data;
 * callers see a status and bytes, or the reason it failed.
 */

export interface HttpClientOptions {
  /** Exact origins (scheme, host, port) the adapter may call. */
  readonly origins: readonly string[];
  /** Deadline of one attempt, answer included. */
  readonly timeoutMs: number;
  readonly maxResponseBytes: number;
  /** Extra attempts for safe requests (status queries) after a network failure or 5xx. */
  readonly safeRetries: number;
  /** Pause before a retry, doubled each time. */
  readonly retryDelayMs: number;
  readonly breaker: BreakerOptions;
  /** For tests: the fetch implementation. */
  readonly fetch?: typeof fetch;
}

export const HTTP_DEFAULTS: Omit<HttpClientOptions, 'origins'> = Object.freeze({
  timeoutMs: 10_000,
  maxResponseBytes: 256 * 1024,
  safeRetries: 2,
  retryDelayMs: 200,
  breaker: Object.freeze({ failureThreshold: 5, openMs: 30_000 }),
});

export interface HttpRequest {
  readonly method: 'GET' | 'POST';
  readonly url: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string;
  /** May be sent again when the outcome is unknown (reads only). */
  readonly safe: boolean;
}

/**
 * A failure says whether the request may have reached the provider (`sent`): false only when
 * nothing left this process (a refused host, an open breaker, a connection the provider's host
 * refused); a refund or a start that was not sent is given back unsent (docs/tahsilat.md "İade
 * gönderilmediyse"), one that may have been sent is `unknown`.
 */
export type HttpResult =
  | { readonly ok: true; readonly status: number; readonly body: Buffer }
  | { readonly ok: false; readonly reason: UnknownReason; readonly sent: boolean };

/** Whether the request certainly did not reach the provider. */
export const notSent = (result: HttpResult): boolean => !result.ok && !result.sent;

class TooLarge extends Error {}

/** fetch's error for a connection the host refused (undici: the cause's code). */
function connectionRefused(error: unknown): boolean {
  const cause =
    error instanceof Error ? (error.cause as { code?: unknown } | undefined) : undefined;
  return cause?.code === 'ECONNREFUSED';
}

async function readLimited(response: Response, limit: number): Promise<Buffer> {
  const declared = Number(response.headers.get('content-length') ?? '0');
  if (declared > limit) throw new TooLarge();
  if (!response.body) return Buffer.alloc(0);
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel().catch(() => undefined);
      throw new TooLarge();
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks);
}

export class ProviderHttp {
  private readonly breaker: CircuitBreaker;
  private readonly origins: ReadonlySet<string>;
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly options: HttpClientOptions) {
    this.breaker = new CircuitBreaker(options.breaker);
    this.origins = new Set(options.origins);
    this.fetchImpl = options.fetch ?? fetch;
  }

  /** Whether `url` is on one of the adapter's origins (also checked for provider redirects). */
  allows(url: string): boolean {
    if (!URL.canParse(url)) return false;
    const parsed = new URL(url);
    return (
      ['http:', 'https:'].includes(parsed.protocol) &&
      parsed.username === '' &&
      parsed.password === '' &&
      this.origins.has(parsed.origin)
    );
  }

  get breakerState() {
    return this.breaker.state;
  }

  async request(request: HttpRequest): Promise<HttpResult> {
    if (!this.allows(request.url)) return { ok: false, reason: 'refused_host', sent: false };
    const attempts = 1 + (request.safe ? this.options.safeRetries : 0);
    let last: HttpResult = { ok: false, reason: 'unavailable', sent: false };
    let sent = false;
    for (let attempt = 0; attempt < attempts; attempt++) {
      if (attempt > 0)
        await new Promise((resolve) =>
          setTimeout(resolve, this.options.retryDelayMs * 2 ** (attempt - 1)),
        );
      if (!this.breaker.admit()) return { ok: false, reason: 'breaker_open', sent };
      last = await this.once(request);
      sent ||= last.ok || last.sent;
      const failed = !last.ok || last.status >= 500;
      this.breaker.record(!failed);
      if (!failed) return last;
      // A size or format problem is the provider's answer, not an outage: not repeated.
      if (!last.ok && (last.reason === 'too_large' || last.reason === 'redirect')) return last;
    }
    return last.ok ? last : { ...last, sent };
  }

  /**
   * The longest one request may take, retries and their pauses included: the payments service
   * makes a call only while its claim has at least this long left (decision 61).
   */
  worstCaseMs(safe: boolean): number {
    const attempts = 1 + (safe ? this.options.safeRetries : 0);
    let pauses = 0;
    for (let attempt = 1; attempt < attempts; attempt++)
      pauses += this.options.retryDelayMs * 2 ** (attempt - 1);
    return attempts * this.options.timeoutMs + pauses;
  }

  private async once(request: HttpRequest): Promise<HttpResult> {
    const signal = AbortSignal.timeout(this.options.timeoutMs);
    try {
      const response = await this.fetchImpl(request.url, {
        method: request.method,
        headers: request.headers ?? {},
        ...(request.body === undefined ? {} : { body: request.body }),
        redirect: 'manual',
        signal,
      });
      // A redirect is never followed, to another host or to the same one. The request reached
      // the provider: what it did is unknown.
      if (response.status >= 300 && response.status < 400) {
        await response.body?.cancel().catch(() => undefined);
        return { ok: false, reason: 'redirect', sent: true };
      }
      const body = await readLimited(response, this.options.maxResponseBytes);
      return { ok: true, status: response.status, body };
    } catch (error) {
      if (error instanceof TooLarge) return { ok: false, reason: 'too_large', sent: true };
      if (signal.aborted) return { ok: false, reason: 'timeout', sent: true };
      // The provider's host refused the connection: nothing was sent.
      return { ok: false, reason: 'network', sent: !connectionRefused(error) };
    }
  }
}
