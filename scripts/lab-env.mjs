/**
 * The storefront's environment in every lab mode (demo and e2e), apart from what only browser
 * test runs add. Local mode is what lets the storefront open the lab payment simulator's http
 * loopback page (apps/storefront/src/poll-config.mjs, guestRuntime); without it the guest's
 * payment is never sent there (M-1). Kept apart from lab.mjs so a unit test can read it.
 *
 * @param {Readonly<Record<string, string | undefined>>} buildEnv
 * @param {string} apiOrigin
 * @returns {Record<string, string | undefined>}
 */
export function labWebEnv(buildEnv, apiOrigin) {
  return { ...buildEnv, QR_MODE: 'local', QR_API_ORIGIN: apiOrigin };
}
