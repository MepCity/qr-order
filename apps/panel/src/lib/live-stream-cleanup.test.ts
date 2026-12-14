import { afterEach, describe, expect, it, vi } from 'vitest';
import { AdminApiError } from './errors';
import {
  initialLiveStreamState,
  liveStreamReducer,
  parseChangedHint,
  parseResetSeq,
} from './live-stream';
import { fetchStreamFactory } from './sse-transport';
import { attachLiveListeners, liveViewKey, valueFor, type LiveEventTargets } from './use-live-view';

describe('liveStreamReducer pure transitions', () => {
  it('transitions through connecting, live, reconnecting, polling, offline, and error', () => {
    let state = initialLiveStreamState(false, true);
    state = liveStreamReducer(state, { type: 'INITIAL_LOADED', seq: 7, at: 1100 });
    expect(state).toMatchObject({ lastEventId: '7', lastUpdatedAt: 1100 });

    state = liveStreamReducer(state, { type: 'STREAM_OPENED' });
    expect(state).toMatchObject({ mode: 'live', reconnectAttempt: 0 });

    state = liveStreamReducer(state, { type: 'VISIBILITY_CHANGED', hidden: true });
    state = liveStreamReducer(state, { type: 'STREAM_CHANGED', eventId: '8', relevant: true });
    expect(state).toMatchObject({ lastEventId: '8', dirtyWhileHidden: true });

    state = liveStreamReducer(state, { type: 'DIRTY_CONSUMED' });
    expect(state.dirtyWhileHidden).toBe(false);

    state = liveStreamReducer(state, { type: 'STREAM_DISCONNECTED', online: true });
    expect(state).toMatchObject({ mode: 'reconnecting', reconnectAttempt: 1 });

    state = liveStreamReducer(state, { type: 'STREAM_LIMIT' });
    expect(state.mode).toBe('polling');

    state = liveStreamReducer(state, { type: 'OFFLINE' });
    expect(state.mode).toBe('offline');

    state = liveStreamReducer(state, { type: 'ONLINE' });
    expect(state).toMatchObject({ mode: 'reconnecting', reconnectAttempt: 0 });

    const fatal = new AdminApiError(403, 'PERMISSION_DENIED');
    state = liveStreamReducer(state, { type: 'STREAM_FATAL', error: fatal });
    expect(state).toMatchObject({ mode: 'error', fatalError: fatal });
  });

  it('parses changed hints and reset sequence payloads safely', () => {
    expect(parseChangedHint('5', '{"kind":"TICKET","stationId":"s1"}')).toEqual({
      id: '5',
      kind: 'TICKET',
      stationId: 's1',
    });
    expect(parseChangedHint('6', 'not-json')).toEqual({ id: '6', kind: null, stationId: null });
    expect(parseResetSeq('{"seq":42}')).toBe(42);
    expect(parseResetSeq('{}')).toBeNull();
  });
});

describe('attachLiveListeners cleanup', () => {
  it('registers visibility/network listeners and removes all of them plus disposes on teardown', () => {
    const docListeners = new Map<string, Set<() => void>>();
    const winListeners = new Map<string, Set<() => void>>();
    let hidden = false;
    const targets: LiveEventTargets = {
      doc: {
        get hidden() {
          return hidden;
        },
        addEventListener(type, fn) {
          const set = docListeners.get(type) ?? new Set();
          set.add(fn);
          docListeners.set(type, set);
        },
        removeEventListener(type, fn) {
          docListeners.get(type)?.delete(fn);
        },
      },
      win: {
        addEventListener(type, fn) {
          const set = winListeners.get(type) ?? new Set();
          set.add(fn);
          winListeners.set(type, set);
        },
        removeEventListener(type, fn) {
          winListeners.get(type)?.delete(fn);
        },
      },
    };

    const calls: string[] = [];
    const detach = attachLiveListeners(
      {
        setHidden: (h) => calls.push(`hidden:${String(h)}`),
        handleOffline: () => calls.push('offline'),
        handleOnline: () => calls.push('online'),
        dispose: () => calls.push('dispose'),
      },
      targets,
    );

    hidden = true;
    docListeners.get('visibilitychange')?.forEach((fn) => fn());
    winListeners.get('offline')?.forEach((fn) => fn());
    winListeners.get('online')?.forEach((fn) => fn());
    expect(calls).toEqual(['hidden:true', 'offline', 'online']);

    detach();
    expect(calls).toEqual(['hidden:true', 'offline', 'online', 'dispose']);
    expect(docListeners.get('visibilitychange')?.size).toBe(0);
    expect(winListeners.get('offline')?.size).toBe(0);
    expect(winListeners.get('online')?.size).toBe(0);
  });
});

describe('fetchStreamFactory transport', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('sends Last-Event-ID, surfaces 429 STREAM_LIMIT, and aborts on close()', async () => {
    const headersSeen: HeadersInit[] = [];
    let aborted = false;
    const errors: AdminApiError[] = [];

    vi.stubGlobal(
      'fetch',
      vi.fn((_url: string, init?: RequestInit) => {
        if (init?.headers) headersSeen.push(init.headers);
        init?.signal?.addEventListener('abort', () => {
          aborted = true;
        });
        return Promise.resolve(
          new Response(JSON.stringify({ statusCode: 429, message: 'STREAM_LIMIT' }), {
            status: 429,
            headers: { 'content-type': 'application/json' },
          }),
        );
      }),
    );

    const conn = fetchStreamFactory('/api/admin/branches/b1/stream', '19', {
      onOpen: () => {},
      onHeartbeat: () => {},
      onEvent: () => {},
      onDisconnect: () => {},
      onHttpError: (err) => errors.push(err),
    });

    await vi.waitFor(() => expect(errors).toHaveLength(1));
    expect(errors[0]).toBeInstanceOf(AdminApiError);
    expect(errors[0]?.status).toBe(429);
    expect(errors[0]?.code).toBe('STREAM_LIMIT');
    expect(new Headers(headersSeen[0]).get('Last-Event-ID')).toBe('19');

    conn.close();
    expect(aborted).toBe(true);
  });
});

describe('live view data is kept with its branch and station', () => {
  it("never returns another branch's or station's view under the new key", () => {
    const kitchenA = liveViewKey('branch-a', 'board:kitchen');
    const entry = { key: kitchenA!, value: { seq: 3, tickets: ['A-1'] } };
    expect(valueFor(entry, kitchenA)).toEqual({ seq: 3, tickets: ['A-1'] });
    // Switching branch or station hides the old tickets in the same render.
    expect(valueFor(entry, liveViewKey('branch-b', 'board:kitchen'))).toBeUndefined();
    expect(valueFor(entry, liveViewKey('branch-a', 'board:bar'))).toBeUndefined();
    expect(valueFor(entry, liveViewKey(null, 'board:kitchen'))).toBeUndefined();
    expect(valueFor(null, kitchenA)).toBeUndefined();
    // Keys cannot collide by concatenation.
    expect(liveViewKey('a', 'bc')).not.toBe(liveViewKey('ab', 'c'));
  });
});
