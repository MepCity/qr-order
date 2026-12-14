import type { IncomingMessage, ServerResponse } from 'node:http';
import { ApiError } from '../errors.js';
import { describeError, type LogSink } from '../logging.js';
import type { FeedPageDto } from './boards.service.js';
import type { FeedHub, StreamSubscriber } from './feed-hub.js';
import { SseWriter, emitFeedPage, writeSseHeaders } from './sse-writer.js';
import { StreamGateCancelled } from './stream-gate.js';

/** Timings and bounds of one stream; FeedStreamService fills in the defaults. */
export interface SubscriptionTimings {
  readonly heartbeatMs: number;
  readonly fallbackPollMs: number;
  readonly revalidateMs: number;
  readonly revalidateGraceMs: number;
  readonly maxQueueChunks: number;
  readonly maxQueueBytes: number;
  readonly now: () => number;
}

export interface SubscriptionInit {
  readonly branchId: string;
  readonly sessionId: string;
  readonly userId: string;
  readonly tenantId: string;
  /** Where the stream starts: events after it are sent. */
  readonly cursor: bigint;
  /** The first page to send at once (a resumed stream), if any. */
  readonly firstPage: FeedPageDto | null;
}

/**
 * Reads the page after `cursor` under the stream's own session (validating it). `signal` fires
 * when the stream closes, so a read still waiting at the stream gate leaves its queue.
 */
export type ReadPage = (cursor: bigint, signal: AbortSignal) => Promise<FeedPageDto>;

/**
 * One open SSE stream. It holds no database connection while idle; every read is a short passive
 * staff transaction (validation and feed_read) run through the process's stream gate. A read
 * happens on a branch notification, on the fallback poll when notifications stay away, when the
 * hub asks for a session check, and at the latest `revalidateMs` after the last successful read:
 * the session is never trusted for longer than that. A check that cannot complete within
 * `revalidateMs + revalidateGraceMs` (gate queue, slow database) closes the stream, so the bound
 * holds under load too. A 401, 403 or 404 closes it; the client reconnects or stops.
 */
export class FeedSubscription {
  private cursor: bigint;
  private closed = false;
  private reading = false;
  private pending = false;
  private validatedAt: number;
  private lastNotificationAt: number;
  private unregister: () => void = () => undefined;
  private readonly intervals: ReturnType<typeof setInterval>[] = [];
  private revalidateTimer: ReturnType<typeof setTimeout> | null = null;
  private deadlineTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly writer: SseWriter;
  private readonly gone = new AbortController();

  constructor(
    private readonly req: IncomingMessage,
    private readonly res: ServerResponse,
    private readonly init: SubscriptionInit,
    private readonly read: ReadPage,
    private readonly t: SubscriptionTimings,
    private readonly log: LogSink,
  ) {
    this.cursor = init.cursor;
    this.validatedAt = t.now();
    this.lastNotificationAt = t.now();
    this.writer = new SseWriter(res, {
      maxQueueChunks: t.maxQueueChunks,
      maxQueueBytes: t.maxQueueBytes,
      onOverflow: () => this.close(true),
      onClosed: () => this.close(false),
    });
  }

  /** Registers with the hub (throws 429 STREAM_LIMIT before any byte is sent), then streams. */
  start(hub: FeedHub): void {
    const subscriber: StreamSubscriber = {
      branchId: this.init.branchId,
      sessionId: this.init.sessionId,
      userId: this.init.userId,
      tenantId: this.init.tenantId,
      wake: (fromNotification) => {
        if (fromNotification) this.lastNotificationAt = this.t.now();
        void this.drain();
      },
      revalidate: () => void this.drain(),
      close: (destroy) => this.close(destroy ?? false),
    };
    this.unregister = hub.register(subscriber);
    writeSseHeaders(this.res);
    this.req.on('close', this.onClose);
    this.res.on('close', this.onClose);
    this.res.on('error', this.onClose);
    this.writer.write(': connected\n\n');
    if (this.init.firstPage) this.emit(this.init.firstPage);
    if (this.closed) return;
    this.intervals.push(
      setInterval(() => this.writer.write(': heartbeat\n\n'), this.t.heartbeatMs),
      setInterval(() => {
        if (this.t.now() - this.lastNotificationAt >= this.t.fallbackPollMs) void this.drain();
      }, this.t.fallbackPollMs),
    );
    this.armRevalidation();
    if (this.init.firstPage?.more) void this.drain();
  }

  close(destroy = false): void {
    if (this.closed) return;
    this.closed = true;
    this.gone.abort();
    for (const timer of this.intervals.splice(0)) clearInterval(timer);
    this.disarm();
    this.writer.dispose();
    this.unregister();
    this.req.off('close', this.onClose);
    this.res.off('close', this.onClose);
    this.res.off('error', this.onClose);
    if (destroy) this.res.destroy();
    else if (!this.res.writableEnded && !this.res.destroyed) this.res.end();
  }

  private readonly onClose = () => this.close(false);

  private emit(page: FeedPageDto): void {
    const next = emitFeedPage(this.writer, page, () => this.closed);
    if (next !== null) this.cursor = next;
  }

  /** The next check at `revalidateMs` after the last good read; the stream closes at the grace. */
  private armRevalidation(): void {
    this.disarm();
    if (this.closed) return;
    const due = this.validatedAt + this.t.revalidateMs - this.t.now();
    this.revalidateTimer = setTimeout(() => void this.drain(), Math.max(0, due));
    this.deadlineTimer = setTimeout(
      () => {
        this.log({ level: 'info', event: 'feed_stream_unvalidated' });
        this.close(false);
      },
      Math.max(0, due + this.t.revalidateGraceMs),
    );
  }

  private disarm(): void {
    if (this.revalidateTimer !== null) clearTimeout(this.revalidateTimer);
    if (this.deadlineTimer !== null) clearTimeout(this.deadlineTimer);
    this.revalidateTimer = null;
    this.deadlineTimer = null;
  }

  private async drain(): Promise<void> {
    if (this.closed) return;
    if (this.reading) {
      this.pending = true;
      return;
    }
    this.reading = true;
    try {
      while (!this.closed) {
        this.pending = false;
        const page = await this.read(this.cursor, this.gone.signal);
        if (this.closed) break;
        this.validatedAt = this.t.now();
        this.armRevalidation();
        this.emit(page);
        if (!page.more && !this.pending) break;
      }
    } catch (error) {
      if (error instanceof ApiError && [401, 403, 404].includes(error.status)) {
        this.close(false);
      } else if (!this.closed && !(error instanceof StreamGateCancelled)) {
        this.log({ level: 'error', event: 'feed_stream_read_error', error: describeError(error) });
      }
    } finally {
      this.reading = false;
    }
  }
}
