import { closeSync, openSync, readFileSync, rmSync, statSync, writeSync } from 'node:fs';
import { uptime } from 'node:os';
import { isStageUp } from './pid-identity.mjs';

/** The pid in a lock file, or null when it is missing or unreadable. */
export function readLockPid(file) {
  try {
    const pid = Number(readFileSync(file, 'utf8'));
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

/** The pid of a running `stage up` according to the lock file, or null. */
export function runningUp(file, isUp = isStageUp) {
  const pid = readLockPid(file);
  return pid !== null && pid !== process.pid && isUp(pid) ? pid : null;
}

const EMPTY_GRACE_MS = 2000;

/**
 * One `up` per state directory: the lock file holds the running supervisor's pid. It is stale
 * unless that pid is a live `stage.mjs up` other than this process, or when it predates the last
 * boot (power loss leaves it behind). A stale lock is removed and taken with an exclusive create;
 * losing that race means someone else just took it, so we refuse.
 *
 * @returns {() => void} release function
 */
export function acquireLock(
  file,
  {
    isUp = isStageUp,
    now = () => Date.now(),
    uptimeSeconds = () => uptime(),
    pid = process.pid,
  } = {},
) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = openSync(file, 'wx', 0o600);
      writeSync(fd, String(pid));
      closeSync(fd);
      return () => {
        try {
          if (readFileSync(file, 'utf8') === String(pid)) rmSync(file);
        } catch {}
      };
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      if (attempt > 0) throw new Error('`pnpm stage up` is already running (lock ' + file + ').');
      let owner = null;
      let mtimeMs;
      try {
        owner = readLockPid(file);
        mtimeMs = statSync(file).mtimeMs;
      } catch {
        continue; // vanished meanwhile: try the exclusive create once more
      }
      const age = now() - mtimeMs;
      if (owner === null && age < EMPTY_GRACE_MS)
        throw new Error('`pnpm stage up` is starting in another process.');
      const beforeBoot = mtimeMs < now() - uptimeSeconds() * 1000;
      if (!beforeBoot && owner !== null && owner !== pid && isUp(owner))
        throw new Error('`pnpm stage up` is already running (pid ' + owner + ').');
      rmSync(file, { force: true });
    }
  }
  throw new Error('Could not lock ' + file);
}
