/**
 * What the hooks endpoint needs to know of a provider without any secret: which request headers
 * belong to a notification (a signature header, for instance) and what to answer. Each provider's
 * descriptor carries its profile; the adapters of `@qr/payments/service` answer with the same one
 * (their acknowledge()).
 */

/** The endpoint's answer to an accepted notification. */
export interface HookReply {
  readonly status: number;
  readonly contentType: string;
  readonly body: string;
}

export interface HookProfile {
  /** Lower-case header names stored with the body (at most 4, each value at most 256 bytes). */
  readonly headers: readonly string[];
  readonly reply: HookReply;
  /** The largest raw body this provider sends; larger is refused (413) before anything else. */
  readonly bodyLimit: number;
}
