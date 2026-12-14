import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AdminApiError } from './errors';
import { LIVE_TIMINGS, reconnectDelayMs } from './live-stream';
import { LiveStreamController } from './live-stream-controller';
import { createSseParser, type StreamFactory, type StreamHandlers } from './sse-transport';

interface FakeConnection {
  readonly url: string;
  readonly lastEventId: string | null;
  readonly handlers: StreamHandlers;
  closed: boolean;
}

function makeFakeStream() {
  const connections: FakeConnection[] = [];
  const factory: StreamFactory = (url, lastEventId, handlers) => {
    const conn: FakeConnection = { url, lastEventId, handlers, closed: false };
    connections.push(conn);
    return {
      close() {
        conn.closed = true;
      },
    };
  };
  return { connections, factory };
}

describe('SSE parser', () => {
  it('parses comment heartbeats, changed events, reset events, and multi-chunk frames', () => {
    const heartbeats: number[] = [];
    const events: { event: string; id: string | null; data: string }[] = [];
    const parser = createSseParser(
      () => heartbeats.push(1),
      (ev) => events.push(ev),
    );
    parser.push(': connected\n\n: heart');
    parser.push('beat\r\n\r\nid: 42\nevent: changed\ndata: {"seq":42,"kind":"TICKET"}\n\n');
    parser.push('event: reset\ndata: {"seq":99}\n\n');
    expect(heartbeats).toHaveLength(2);
    expect(events).toEqual([
      { event: 'changed', id: '42', data: '{"seq":42,"kind":"TICKET"}' },
      { event: 'reset', id: '42', data: '{"seq":99}' },
    ]);
  });
});

