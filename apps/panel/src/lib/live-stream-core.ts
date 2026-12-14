import type { AdminApiError } from './errors';
import {
  LIVE_TIMINGS,
  initialLiveStreamState,
  liveStreamReducer,
  parseChangedHint,
  parseResetSeq,
  reconnectDelayMs,
  streamLimitRetryMs,
  type LiveControllerOptions,
  type LiveStreamAction,
  type LiveStreamState,
  type LiveViewPayload,
} from './live-stream';
import { TimerBag } from './live-timers';
import { fetchStreamFactory, type SseEvent, type StreamConnection } from './sse-transport';

export type LiveTimer = 'silence' | 'reconnect' | 'coalesce' | 'poll' | 'retry' | 'streamRetry';

const defaultOnline = () =>
  typeof navigator === 'undefined' || typeof navigator.onLine !== 'boolean' || navigator.onLine;

/**
 * The stream half of the live controller (live-stream-controller.ts holds the reads): opening
 * the SSE stream from the last seen sequence (Last-Event-ID), silence detection, reconnects with
 * backoff and full jitter, and the 429 STREAM_LIMIT fallback: poll every 15 s and try the
 * stream again after Retry-After (or ~60 s) plus jitter; a stream that opens ends the polling.
 */
export abstract class LiveStreamCore<T extends LiveViewPayload> {
  protected state: LiveStreamState;
  protected disposed = false;
  protected stream: StreamConnection | null = null;
  private hasOpenedOnce = false;
  protected readonly timers = new TimerBag<LiveTimer>();
  protected readonly now: () => number;
  protected readonly random: () => number;
  protected readonly isOnline: () => boolean;

  constructor(protected readonly opts: LiveControllerOptions<T>) {
    this.now = opts.now ?? Date.now;
    this.random = opts.random ?? Math.random;
    this.isOnline = opts.isOnline ?? defaultOnline;
    this.state = initialLiveStreamState(opts.isHidden ? opts.isHidden() : false, this.isOnline());
  }

  getState = (): LiveStreamState => this.state;

  abstract dispose(): void;
  /** Reads the view again soon (coalesced). */
  protected abstract scheduleRefetch(): void;
  /** One fallback poll read. */
  protected abstract pollRead(): void;

  protected dispatch(action: LiveStreamAction): void {
    const next = liveStreamReducer(this.state, action);
    if (next === this.state) return;
    this.state = next;
    this.opts.onStateChange(this.state);
  }

  /** After a good read: opens the stream unless one is open, waits, or the mode forbids it. */
  protected openStreamIfAllowed(): void {
    const mode = this.state.mode;
    if (this.stream || this.timers.has('reconnect') || !this.isOnline()) return;
    if (mode === 'connecting' || mode === 'reconnecting') this.openStream();
  }

  protected openStream(allowPolling = false): void {
    if (this.disposed || this.state.mode === 'error') return;
    if (this.state.mode === 'polling' && !allowPolling) return;
    this.closeStream();
    const after = this.state.lastEventId;
    const qs = after !== null ? `?after=${encodeURIComponent(after)}` : '';
    const url = `/api/admin/branches/${encodeURIComponent(this.opts.branchId)}/stream${qs}`;
    this.stream = (this.opts.streamFactory ?? fetchStreamFactory)(url, after, {
      onOpen: () => {
        if (this.disposed) return;
        const reconnected = this.hasOpenedOnce;
        this.hasOpenedOnce = true;
        this.timers.clear('poll', 'streamRetry');
        this.dispatch({ type: 'STREAM_OPENED' });
        this.resetSilenceTimer();
        if (reconnected && !this.state.hidden) this.scheduleRefetch();
      },
      onHeartbeat: () => void (!this.disposed && this.resetSilenceTimer()),
      onEvent: (ev) => this.handleEvent(ev),
      onHttpError: (err) => this.handleStreamHttpError(err),
      onDisconnect: () => this.handleDisconnect(false),
    });
  }

  private handleEvent(ev: SseEvent): void {
    if (this.disposed) return;
    this.resetSilenceTimer();
    let relevant = ev.event === 'reset';
    if (relevant) this.dispatch({ type: 'STREAM_RESET', seq: parseResetSeq(ev.data) });
    else if (ev.event === 'changed') {
      const hint = parseChangedHint(ev.id, ev.data);
      relevant = this.opts.shouldRefetch ? this.opts.shouldRefetch(hint) : true;
      this.dispatch({ type: 'STREAM_CHANGED', eventId: ev.id, relevant });
    }
    if (relevant && !this.state.hidden) this.scheduleRefetch();
  }

  private handleStreamHttpError(err: AdminApiError): void {
    if (this.disposed) return;
    this.closeStream();
    if (err.status === 401) {
      this.dispose();
      return this.opts.onUnauthorized();
    }
    if (err.status === 403 || err.status === 404) {
      this.timers.clear('poll', 'streamRetry');
      this.dispatch({ type: 'STREAM_FATAL', error: err });
      return this.opts.onLoadError(err);
    }
    if (err.status === 429 && err.code === 'STREAM_LIMIT') {
      this.dispatch({ type: 'STREAM_LIMIT' });
      if (!this.timers.has('poll')) {
        this.timers.interval('poll', LIVE_TIMINGS.streamLimitPollMs, () => {
          if (!this.disposed && !this.state.hidden && this.isOnline()) this.pollRead();
        });
      }
      const retryIn = streamLimitRetryMs(err.retryAfterSeconds, this.random);
      this.timers.timeout('streamRetry', retryIn, () => {
        if (!this.disposed && this.isOnline()) this.openStream(true);
      });
      return;
    }
    this.handleDisconnect(false);
  }

  private handleDisconnect(silent: boolean): void {
    if (this.disposed) return;
    this.closeStream();
    const online = this.isOnline();
    this.dispatch({ type: silent ? 'STREAM_SILENT' : 'STREAM_DISCONNECTED', online });
    if (!online) return;
    const delay = reconnectDelayMs(Math.max(0, this.state.reconnectAttempt - 1), this.random);
    this.timers.timeout('reconnect', delay, () => {
      if (!this.disposed && this.isOnline()) this.openStream();
    });
  }

  private resetSilenceTimer = () =>
    this.timers.timeout('silence', LIVE_TIMINGS.silenceTimeoutMs, () =>
      this.handleDisconnect(true),
    );
  protected closeStream(): void {
    this.timers.clear('silence');
    this.stream?.close();
    this.stream = null;
  }
}
