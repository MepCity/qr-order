'use client';

import { useCallback, useRef, useState } from 'react';

/**
 * A synchronous single-holder lock for screen actions. A second tap in the same frame sees the
 * lock at once; a render-closure flag (`if (busy) return`) would still read the old render.
 */
export class ActionLock {
  private holder: string | null = null;

  get held(): string | null {
    return this.holder;
  }

  /** Takes the lock for `id`; false when anything holds it. */
  tryAcquire(id: string): boolean {
    if (this.holder !== null) return false;
    this.holder = id;
    return true;
  }

  release(id: string): void {
    if (this.holder === id) this.holder = null;
  }

  /** Runs `fn` under the lock; resolves false without running it when the lock is held. */
  async run(id: string, fn: () => Promise<void>): Promise<boolean> {
    if (!this.tryAcquire(id)) return false;
    try {
      await fn();
      return true;
    } finally {
      this.release(id);
    }
  }
}

export interface ActionLockState {
  /** Which action holds the lock, for rendering pending states. */
  readonly busyId: string | null;
  /** Runs `fn` unless another action runs; a double tap runs it once. */
  readonly run: (id: string, fn: () => Promise<void>) => Promise<boolean>;
}

/** One lock per screen: the ref decides, the state only renders it. */
export function useActionLock(): ActionLockState {
  const lock = useRef(new ActionLock());
  const [busyId, setBusyId] = useState<string | null>(null);
  const run = useCallback(
    (id: string, fn: () => Promise<void>) =>
      lock.current.run(id, async () => {
        setBusyId(id);
        try {
          await fn();
        } finally {
          setBusyId(null);
        }
      }),
    [],
  );
  return { busyId, run };
}
