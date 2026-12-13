/*
 * The menu is fetched without the guest asking, so a rate-limited (429) answer is retried
 * automatically, but only a bounded number of times, never sooner than the server's Retry-After
 * and with jitter so that the phones at one busy point do not retry in lockstep. After that the
 * guest sees a "busy" state and retries by hand.
 */
export const MENU_RETRIES = 2;
export const MAX_RETRY_WAIT_MS = 8000;
const JITTER_MS = 600;

/** Milliseconds to wait before retry number `attempt` (0-based), or undefined to give up. */
export function menuRetryDelay(
  retryAfter: string | null,
  attempt: number,
  random: () => number = Math.random,
): number | undefined {
  if (attempt >= MENU_RETRIES) return undefined;
  const seconds = retryAfter === null ? NaN : Number(retryAfter);
  const base = Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 1000 * (attempt + 1);
  return Math.min(base, MAX_RETRY_WAIT_MS) + Math.floor(random() * JITTER_MS);
}

/** Resolves after `ms`, or rejects as soon as `signal` aborts. */
export function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const aborted = () => new DOMException('Aborted', 'AbortError');
    if (signal.aborted) {
      reject(aborted());
      return;
    }
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        reject(aborted());
      },
      { once: true },
    );
  });
}
