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
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState<boolean>(branchId !== null);
  const [error, setError] = useState<unknown>(undefined);
  const [stream, setStream] = useState<LiveStreamState>(() => initialLiveStreamState());

  const fetchRef = useRef(fetchView);
  fetchRef.current = fetchView;
  const filterRef = useRef(shouldRefetch);
  filterRef.current = shouldRefetch;
  const controllerRef = useRef<LiveStreamController<T> | null>(null);

  useEffect(() => {
    if (!branchId) {
      setData(null);
      setLoading(false);
      setError(undefined);
      setStream(initialLiveStreamState());
      return;
    }
    setLoading(true);
    setError(undefined);
    const controller = new LiveStreamController<T>({
      branchId,
      fetchView: (signal) => fetchRef.current(signal),
      shouldRefetch: (sig) => (filterRef.current ? filterRef.current(sig) : true),
      onData: (next) => {
        setData(next);
        setLoading(false);
        setError(undefined);
      },
      onStateChange: (next) => setStream(next),
      onLoadError: (err) => {
        setError(err);
        setLoading(false);
      },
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
  }, [branchId, viewKey, router]);

  const reload = useCallback(async () => {
    await controllerRef.current?.reload();
  }, []);

  return { data, loading, error, stream, reload };
}
