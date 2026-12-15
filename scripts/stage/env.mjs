import { CLIENT_HEADER } from './config.mjs';
import { roleUrl } from './state.mjs';

/**
 * The environment of every stage process, derived from the lab's (scripts/lab.mjs, same variable
 * names) with the stage's differences: the public https origins, no simulator variables, no
 * QR_STAFF_COOKIE_INSECURE (the staff cookie is `__Host-qr-staff`, Secure), mail disabled, the
 * production rate limits unless init was given --rate-limit-factor. Only the API runs with
 * QR_MODE=local, which it requires; every other process leaves it unset, so their own checks are
 * the strict ones (https browser origins, proxy trust mandatory in the panel, no loopback
 * fallbacks). Nothing of the operator's shell environment is passed on besides `BASE_NAMES`.
 */

const BASE_NAMES = ['PATH', 'HOME', 'USER', 'LOGNAME', 'TMPDIR', 'LANG', 'LC_ALL', 'TZ'];

export function baseEnv(env = process.env) {
  const base = {};
  for (const name of BASE_NAMES) if (env[name] !== undefined) base[name] = env[name];
  return base;
}

const loopback = (port) => 'http://127.0.0.1:' + port;

/**
 * @param {object} state the parsed state.json
 * @param {Record<string, string>} base
 * @returns {Record<string, Record<string, string>>} one environment per process name
 */
export function buildEnvs(state, base = baseEnv()) {
  const { origins, ports, secrets, paymentKeys } = state;
  const apiOrigin = loopback(ports.api);
  const next = { ...base, NEXT_TELEMETRY_DISABLED: '1' };
  const api = {
    ...base,
    QR_MODE: 'local',
    PORT: String(ports.api),
    QR_DEMO_DATABASE: roleUrl(state, 'runtime'),
    QR_STAFF_DATABASE: roleUrl(state, 'staff'),
    QR_PANEL_ORIGIN: origins.panel,
    QR_MAIL_MODE: 'disabled',
    QR_HOOKS_DATABASE: roleUrl(state, 'hooks'),
    QR_PAYMENTS_PUBLIC_KEY: paymentKeys.publicKey,
    QR_PAYMENTS_RETURN_BASE: origins.web,
    QR_PAYMENTS_HOOK_BASE: origins.hook,
    // The web servers and the hook edge prove themselves with this secret from loopback and name
    // the client in X-QR-Client-Address (apps/api/src/rate-limit/client-address.ts).
    QR_TRUST_PROXY_SECRET: secrets.proxy,
    QR_TRUST_PROXY_ADDRESSES: '127.0.0.1',
    ...(state.rateLimitFactor ? { QR_RATE_LIMIT_FACTOR: state.rateLimitFactor } : {}),
  };
  const payments = {
    ...base,
    QR_PAYMENTS_DATABASE: roleUrl(state, 'payments'),
    QR_PAYMENTS_PRIVATE_KEYS: paymentKeys.privateKey,
    QR_PAYMENTS_RETURN_BASE: origins.web,
    QR_PAYMENTS_HOOK_BASE: origins.hook,
    ...(state.iyzicoReporting ? { QR_IYZICO_REPORTING: state.iyzicoReporting } : {}),
  };
  const storefront = {
    ...next,
    QR_API_ORIGIN: apiOrigin,
    QR_PROXY_SECRET: secrets.proxy,
    QR_CLIENT_ADDRESS_HEADER: CLIENT_HEADER,
  };
  const panel = {
    ...next,
    QR_API_ORIGIN: apiOrigin,
    QR_PANEL_ORIGIN: origins.panel,
    QR_STOREFRONT_ORIGIN: origins.web,
    QR_PROXY_SECRET: secrets.proxy,
    QR_CLIENT_ADDRESS_HEADER: CLIENT_HEADER,
  };
  const cleanup = { ...base, QR_WORKER_DATABASE: roleUrl(state, 'worker') };
  const edge = (kind, port, target) => ({
    ...base,
    QR_STAGE_EDGE: kind,
    QR_STAGE_EDGE_PORT: String(port),
    QR_STAGE_EDGE_TARGET: target,
  });
  return {
    api,
    payments,
    storefront,
    panel,
    'web-edge': {
      ...edge('page', ports.web, loopback(ports.webNext)),
      QR_CLIENT_ADDRESS_HEADER: CLIENT_HEADER,
    },
    'panel-edge': {
      ...edge('page', ports.panel, loopback(ports.panelNext)),
      QR_CLIENT_ADDRESS_HEADER: CLIENT_HEADER,
    },
    'hook-edge': { ...edge('hook', ports.hook, apiOrigin), QR_PROXY_SECRET: secrets.proxy },
    cleanup,
  };
}

/** The state values that are secrets; a test asserts none of them is printed or logged. */
export function secretValues(state) {
  return [
    state.secrets.postgres,
    state.secrets.proxy,
    ...Object.values(state.secrets.roles),
    state.paymentKeys.privateKey,
  ];
}
