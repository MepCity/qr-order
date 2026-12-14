import { AdminApiError } from './errors';
import {
  LIVE_TIMINGS,
  reconnectDelayMs,
  type LiveControllerOptions,
  type LiveViewPayload,
} from './live-stream';
import { LiveStreamCore } from './live-stream-core';

export type { LiveControllerOptions, LiveViewPayload };

/**
 * Orchestrates the view read, SSE stream, coalesced refetches, silence recovery, and fallback
 * polling. The stream opens after a successful read whenever none is open and the mode allows
 * it; a first read that fails transiently is retried with backoff and full jitter, so a single
 * 502 at start never leaves the screen non-live. After 429 STREAM_LIMIT the screen polls and
 * tries the stream again after Retry-After (or ~60 s) plus jitter.
 */
export class LiveStreamController<T extends LiveViewPayload> extends LiveStreamCore<T> {
  private fetchController: AbortController | null = null;
  private fetching = false;
  private refetchQueued = false;
  private loaded = false;
  private readAttempt = 0;

  async start(): Promise<void> {
    this.opts.onStateChange(this.state);
    await this.runFetch(true);
  }

  async reload(): Promise<void> {
    if (!this.disposed) await this.runFetch(false);
  }

  setHidden(hidden: boolean): void {
    if (this.disposed) return;
    const wasHidden = this.state.hidden;
    this.dispatch({ type: 'VISIBILITY_CHANGED', hidden });
    if (!wasHidden || hidden) return;
    // A change seen or a refetch queued while hidden, or polling mode: read now.
    if (this.state.dirtyWhileHidden || this.refetchQueued || this.state.mode === 'polling') {
      this.dispatch({ type: 'DIRTY_CONSUMED' });
      this.refetchQueued = false;
      void this.runFetch(!this.loaded);
    }
  }

  handleOffline(): void {
    if (this.disposed) return;
    this.closeStream();
    this.timers.clear('reconnect', 'poll', 'retry', 'streamRetry');
    this.dispatch({ type: 'OFFLINE' });
  }

  handleOnline(): void {
    if (this.disposed || this.state.mode === 'error') return;
    if (this.state.mode === 'polling') {
      if (!this.state.hidden) void this.runFetch(false);
      return;
    }
    this.dispatch({ type: 'ONLINE' });
    this.timers.clear('reconnect');
    // Nothing shown yet: read first, the stream follows the read.
    if (!this.loaded) void this.runFetch(true);
    else this.openStream();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.closeStream();
    this.timers.clearAll();
    this.fetchController?.abort();
    this.fetchController = null;
  }

  private async runFetch(initial: boolean): Promise<boolean> {
    if (this.disposed) return false;
    if (this.fetching) {
      this.refetchQueued = true;
      return false;
    }
    this.fetching = true;
    this.refetchQueued = false;
    this.timers.clear('retry');
    const controller = new AbortController();
    this.fetchController = controller;
    try {
      const data = await this.opts.fetchView(controller.signal);
      if (this.disposed || controller.signal.aborted) return false;
      const first = !this.loaded;
      this.loaded = true;
      this.readAttempt = 0;
      this.opts.onData(data);
      this.dispatch({
        type: initial || first ? 'INITIAL_LOADED' : 'REFETCH_LOADED',
        seq: data.seq,
        at: this.now(),
      });
      this.openStreamIfAllowed();
      return true;
    } catch (error) {
      if (this.disposed || controller.signal.aborted) return false;
      if (error instanceof AdminApiError && error.status === 401) {
        this.dispose();
        this.opts.onUnauthorized();
        return false;
      }
      // 403 and 404 are answers about the session or the branch: retrying cannot change them.
      if (error instanceof AdminApiError && (error.status === 403 || error.status === 404)) {
        this.closeStream();
        this.timers.clear('poll', 'streamRetry');
        this.dispatch({ type: 'STREAM_FATAL', error });
      } else if (!this.loaded && this.isOnline()) {
        // The first read failed (502, network): try again, spread out, until it works.
        const delay = reconnectDelayMs(this.readAttempt++, this.random);
        this.timers.timeout('retry', delay, () => void this.runFetch(true));
      }
      this.opts.onLoadError(error);
      return false;
    } finally {
      this.fetching = false;
      if (this.fetchController === controller) this.fetchController = null;
      // Hidden: the queued refetch stays queued and runs when the tab shows again.
      if (this.refetchQueued && !this.disposed && !this.state.hidden) {
        this.refetchQueued = false;
        void this.runFetch(false);
      }
    }
  }

  protected scheduleRefetch(): void {
    if (this.disposed || this.state.hidden || this.timers.has('coalesce')) return;
    this.timers.timeout('coalesce', LIVE_TIMINGS.coalesceMs, () => {
      if (this.disposed) return;
      if (this.state.hidden) this.refetchQueued = true;
      else void this.runFetch(false);
    });
  }

  protected pollRead(): void {
    void this.runFetch(false);
  }
}
