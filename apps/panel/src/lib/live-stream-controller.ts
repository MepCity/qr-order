import { AdminApiError } from './errors';
import {
  LIVE_TIMINGS,
  initialLiveStreamState,
  liveStreamReducer,
  parseChangedHint,
  parseResetSeq,
  reconnectDelayMs,
  type LiveControllerOptions,
  type LiveStreamAction,
  type LiveStreamState,
  type LiveViewPayload,
} from './live-stream';
import {
  fetchStreamFactory,
  type SseEvent,
  type StreamConnection,
  type StreamFactory,
} from './sse-transport';

export type { LiveControllerOptions, LiveViewPayload };

const defaultOnline = () =>
  typeof navigator === 'undefined' || typeof navigator.onLine !== 'boolean' || navigator.onLine;

/** Orchestrates initial fetch, SSE stream, coalesced refetches, silence recovery, and fallback polling. */
export class LiveStreamController<T extends LiveViewPayload> {
  private state: LiveStreamState;
  private disposed = false;
  private stream: StreamConnection | null = null;
  private fetchController: AbortController | null = null;
  private fetching = false;
  private refetchQueued = false;
  private hasOpenedOnce = false;
  private timers: Partial<
    Record<'silence' | 'reconnect' | 'coalesce' | 'poll', ReturnType<typeof setTimeout>>
  > = {};
  private readonly streamFactory: StreamFactory;
  private readonly now: () => number;
  private readonly random: () => number;
  private readonly isOnline: () => boolean;
  constructor(private readonly opts: LiveControllerOptions<T>) {
    this.streamFactory = opts.streamFactory ?? fetchStreamFactory;
    this.now = opts.now ?? Date.now;
    this.random = opts.random ?? Math.random;
    this.isOnline = opts.isOnline ?? defaultOnline;
    this.state = initialLiveStreamState(opts.isHidden ? opts.isHidden() : false, this.isOnline());
  }
  getState = (): LiveStreamState => this.state;
  async start(): Promise<void> {
    this.opts.onStateChange(this.state);
    if ((await this.runFetch(true)) && !this.disposed && this.isOnline()) this.openStream();
  }
  async reload(): Promise<void> {
    if (!this.disposed) await this.runFetch(false);
  }

  setHidden(hidden: boolean): void {
    if (this.disposed) return;
    const wasHidden = this.state.hidden;
    this.dispatch({ type: 'VISIBILITY_CHANGED', hidden });
    if (wasHidden && !hidden && (this.state.dirtyWhileHidden || this.state.mode === 'polling')) {
      this.dispatch({ type: 'DIRTY_CONSUMED' });
      void this.runFetch(false);
    }
  }

  handleOffline(): void {
    if (this.disposed) return;
    this.closeStream();
    this.clearTimers('reconnect', 'poll');
    this.dispatch({ type: 'OFFLINE' });
  }

  handleOnline(): void {
    if (this.disposed || this.state.mode === 'error') return;
    if (this.state.mode === 'polling') {
      if (!this.state.hidden) void this.runFetch(false);
      return;
    }
    this.dispatch({ type: 'ONLINE' });
    this.clearTimers('reconnect');
    this.openStream();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.closeStream();
    this.clearTimers('reconnect', 'coalesce', 'poll');
    this.fetchController?.abort();
    this.fetchController = null;
  }

  private dispatch(action: LiveStreamAction): void {
    const next = liveStreamReducer(this.state, action);
    if (next === this.state) return;
    this.state = next;
    this.opts.onStateChange(this.state);
  }

  private async runFetch(initial: boolean): Promise<boolean> {
    if (this.disposed) return false;
    if (this.fetching) {
      this.refetchQueued = true;
      return false;
    }
    this.fetching = true;
    this.refetchQueued = false;
    const controller = new AbortController();
    this.fetchController = controller;
    try {
      const data = await this.opts.fetchView(controller.signal);
      if (this.disposed || controller.signal.aborted) return false;
      this.opts.onData(data);
      this.dispatch({
        type: initial ? 'INITIAL_LOADED' : 'REFETCH_LOADED',
        seq: data.seq,
        at: this.now(),
      });
      return true;
    } catch (error) {
      if (this.disposed || controller.signal.aborted) return false;
      if (error instanceof AdminApiError && error.status === 401) {
        this.dispose();
        this.opts.onUnauthorized();
        return false;
      }
      if (error instanceof AdminApiError && (error.status === 403 || error.status === 404)) {
        this.closeStream();
        this.clearTimers('poll');
        this.dispatch({ type: 'STREAM_FATAL', error });
      }
      this.opts.onLoadError(error);
      return false;
    } finally {
      this.fetching = false;
      if (this.fetchController === controller) this.fetchController = null;
      if (this.refetchQueued && !this.disposed && !this.state.hidden) {
        this.refetchQueued = false;
        void this.runFetch(false);
      }
    }
  }

