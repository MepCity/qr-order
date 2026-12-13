/*
 * Serialises order submissions of one service point across the tabs of this browser, so that a
 * tab re-reads what another one stored (pending attempt, recorded drafts) before it sends.
 * Web Locks when available; otherwise a lease in localStorage, which is best effort: the API's
 * per-visit Idempotency-Key still turns a duplicate of the same draft into a replay.
 */

type LockManagerLike = {
  request: <T>(name: string, callback: () => Promise<T>) => Promise<T>;
};

export type LockEnv = {
  locks: LockManagerLike | undefined;
  storage: Storage | undefined;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  owner: string;
};

export const LEASE_MS = 30_000;
const POLL_MS = 100;
/** Time for a concurrent writer's lease to land before this tab checks it won. */
const SETTLE_MS = 40;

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
      ? { request: async (name, callback) => await locks.request(name, callback) }
      : undefined,
    storage,
    now: () => Date.now(),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    owner: Math.random().toString(36).slice(2) + Date.now().toString(36),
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
  // A holder renews its lease while it works; one that went away is waited out once.
  const giveUp = env.now() + 2 * LEASE_MS;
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

export async function withSubmitLock<T>(
  point: string | null,
  work: () => Promise<T>,
  env: LockEnv = browserEnv(),
): Promise<T> {
  const name = 'qr:submit:v1:' + (point ?? 'none');
  if (point === null) return work();
  if (env.locks) return env.locks.request(name, work);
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
