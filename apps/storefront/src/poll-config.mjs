// Shared by next.config.mjs (checked once when the server starts) and the point page (per
// request), so a server started with the lab setting outside local mode refuses to start.

/** Bounds of the lab interval: fast enough for the browser tests, never slower than production. */
export const GUEST_POLL_MIN_MS = 250;
export const GUEST_POLL_MAX_MS = 10_000;

/**
 * The guest status poll interval override (QR_GUEST_POLL_MS), or undefined for the production
 * schedule (10 s, src/components/roundPolling.ts). Lab only: like the API's local-only settings
 * (apps/api/src/config.ts, refuseLocalOnly) it is refused, even empty, unless QR_MODE=local.
 *
 * @param {Readonly<Record<string, string | undefined>>} env
 * @returns {number | undefined}
 */
export function guestPollMs(env) {
  const raw = env.QR_GUEST_POLL_MS;
  if (raw === undefined) return undefined;
  if (env.QR_MODE !== 'local')
    throw new Error('QR_GUEST_POLL_MS is for local mode only (QR_MODE=local).');
  const ms = /^\d+$/.test(raw) ? Number(raw) : NaN;
  if (!(ms >= GUEST_POLL_MIN_MS && ms <= GUEST_POLL_MAX_MS))
    throw new Error(
      `QR_GUEST_POLL_MS must be ${GUEST_POLL_MIN_MS}–${GUEST_POLL_MAX_MS} milliseconds.`,
    );
  return ms;
}

/**
 * What the guest page needs from the server's environment: the lab poll interval and whether
 * the server runs in local mode (QR_MODE=local), where the lab payment simulator's http loopback
 * address may be opened (src/components/payNavigation.ts). Outside local mode only https.
 *
 * @param {Readonly<Record<string, string | undefined>>} env
 * @returns {{ pollMs: number | undefined, localMode: boolean }}
 */
export function guestRuntime(env) {
  return { pollMs: guestPollMs(env), localMode: env.QR_MODE === 'local' };
}