  private scheduleRefetch(): void {
    if (this.disposed || this.state.hidden || this.timers.coalesce) return;
    this.timers.coalesce = setTimeout(() => {
      delete this.timers.coalesce;
      if (!this.disposed && !this.state.hidden) void this.runFetch(false);
    }, LIVE_TIMINGS.coalesceMs);
  }

  private openStream(): void {
    if (this.disposed || this.state.mode === 'error' || this.state.mode === 'polling') return;
    this.closeStream();
    const after = this.state.lastEventId;
    const qs = after !== null ? `?after=${encodeURIComponent(after)}` : '';
    const url = `/api/admin/branches/${encodeURIComponent(this.opts.branchId)}/stream${qs}`;
    this.stream = this.streamFactory(url, after, {
      onOpen: () => {
        if (this.disposed) return;
        const reconnected = this.hasOpenedOnce;
        this.hasOpenedOnce = true;
        this.dispatch({ type: 'STREAM_OPENED' });
        this.resetSilenceTimer();
        if (reconnected && !this.state.hidden) this.scheduleRefetch();
      },
      onHeartbeat: () => !this.disposed && this.resetSilenceTimer(),
      onEvent: (ev) => this.handleEvent(ev),
      onHttpError: (err) => this.handleStreamHttpError(err),
      onDisconnect: () => this.handleDisconnect(false),
    });
  }

  private handleEvent(ev: SseEvent): void {
    if (this.disposed) return;
    this.resetSilenceTimer();
    if (ev.event === 'reset') {
      this.dispatch({ type: 'STREAM_RESET', seq: parseResetSeq(ev.data) });
      if (!this.state.hidden) this.scheduleRefetch();
    } else if (ev.event === 'changed') {
      const hint = parseChangedHint(ev.id, ev.data);
      const relevant = this.opts.shouldRefetch ? this.opts.shouldRefetch(hint) : true;
      this.dispatch({ type: 'STREAM_CHANGED', eventId: ev.id, relevant });
      if (relevant && !this.state.hidden) this.scheduleRefetch();
    }
  }

  private handleStreamHttpError(err: AdminApiError): void {
    if (this.disposed) return;
    this.closeStream();
    if (err.status === 401) {
      this.dispose();
      return this.opts.onUnauthorized();
    }
    if (err.status === 403 || err.status === 404) {
      this.dispatch({ type: 'STREAM_FATAL', error: err });
      return this.opts.onLoadError(err);
    }
    if (err.status === 429 && err.code === 'STREAM_LIMIT') {
      this.dispatch({ type: 'STREAM_LIMIT' });
      this.clearTimers('poll');
      this.timers.poll = setInterval(() => {
        if (!this.disposed && !this.state.hidden && this.isOnline()) void this.runFetch(false);
      }, LIVE_TIMINGS.streamLimitPollMs);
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
    this.clearTimers('reconnect');
    this.timers.reconnect = setTimeout(() => {
      delete this.timers.reconnect;
      if (!this.disposed && this.isOnline()) this.openStream();
    }, delay);
  }

  private resetSilenceTimer(): void {
    this.clearTimers('silence');
    this.timers.silence = setTimeout(() => {
      delete this.timers.silence;
      this.handleDisconnect(true);
    }, LIVE_TIMINGS.silenceTimeoutMs);
  }
  private closeStream(): void {
    this.clearTimers('silence');
    this.stream?.close();
    this.stream = null;
  }
  private clearTimers(...kinds: ('silence' | 'reconnect' | 'coalesce' | 'poll')[]): void {
    for (const k of kinds) {
      const h = this.timers[k];
      if (!h) continue;
      if (k === 'poll') clearInterval(h);
      else clearTimeout(h);
      delete this.timers[k];
    }
  }
}
