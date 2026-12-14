import type { FeedKind } from '@qr/domain';
import type { AdminApiError } from './errors';
import type { StreamFactory } from './sse-transport';

export interface LiveViewPayload {
  readonly seq: number;
}

export interface LiveControllerOptions<T extends LiveViewPayload> {
  readonly branchId: string;
  readonly fetchView: (signal: AbortSignal) => Promise<T>;
  readonly shouldRefetch?: (signal: StreamChangedSignal) => boolean;
  readonly onData: (data: T) => void;
  readonly onStateChange: (state: LiveStreamState) => void;
  readonly onLoadError: (error: unknown) => void;
  readonly onUnauthorized: () => void;
  readonly streamFactory?: StreamFactory;
  readonly now?: () => number;
  readonly random?: () => number;
  readonly isHidden?: () => boolean;
  readonly isOnline?: () => boolean;
}

export type ConnectionMode =
  'connecting' | 'live' | 'reconnecting' | 'polling' | 'offline' | 'error';

export interface LiveStreamState {
  readonly mode: ConnectionMode;
  readonly lastEventId: string | null;
  readonly lastUpdatedAt: number | null;
  readonly reconnectAttempt: number;
  readonly hidden: boolean;
  readonly dirtyWhileHidden: boolean;
  readonly fatalError: AdminApiError | null;
  readonly pollingReason: 'stream_limit' | null;
}

export interface StreamChangedSignal {
  readonly id: string | null;
  readonly kind: FeedKind | null;
  readonly stationId: string | null;
}

export type LiveStreamAction =
  | { readonly type: 'INITIAL_LOADED'; readonly seq: number; readonly at: number }
  | { readonly type: 'REFETCH_LOADED'; readonly seq: number; readonly at: number }
  | { readonly type: 'STREAM_OPENED' }
  | { readonly type: 'STREAM_CHANGED'; readonly eventId: string | null; readonly relevant: boolean }
  | { readonly type: 'STREAM_RESET'; readonly seq: number | null }
  | { readonly type: 'STREAM_DISCONNECTED'; readonly online: boolean }
  | { readonly type: 'STREAM_SILENT'; readonly online: boolean }
  | { readonly type: 'STREAM_LIMIT' }
  | { readonly type: 'STREAM_FATAL'; readonly error: AdminApiError }
  | { readonly type: 'VISIBILITY_CHANGED'; readonly hidden: boolean }
  | { readonly type: 'DIRTY_CONSUMED' }
  | { readonly type: 'ONLINE' }
  | { readonly type: 'OFFLINE' };

export const LIVE_TIMINGS = {
  /** Heartbeat is 20 s; silence past 45 s triggers reconnect with backoff + jitter. */
  silenceTimeoutMs: 45_000,
  /** Coalesce burst of changed events before triggering a view refetch. */
  coalesceMs: 120,
  /** Fallback polling interval when the API answers 429 STREAM_LIMIT. */
  streamLimitPollMs: 15_000,
  /** After STREAM_LIMIT the stream is tried again after Retry-After, or this, plus jitter. */
  streamLimitRetryMs: 60_000,
  streamLimitJitterMs: 15_000,
  /** Base reconnect delay and ceiling for exponential backoff (full jitter below it). */
  reconnectBaseMs: 1_000,
  reconnectMaxMs: 30_000,
} as const;

export function initialLiveStreamState(hidden = false, online = true): LiveStreamState {
  return {
    mode: online ? 'connecting' : 'offline',
    lastEventId: null,
    lastUpdatedAt: null,
    reconnectAttempt: 0,
    hidden,
    dirtyWhileHidden: false,
    fatalError: null,
    pollingReason: null,
  };
}

const unit = (random: () => number) => Math.max(0, Math.min(0.9999, random()));

/**
 * Exponential backoff with full jitter: a uniform delay in [0, min(30 s, 1 s × 2^attempt)), so
 * many screens that lost the same server spread their reconnects instead of arriving together.
 * Injectable `random` for deterministic tests.
 */
export function reconnectDelayMs(attempt: number, random: () => number = Math.random): number {
  const ceiling = Math.min(
    LIVE_TIMINGS.reconnectMaxMs,
    LIVE_TIMINGS.reconnectBaseMs * 2 ** Math.max(0, attempt),
  );
  return Math.floor(unit(random) * ceiling);
}