describe('LiveStreamController', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('loads initial view, opens stream at seq, coalesces bursts, and resumes with Last-Event-ID', async () => {
    const { connections, factory } = makeFakeStream();
    let seq = 10;
    let fetches = 0;
    const states: string[] = [];
    const ctrl = new LiveStreamController({
      branchId: 'b1',
      fetchView: () => {
        fetches++;
        return Promise.resolve({ seq });
      },
      onData: () => {},
      onStateChange: (s) => states.push(s.mode),
      onLoadError: () => {},
      onUnauthorized: () => {},
      streamFactory: factory,
      random: () => 0,
    });

    await ctrl.start();
    expect(fetches).toBe(1);
    expect(connections).toHaveLength(1);
    expect(connections[0]?.url).toBe('/api/admin/branches/b1/stream?after=10');
    expect(connections[0]?.lastEventId).toBe('10');

    connections[0]?.handlers.onOpen();
    expect(ctrl.getState().mode).toBe('live');

    // Burst of 3 changed events coalesces into a single refetch.
    seq = 13;
    for (const id of ['11', '12', '13']) {
      connections[0]?.handlers.onEvent({
        event: 'changed',
        id,
        data: JSON.stringify({ seq: Number(id), kind: 'TICKET' }),
      });
    }
    expect(fetches).toBe(1);
    await vi.advanceTimersByTimeAsync(LIVE_TIMINGS.coalesceMs);
    expect(fetches).toBe(2);
    expect(ctrl.getState().lastEventId).toBe('13');

    // Disconnect -> backoff reconnect using Last-Event-ID 13.
    connections[0]?.handlers.onDisconnect();
    expect(ctrl.getState().mode).toBe('reconnecting');
    await vi.advanceTimersByTimeAsync(reconnectDelayMs(0, () => 0));
    expect(connections).toHaveLength(2);
    expect(connections[1]?.lastEventId).toBe('13');
    connections[1]?.handlers.onOpen();
    expect(ctrl.getState().mode).toBe('live');
    await vi.advanceTimersByTimeAsync(LIVE_TIMINGS.coalesceMs);
    expect(fetches).toBe(3);

    ctrl.dispose();
    expect(connections[1]?.closed).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('detects silence past 45 s and reconnects with backoff; heartbeats reset the timer', async () => {
    const { connections, factory } = makeFakeStream();
    const ctrl = new LiveStreamController({
      branchId: 'b1',
      fetchView: () => Promise.resolve({ seq: 1 }),
      onData: () => {},
      onStateChange: () => {},
      onLoadError: () => {},
      onUnauthorized: () => {},
      streamFactory: factory,
      random: () => 0,
    });
    await ctrl.start();
    connections[0]?.handlers.onOpen();

    await vi.advanceTimersByTimeAsync(30_000);
    connections[0]?.handlers.onHeartbeat();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(ctrl.getState().mode).toBe('live');
    expect(connections).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(16_000);
    expect(ctrl.getState().mode).toBe('reconnecting');
    expect(connections[0]?.closed).toBe(true);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(connections).toHaveLength(2);
    ctrl.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('handles reset, 429 STREAM_LIMIT polling fallback, visibility pause, offline/online, and 401/403', async () => {
    const { connections, factory } = makeFakeStream();
    let fetches = 0;
    let unauthed = 0;
    const errors: unknown[] = [];
    let online = true;
    const ctrl = new LiveStreamController({
      branchId: 'b1',
      fetchView: () => {
        fetches++;
        return Promise.resolve({ seq: fetches * 10 });
      },
      onData: () => {},
      onStateChange: () => {},
      onLoadError: (e) => errors.push(e),
      onUnauthorized: () => unauthed++,
      streamFactory: factory,
      isOnline: () => online,
      random: () => 0,
    });
    await ctrl.start();
    connections[0]?.handlers.onOpen();

    // Hidden: stream stays open, changed events do not refetch until visible.
    ctrl.setHidden(true);
    connections[0]?.handlers.onEvent({ event: 'reset', id: null, data: '{"seq":50}' });
    await vi.advanceTimersByTimeAsync(500);
    expect(fetches).toBe(1);
    expect(ctrl.getState().dirtyWhileHidden).toBe(true);
    ctrl.setHidden(false);
    await Promise.resolve();
    expect(fetches).toBe(2);

    // Offline -> closes stream; online -> reconnects.
    online = false;
    ctrl.handleOffline();
    expect(ctrl.getState().mode).toBe('offline');
    online = true;
    ctrl.handleOnline();
    expect(connections).toHaveLength(2);

    // 429 STREAM_LIMIT -> switches to 15 s polling.
    connections[1]?.handlers.onHttpError(new AdminApiError(429, 'STREAM_LIMIT'));
    expect(ctrl.getState().mode).toBe('polling');
    await vi.advanceTimersByTimeAsync(LIVE_TIMINGS.streamLimitPollMs);
    expect(fetches).toBe(3);

    // 401 on stream in another controller triggers unauthorized and cleans up.
    const c2 = new LiveStreamController({
      branchId: 'b1',
      fetchView: () => Promise.resolve({ seq: 1 }),
      onData: () => {},
      onStateChange: () => {},
      onLoadError: () => {},
      onUnauthorized: () => unauthed++,
      streamFactory: factory,
    });
    await c2.start();
    connections[connections.length - 1]?.handlers.onHttpError(
      new AdminApiError(401, 'SESSION_INVALID'),
    );
    expect(unauthed).toBe(1);

    // 403 stops permanently.
    const c3 = new LiveStreamController({
      branchId: 'b1',
      fetchView: () => Promise.resolve({ seq: 1 }),
      onData: () => {},
      onStateChange: () => {},
      onLoadError: (e) => errors.push(e),
      onUnauthorized: () => {},
      streamFactory: factory,
    });
    await c3.start();
    connections[connections.length - 1]?.handlers.onHttpError(
      new AdminApiError(403, 'PERMISSION_DENIED'),
    );
    expect(c3.getState().mode).toBe('error');
    expect(errors).toHaveLength(1);

    ctrl.dispose();
    c2.dispose();
    c3.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });
});
