import { SealingKeyError } from '@qr/payments';
import {
  HTTP_DEFAULTS,
  ProviderHttp,
  parsePrivateKeys,
  type PrivateSealingKey,
} from '@qr/payments/service';
import { LEASE_MARGIN_MS } from './context.js';
import { positiveInteger } from '../cli-main.js';

/**
 * The payments service's settings, from the environment (docs/tahsilat.md "G2a"). Errors name
 * variables only, never values: the private keys and the database password are secrets.
 */
export interface PaymentsConfig {
  readonly databaseUrl: string;
  readonly keys: ReadonlyMap<number, PrivateSealingKey>;
  /** The storefront's origin; the guest returns to {returnBase}/odeme/{return code}. */
  readonly returnBase: string;
  /** The API's public origin; providers notify {hookBase}/v1/hooks/payments/{account}. */
  readonly hookBase: string;
  /** The simulator's origin (local mode only); its adapter is registered only then. */
  readonly simulatorOrigin: string | null;
  /**
   * Whether the simulator adapter claims refund lookups (QR_SIMULATOR_REFUND_LOOKUP, `on` by
   * default; `off` only with a simulator): off plays an adapter that cannot look refunds up, so
   * an UNKNOWN refund goes to staff at once (decision 60, REFUND_UNRESOLVED).
   */
  readonly simulatorRefundLookup: boolean;
  /**
   * Whether the iyzico adapter may use iyzico's reporting service (QR_IYZICO_REPORTING, `off` by
   * default because reporting in sandbox is unconfirmed): a payment's status when its start answer
   * was lost, and refund lookups (capabilities.refundLookup). docs/tahsilat.md "G4a".
   */
  readonly iyzicoReporting: boolean;
  readonly batchSize: number;
  readonly leaseSeconds: number;
  readonly concurrency: number;
  readonly sweepMs: number;
  readonly httpTimeoutMs: number;
  /** Invalid notifications per account and hour before an INVALID_EVENTS finding. */
  readonly invalidEventsThreshold: number;
  readonly connectTimeoutMs: number;
}

export const PAYMENTS_DEFAULTS = Object.freeze({
  batchSize: 20,
  leaseSeconds: 60,
  concurrency: 4,
  sweepMs: 5_000,
  httpTimeoutMs: 10_000,
  invalidEventsThreshold: 20,
  connectTimeoutMs: 10_000,
});

export class PaymentsConfigError extends Error {
  constructor(readonly variables: readonly string[]) {
    super('invalid payments service settings: ' + variables.join(', '));
  }
}

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);

/** An http(s) origin without path, query or credentials; loopback http only in local mode. */
function origin(raw: string | undefined, local: boolean, loopbackOnly = false): string | null {
  if (!raw || !URL.canParse(raw)) return null;
  const url = new URL(raw);
  if (url.origin !== raw.replace(/\/$/, '') || url.username || url.password) return null;
  const loopback = LOOPBACK.has(url.hostname);
  if (loopbackOnly && !loopback) return null;
  if (url.protocol === 'https:') return url.origin;
  return url.protocol === 'http:' && loopback && local ? url.origin : null;
}

export function loadPaymentsConfig(
  env: Readonly<Record<string, string | undefined>>,
): PaymentsConfig {
  const local = env.QR_MODE === 'local';
  const bad: string[] = [];
  const url = env.QR_PAYMENTS_DATABASE;
  if (!url || !URL.canParse(url) || decodeURIComponent(new URL(url).username) !== 'qr_payments')
    bad.push('QR_PAYMENTS_DATABASE');
  let keys: ReadonlyMap<number, PrivateSealingKey> = new Map();
  try {
    keys = parsePrivateKeys(env.QR_PAYMENTS_PRIVATE_KEYS ?? '');
  } catch (error) {
    if (!(error instanceof SealingKeyError)) throw error;
    bad.push('QR_PAYMENTS_PRIVATE_KEYS');
  }
  const returnBase = origin(env.QR_PAYMENTS_RETURN_BASE, local);
  if (!returnBase) bad.push('QR_PAYMENTS_RETURN_BASE');
  const hookBase = origin(env.QR_PAYMENTS_HOOK_BASE, local);
  if (!hookBase) bad.push('QR_PAYMENTS_HOOK_BASE');
  const simulatorRaw = env.QR_SIMULATOR_ORIGIN;
  const simulatorOrigin = simulatorRaw ? origin(simulatorRaw, local, true) : null;
  if (simulatorRaw && (!local || !simulatorOrigin)) bad.push('QR_SIMULATOR_ORIGIN');
  const lookupRaw = env.QR_SIMULATOR_REFUND_LOOKUP;
  if (lookupRaw !== undefined && (!simulatorRaw || (lookupRaw !== 'on' && lookupRaw !== 'off')))
    bad.push('QR_SIMULATOR_REFUND_LOOKUP');
  const simulatorRefundLookup = lookupRaw !== 'off';
  const reportingRaw = env.QR_IYZICO_REPORTING;
  if (reportingRaw !== undefined && reportingRaw !== 'on' && reportingRaw !== 'off')
    bad.push('QR_IYZICO_REPORTING');
  const iyzicoReporting = reportingRaw === 'on';
  const number = (name: string, fallback: number, min: number, max: number) => {
    const value = positiveInteger(env, name, fallback);
    if (value === undefined || value < min || value > max) {
      bad.push(name);
      return fallback;
    }
    return value;
  };
  const settings = {
    batchSize: number('QR_PAYMENTS_BATCH_SIZE', PAYMENTS_DEFAULTS.batchSize, 1, 100),
    leaseSeconds: number('QR_PAYMENTS_LEASE_SECONDS', PAYMENTS_DEFAULTS.leaseSeconds, 5, 600),
    concurrency: number('QR_PAYMENTS_CONCURRENCY', PAYMENTS_DEFAULTS.concurrency, 1, 32),
    sweepMs: number('QR_PAYMENTS_SWEEP_MS', PAYMENTS_DEFAULTS.sweepMs, 100, 600_000),
    httpTimeoutMs: number(
      'QR_PAYMENTS_HTTP_TIMEOUT_MS',
      PAYMENTS_DEFAULTS.httpTimeoutMs,
      100,
      60_000,
    ),
    invalidEventsThreshold: number(
      'QR_PAYMENTS_INVALID_EVENTS_THRESHOLD',
      PAYMENTS_DEFAULTS.invalidEventsThreshold,
      1,
      100_000,
    ),
    connectTimeoutMs: number(
      'QR_PAYMENTS_CONNECT_TIMEOUT_MS',
      PAYMENTS_DEFAULTS.connectTimeoutMs,
      100,
      120_000,
    ),
  };
  // The slowest provider call (a read with its retries) must fit in a lease with its margin, or
  // the service could never make it (decision 61: no call is made the lease would not cover).
  const worst = new ProviderHttp({
    ...HTTP_DEFAULTS,
    timeoutMs: settings.httpTimeoutMs,
    origins: [],
  }).worstCaseMs(true);
  if (worst + 2 * LEASE_MARGIN_MS > settings.leaseSeconds * 1000)
    bad.push('QR_PAYMENTS_LEASE_SECONDS');
  if (bad.length || !url || !returnBase || !hookBase) throw new PaymentsConfigError(bad);
  return {
    databaseUrl: url,
    keys,
    returnBase,
    hookBase,
    simulatorOrigin,
    simulatorRefundLookup,
    iyzicoReporting,
    ...settings,
  };
}
