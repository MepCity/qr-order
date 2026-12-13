/*
 * Serialises order submissions of one service point across the tabs of this browser, so that a
 * tab re-reads what another one stored (pending attempt, recorded drafts) before it sends.
 * Web Locks when available; otherwise a lease in localStorage, which is best effort.
 *
 * The wait is bounded (LOCK_WAIT_MS): a tab frozen in the background, or one that never finishes,
 * must not keep the guest's submit busy forever. After that the work goes ahead without the lock;
 * the API's per-visit Idempotency-Key is the guarantee (a copy of the same draft is a replay,
 * docs/kararlar.md 13), the lock only saves a request and shows the outcome earlier.
 */

type LockManagerLike = {
  request: <T>(
    name: string,
    options: { signal: AbortSignal },
    callback: () => Promise<T>,
  ) => Promise<T>;
};

export type LockEnv = {
  locks: LockManagerLike | undefined;
  storage: Storage | undefined;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  owner: string;
  /** How long to wait for another tab before going ahead without the lock. */
  waitMs: number;
  /** A signal that aborts after `ms` (injectable for tests). */
  timeout: (ms: number) => AbortSignal;
};

export const LOCK_WAIT_MS = 20_000;
/** Shorter than LOCK_WAIT_MS, so a lease whose holder went away is waited out, not given up on. */
export const LEASE_MS = 15_000;
const POLL_MS = 100;
/** Time for a concurrent writer's lease to land before this tab checks it won. */
const SETTLE_MS = 40;

function afterTimeout(ms: number): AbortSignal {
  const controller = new AbortController();
  setTimeout(() => controller.abort(), ms);
  return controller.signal;
}

function browserEnv(): LockEnv {
  let storage: Storage | undefined;
  try {
    storage = localStorage;
  } catch {
    storage = undefined;
  }
  const locks = typeof navigator === 'object' ? navigator.locks : undefined;
  return {
    locks: locks
      ? {
          request: async (name, options, callback) => await locks.request(name, options, callback),
        }
      : undefined,
    storage,
    now: () => Date.now(),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    owner: Math.random().toString(36).slice(2) + Date.now().toString(36),
    waitMs: LOCK_WAIT_MS,
    timeout: afterTimeout,
  };
}

type Lease = { owner: string; until: number };

function readLease(storage: Storage, name: string): Lease | undefined {
  try {
    const value = JSON.parse(storage.getItem(name) ?? 'null') as Partial<Lease> | null;
    return typeof value?.owner === 'string' && typeof value.until === 'number'
      ? { owner: value.owner, until: value.until }
      : undefined;
  } catch {
    return undefined;
  }
}

async function acquireLease(storage: Storage, name: string, env: LockEnv): Promise<boolean> {
  // A holder renews its lease while it works; one that went away is waited out (LEASE_MS).
  const giveUp = env.now() + env.waitMs;
  for (;;) {
    const held = readLease(storage, name);
    if (!held || held.until <= env.now() || held.owner === env.owner) {
      storage.setItem(name, JSON.stringify({ owner: env.owner, until: env.now() + LEASE_MS }));
      await env.sleep(SETTLE_MS);
      if (readLease(storage, name)?.owner === env.owner) return true;
    }
    if (env.now() >= giveUp) return false;
    await env.sleep(POLL_MS);
  }
}

async function withWebLock<T>(
  locks: LockManagerLike,
  name: string,
  work: () => Promise<T>,
  env: LockEnv,
): Promise<T> {
  let started = false;
  try {
    return await locks.request(name, { signal: env.timeout(env.waitMs) }, () => {
      started = true;
      return work();
    });
  } catch (error) {
    // The wait timed out (or the lock could not be requested at all): go ahead without it.
    // An error of the work itself is the caller's.
    if (started) throw error;
    return work();
  }
}

export async function withSubmitLock<T>(
  point: string | null,
  work: () => Promise<T>,
  env: LockEnv = browserEnv(),
): Promise<T> {
  const name = 'qr:submit:v1:' + (point ?? 'none');
  if (point === null) return work();
  if (env.locks) return withWebLock(env.locks, name, work, env);
  const storage = env.storage;
  if (!storage) return work();
  let acquired = false;
  try {
    acquired = await acquireLease(storage, name, env);
  } catch {
    // Storage refused the lease: the API's idempotency is the only guard left.
  }
  if (!acquired) return work();
  let done = false;
  const renew = async () => {
    while (!done) {
      await env.sleep(LEASE_MS / 3);
      if (done || readLease(storage, name)?.owner !== env.owner) return;
      try {
        storage.setItem(name, JSON.stringify({ owner: env.owner, until: env.now() + LEASE_MS }));
      } catch {}
    }
  };
  void renew();
  try {
    return await work();
  } finally {
    done = true;
    try {
      if (readLease(storage, name)?.owner === env.owner) storage.removeItem(name);
    } catch {}
  }
}
