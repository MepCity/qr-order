'use client';

import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  initialLiveStreamState,
  type LiveStreamState,
  type StreamChangedSignal,
} from './live-stream';
import { LiveStreamController, type LiveViewPayload } from './live-stream-controller';

export interface LiveViewResult<T> {
  readonly data: T | null;
  readonly loading: boolean;
  readonly error: unknown;
  readonly stream: LiveStreamState;
  readonly reload: () => Promise<void>;
}

export interface LiveEventTargets {
  readonly doc: {
    readonly hidden: boolean;
    addEventListener(type: 'visibilitychange', listener: () => void): void;
    removeEventListener(type: 'visibilitychange', listener: () => void): void;
  };
  readonly win: {
    addEventListener(type: 'offline' | 'online', listener: () => void): void;
    removeEventListener(type: 'offline' | 'online', listener: () => void): void;
  };
}

/** Attaches visibility and network listeners to a controller and returns a cleanup callback. */
export function attachLiveListeners<T extends LiveViewPayload>(
  controller: Pick<
    LiveStreamController<T>,
    'setHidden' | 'handleOffline' | 'handleOnline' | 'dispose'
  >,
  targets: LiveEventTargets,
): () => void {
  const onVisibility = () => controller.setHidden(targets.doc.hidden);
  const onOffline = () => controller.handleOffline();
  const onOnline = () => controller.handleOnline();
  targets.doc.addEventListener('visibilitychange', onVisibility);
  targets.win.addEventListener('offline', onOffline);
  targets.win.addEventListener('online', onOnline);
  return () => {
    targets.doc.removeEventListener('visibilitychange', onVisibility);
    targets.win.removeEventListener('offline', onOffline);
    targets.win.removeEventListener('online', onOnline);
    controller.dispose();
  };
}

/** A value read for one view key (branch + view). */
export interface Keyed<V> {
  readonly key: string;
  readonly value: V;
}

/** The view key: a value read for another key is never shown under this one. */
export function liveViewKey(branchId: string | null, viewKey: string): string | null {
  return branchId === null ? null : branchId + '\u0000' + viewKey;
}

/** `entry`'s value if it was read for `key`, else undefined (another branch or station). */
export function valueFor<V>(entry: Keyed<V> | null, key: string | null): V | undefined {
  return entry !== null && key !== null && entry.key === key ? entry.value : undefined;
}

/**
 * Loads a branch-scoped operations view and keeps it current via `/api/admin/branches/:id/stream`.
 * Cleans up the stream, timers, and browser visibility/network listeners on unmount or key change.
 */
export function useLiveView<T extends LiveViewPayload>(
  branchId: string | null,
  viewKey: string,
  fetchView: (signal: AbortSignal) => Promise<T>,
  shouldRefetch?: (signal: StreamChangedSignal) => boolean,
): LiveViewResult<T> {
  const router = useRouter();
  const key = liveViewKey(branchId, viewKey);
  // Data and errors are kept with the key they were read for: when the branch or station changes,
  // the old view disappears in the same render, so its tickets are never shown or actionable
  // under the new header while the new view loads.
  const [dataEntry, setDataEntry] = useState<Keyed<T> | null>(null);
  const [errorEntry, setErrorEntry] = useState<Keyed<unknown> | null>(null);
  const [stream, setStream] = useState<LiveStreamState>(() => initialLiveStreamState());
  const data = valueFor(dataEntry, key) ?? null;
  const error = valueFor(errorEntry, key);
  const loading = key !== null && data === null && error === undefined;

  const fetchRef = useRef(fetchView);
  fetchRef.current = fetchView;
  const filterRef = useRef(shouldRefetch);
  filterRef.current = shouldRefetch;
  const controllerRef = useRef<LiveStreamController<T> | null>(null);

  useEffect(() => {
    setDataEntry(null);
    setErrorEntry(null);
    setStream(initialLiveStreamState());
    if (!branchId || key === null) return;
    const controller = new LiveStreamController<T>({
      branchId,
      fetchView: (signal) => fetchRef.current(signal),
      shouldRefetch: (sig) => (filterRef.current ? filterRef.current(sig) : true),
      onData: (next) => {
        setDataEntry({ key, value: next });
        setErrorEntry(null);
      },
      onStateChange: (next) => setStream(next),
      onLoadError: (err) => setErrorEntry({ key, value: err }),
      onUnauthorized: () => router.replace('/giris'),
      isHidden: () => (typeof document === 'undefined' ? false : document.hidden),
      isOnline: () => (typeof navigator === 'undefined' ? true : navigator.onLine),
    });
    controllerRef.current = controller;

    const detach = attachLiveListeners(controller, { doc: document, win: window });
    void controller.start();

    return () => {
      detach();
      if (controllerRef.current === controller) controllerRef.current = null;
    };
  }, [branchId, key, router]);

  const reload = useCallback(async () => {
    await controllerRef.current?.reload();
  }, []);

  return { data, loading, error, stream, reload };
}
