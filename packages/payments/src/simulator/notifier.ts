import { randomUUID } from 'node:crypto';
import { hmacHex } from '../digest.js';
import { SIGNATURE_HEADER, type WireNotification } from './protocol.js';
import { token, wirePayment, type Merchant, type Session } from './state.js';

/** A notification the simulator sent (or is about to), kept for the control API. */
export interface SentNotification {
  readonly eventId: string;
  readonly reference: string;
  readonly merchantId: string;
  readonly body: string;
  readonly signature: string;
  readonly forged: boolean;
  attempts: number;
  /** The last HTTP status the endpoint answered, null while none. */
  status: number | null;
}

export type SimulatorLog = (event: string, fields?: Record<string, unknown>) => void;

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);

/** Notifications go to this machine only: the simulator never posts anywhere else. */
export const isLoopbackUrl = (url: string) =>
  URL.canParse(url) &&
  ['http:', 'https:'].includes(new URL(url).protocol) &&
  LOOPBACK.has(new URL(url).hostname);

export interface NotifierOptions {
  readonly attempts: number;
  readonly retryDelayMs: number;
  readonly timeoutMs: number;
}

export class Notifier {
  readonly sent: SentNotification[] = [];
  private readonly timers = new Set<NodeJS.Timeout>();
  private closed = false;

  constructor(
    private readonly options: NotifierOptions,
    private readonly log: SimulatorLog,
    private readonly now: () => number,
  ) {}

  /** Builds the signed notification of the session's current state (forged: a wrong key). */
  build(session: Session, merchant: Merchant, forged = false): SentNotification {
    const payment = wirePayment(session);
    const claim = forged
      ? {
          ...payment,
          state: 'CAPTURED' as const,
          amountMinor: session.amountMinor,
          currency: session.currency,
          capturedAt: new Date(this.now()).toISOString(),
        }
      : payment;
    const eventId = randomUUID();
    const body: WireNotification = {
      ...claim,
      merchantId: merchant.id,
      eventId,
      occurredAt: new Date(this.now()).toISOString(),
    };
    const text = JSON.stringify(body);
    const notification: SentNotification = {
      eventId,
      reference: session.reference,
      merchantId: merchant.id,
      body: text,
      signature: hmacHex(forged ? token(32) : merchant.secret, text),
      forged,
      attempts: 0,
      status: null,
    };
    this.sent.push(notification);
    return notification;
  }

  /** Delivers after `delayMs`, retrying a few times while the endpoint does not answer 2xx. */
  schedule(notification: SentNotification, url: string, delayMs = 0): void {
    if (!isLoopbackUrl(url)) {
      this.log('simulator_notify_refused', { reference: notification.reference });
      return;
    }
    this.later(() => this.deliver(notification, url, 0), delayMs);
  }

  close(): void {
    this.closed = true;
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
  }

  private later(fn: () => Promise<void>, delayMs: number) {
    if (this.closed) return;
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      void fn();
    }, delayMs);
    this.timers.add(timer);
  }

  private async deliver(notification: SentNotification, url: string, attempt: number) {
    if (this.closed) return;
    notification.attempts++;
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          [SIGNATURE_HEADER]: notification.signature,
        },
        body: notification.body,
        redirect: 'manual',
        signal: AbortSignal.timeout(this.options.timeoutMs),
      });
      await response.arrayBuffer().catch(() => undefined);
      notification.status = response.status;
    } catch {
      notification.status = 0;
    }
    const delivered =
      notification.status !== null && notification.status >= 200 && notification.status < 300;
    this.log('simulator_notify', {
      reference: notification.reference,
      eventId: notification.eventId,
      attempt: attempt + 1,
      status: notification.status,
      forged: notification.forged,
    });
    if (!delivered && attempt + 1 < this.options.attempts)
      this.later(
        () => this.deliver(notification, url, attempt + 1),
        this.options.retryDelayMs * 2 ** attempt,
      );
  }
}