/** When to try the stream again after 429 STREAM_LIMIT: Retry-After (or 60 s) plus jitter. */
export function streamLimitRetryMs(
  retryAfterSeconds: number | undefined,
  random: () => number = Math.random,
): number {
  const base =
    retryAfterSeconds !== undefined && retryAfterSeconds > 0
      ? retryAfterSeconds * 1000
      : LIVE_TIMINGS.streamLimitRetryMs;
  return base + Math.floor(unit(random) * LIVE_TIMINGS.streamLimitJitterMs);
}

export function liveStreamReducer(
  state: LiveStreamState,
  action: LiveStreamAction,
): LiveStreamState {
  switch (action.type) {
    case 'INITIAL_LOADED':
      return {
        ...state,
        lastEventId: String(action.seq),
        lastUpdatedAt: action.at,
        fatalError: null,
      };
    case 'REFETCH_LOADED':
      return {
        ...state,
        lastEventId:
          state.lastEventId === null || Number(state.lastEventId) < action.seq
            ? String(action.seq)
            : state.lastEventId,
        lastUpdatedAt: action.at,
        dirtyWhileHidden: false,
      };
    case 'STREAM_OPENED':
      return {
        ...state,
        mode: 'live',
        reconnectAttempt: 0,
        fatalError: null,
        pollingReason: null,
      };
    case 'STREAM_CHANGED':
      return {
        ...state,
        lastEventId: action.eventId ?? state.lastEventId,
        dirtyWhileHidden: state.dirtyWhileHidden || (state.hidden && action.relevant),
      };
    case 'STREAM_RESET':
      return {
        ...state,
        lastEventId: action.seq !== null ? String(action.seq) : state.lastEventId,
        dirtyWhileHidden: state.hidden ? true : state.dirtyWhileHidden,
      };
    case 'STREAM_DISCONNECTED':
    case 'STREAM_SILENT':
      return {
        ...state,
        mode: action.online ? 'reconnecting' : 'offline',
        reconnectAttempt: action.online ? state.reconnectAttempt + 1 : 0,
      };
    case 'STREAM_LIMIT':
      return {
        ...state,
        mode: 'polling',
        reconnectAttempt: 0,
        pollingReason: 'stream_limit',
        fatalError: null,
      };
    case 'STREAM_FATAL':
      return {
        ...state,
        mode: 'error',
        fatalError: action.error,
        pollingReason: null,
      };
    case 'VISIBILITY_CHANGED':
      return {
        ...state,
        hidden: action.hidden,
      };
    case 'DIRTY_CONSUMED':
      return state.dirtyWhileHidden ? { ...state, dirtyWhileHidden: false } : state;
    case 'OFFLINE':
      return {
        ...state,
        mode: 'offline',
        reconnectAttempt: 0,
      };
    case 'ONLINE':
      if (state.mode === 'error' || state.mode === 'polling') return state;
      return {
        ...state,
        mode: 'reconnecting',
        reconnectAttempt: 0,
      };
  }
}

/**
 * Extracts only routing hints (`kind`, `stationId`) from a `changed` event payload.
 * Never trusts event data for entity content; views always refetch from their own endpoint.
 */
export function parseChangedHint(id: string | null, rawData: string): StreamChangedSignal {
  try {
    const parsed = JSON.parse(rawData) as { kind?: unknown; stationId?: unknown };
    const kind = typeof parsed.kind === 'string' ? (parsed.kind as FeedKind) : null;
    const stationId = typeof parsed.stationId === 'string' ? parsed.stationId : null;
    return { id, kind, stationId };
  } catch {
    return { id, kind: null, stationId: null };
  }
}

/** Extracts `seq` from a `reset` event payload, or null when missing/malformed. */
export function parseResetSeq(rawData: string): number | null {
  try {
    const parsed = JSON.parse(rawData) as { seq?: unknown };
    return typeof parsed.seq === 'number' && Number.isSafeInteger(parsed.seq) && parsed.seq >= 0
      ? parsed.seq
      : null;
  } catch {
    return null;
  }
}
