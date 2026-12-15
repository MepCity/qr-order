import { IyzicoAdapter, ProviderRegistry, SimulatorAdapter } from '@qr/payments/service';
import pg from 'pg';
import { EXIT, describe, type CliOptions } from '../cli-main.js';
import { PaymentsConfigError, loadPaymentsConfig, type PaymentsConfig } from './config.js';
import type { PaymentsLog } from './context.js';
import { LoopSignal } from './loop-signal.js';
import { PaymentsService, type PaymentsServiceOptions } from './service.js';

/** The channel the database notifies when payments, refunds or events wait (0012). */
export const NOTIFY_CHANNEL = 'qr_payments';
const MAX_BACKOFF_MS = 60_000;
/** The LISTEN connection is opened again after 0.5 s, doubling, at most a minute. */
const LISTEN_BACKOFF_MS = 500;
/** How often the reconciliation lane looks for due accounts. */
const RECONCILE_CHECK_MS = 5 * 60_000;

/** The LISTEN connection, as the loop uses it (pg.Client; tests pass a failing one). */
export interface ListenClient {
  on(event: 'error', listener: (error: Error) => void): unknown;
  on(event: 'notification', listener: () => void): unknown;
  connect(): Promise<unknown>;
  query(sql: string): Promise<unknown>;
  end(): Promise<void>;
}

export interface PaymentsCommandOptions extends CliOptions {
  readonly args?: readonly string[];
  /** Resolves when the service should stop (tests; the CLI wires SIGINT and SIGTERM). */
  readonly stop?: Promise<void>;
  /** Tests: options passed through to the service (crash points, clock). */
  readonly service?: Partial<Pick<PaymentsServiceOptions, 'crash' | 'now' | 'maxRounds'>>;
  /** Tests: the LISTEN connection's factory. */
  readonly listenClient?: () => ListenClient;
}

export function jsonLog(out: (line: string) => void, err: (line: string) => void): PaymentsLog {
  return (level, event, fields = {}) =>
    (level === 'info' ? out : err)(
      JSON.stringify({ time: new Date().toISOString(), level, event, ...fields }),
    );
}

export function buildRegistry(
  config: Pick<
    PaymentsConfig,
    'simulatorOrigin' | 'simulatorRefundLookup' | 'httpTimeoutMs' | 'iyzicoReporting'
  >,
) {
  const registry = new ProviderRegistry();
  // iyzico in sandbox (TEST) only, always registered: the database hands out its accounts' work
  // only while payments.iyzicoEnabled is on (decision 58). There is no LIVE iyzico adapter.
  registry.register(
    new IyzicoAdapter({
      reporting: config.iyzicoReporting,
      http: { timeoutMs: config.httpTimeoutMs },
    }),
  );
  // The simulator is a provider like any other; its origin is configurable in local mode only,
  // and the database hands out its accounts' work only while payments.simulatorEnabled is on.
  if (config.simulatorOrigin)
    registry.register(
      new SimulatorAdapter({
        origin: config.simulatorOrigin,
        http: { timeoutMs: config.httpTimeoutMs },
        refundLookup: config.simulatorRefundLookup,
      }),
    );
  return registry;
}

/**
 * The payments service as a command: connects as qr_payments, then cycles until stopped —
 * woken by the database's notifications (LISTEN qr_payments) and by a periodic sweep, backing
 * off while the database fails. `--once` runs one full cycle (reconciliation included) and exits.
 */
export async function paymentsCommand(options: PaymentsCommandOptions): Promise<number> {
  const out = options.out ?? ((line) => process.stdout.write(line + '\n'));
  const err = options.err ?? ((line) => process.stderr.write(line + '\n'));
  const log = jsonLog(out, err);
  const once = options.args?.includes('--once') ?? false;
  let config: PaymentsConfig;
  try {
    config = loadPaymentsConfig(options.env);
  } catch (error) {
    if (!(error instanceof PaymentsConfigError)) throw error;
    log('error', 'payments_config_invalid', { variables: error.variables.join(',') });
    return EXIT.config;
  }
  const pool = new pg.Pool({
    connectionString: config.databaseUrl,
    application_name: 'qr-payments',
    // The lanes, the reconciliation lane and the claims.
    max: config.concurrency + 3,
    connectionTimeoutMillis: config.connectTimeoutMs,
    statement_timeout: 30_000,
    lock_timeout: 5_000,
    idle_in_transaction_session_timeout: 10_000,
  });
  pool.on('error', () => undefined);
  try {
    await pool.query('SELECT 1', []);
  } catch (error) {
    log('error', 'payments_failed', { stage: 'connect', ...describe(error) });
    await pool.end().catch(() => undefined);
    return EXIT.connect;
  }
  const service = new PaymentsService({
    db: pool,
    registry: buildRegistry(config),
    keys: config.keys,
    log,
    returnBase: config.returnBase,
    hookBase: config.hookBase,
    batchSize: config.batchSize,
    leaseSeconds: config.leaseSeconds,
    concurrency: config.concurrency,
    invalidEventsThreshold: config.invalidEventsThreshold,
    ...options.service,
  });
  try {
    if (once) {
      const result = await service.cycle({ expire: true });
      log('info', 'payments_cycle', { ...result });
      let reconcileFailed = false;
      await service.reconcile().catch((error: unknown) => {
        reconcileFailed = true;
        log('error', 'payments_step_failed', { step: 'reconcile', ...describe(error) });
      });
      return result.failures || result.claimFailures || reconcileFailed ? EXIT.failed : EXIT.ok;
    }
    const listenClient =
      options.listenClient ??
      (() =>
        new pg.Client({
          connectionString: config.databaseUrl,
          application_name: 'qr-payments-listen',
          connectionTimeoutMillis: config.connectTimeoutMs,
        }));
    return await loop(service, config, log, options.stop, listenClient);
  } finally {
    await pool.end().catch(() => undefined);
  }
}

async function loop(
  service: PaymentsService,
  config: PaymentsConfig,
  log: PaymentsLog,
  stop: Promise<void> | undefined,
  listenClient: () => ListenClient,
): Promise<number> {
  // Wait, nudge and stop (loop-signal.ts): a notification during a cycle skips the next wait,
  // one during a wait ends it, a back-off after failures is kept, stop wins.
  const signal = new LoopSignal();
  const nudge = () => signal.nudge();
  void stop?.then(() => signal.stop());
  const backoff = (failures: number) =>
    Math.min(MAX_BACKOFF_MS, config.sweepMs * 2 ** Math.min(failures, 10));
  // LISTEN: lost or refused, the connection is closed and opened again after a back-off; the
  // sweep keeps the service working meanwhile (finding 9).
  let listener: ListenClient | null = null;
  let listenFailures = 0;
  let listenAgainAt = 0;
  const listenFailed = (client: ListenClient) => {
    listenFailures++;
    listenAgainAt =
      Date.now() + Math.min(MAX_BACKOFF_MS, LISTEN_BACKOFF_MS * 2 ** Math.min(listenFailures, 10));
    log('warn', 'payments_listen_failed', { failures: listenFailures });
    if (listener === client) listener = null;
    void client.end().catch(() => undefined);
  };
  const listen = async () => {
    const client = listenClient();
    let failed = false;
    client.on('error', () => {
      if (failed) return;
      failed = true;
      const wasListening = listener === client;
      listenFailed(client);
      // A lost connection: the loop wakes to open it again after its back-off.
      if (wasListening) nudge();
    });
    client.on('notification', nudge);
    try {
      await client.connect();
      await client.query(`LISTEN ${NOTIFY_CHANNEL}`);
      if (failed) return;
      listener = client;
      listenFailures = 0;
    } catch {
      if (failed) return;
      failed = true;
      listenFailed(client);
    }
  };
  // Reconciliation: its own lane, never awaited by the cycles (MEDIUM 6).
  let reconciling: Promise<void> | null = null;
  let reconcileAt = 0;
  const reconcileLane = () => {
    if (reconciling || Date.now() < reconcileAt) return;
    reconcileAt = Date.now() + RECONCILE_CHECK_MS;
    reconciling = service
      .reconcile()
      .then(
        () => undefined,
        (error: unknown) =>
          log('error', 'payments_step_failed', { step: 'reconcile', ...describe(error) }),
      )
      .finally(() => {
        reconciling = null;
      });
  };
  log('info', 'payments_started', { simulator: config.simulatorOrigin !== null });
  let failures = 0;
  while (!signal.stopping) {
    if (!listener && Date.now() >= listenAgainAt) await listen();
    reconcileLane();
    const result = await service.cycle();
    // Only the database itself slows the loop; a failing item waits its own back-off.
    failures = result.claimFailures ? failures + 1 : 0;
    if (
      result.payments +
      result.refunds +
      result.events +
      result.rounds +
      result.failures +
      result.claimFailures
    )
      log('info', 'payments_cycle', { ...result });
    let delay = failures ? backoff(failures) : config.sweepMs;
    // Without LISTEN, the loop wakes when it is time to open it again.
    if (!listener) delay = Math.max(0, Math.min(delay, listenAgainAt - Date.now()));
    if (signal.stopping) break;
    await signal.wait(delay, failures > 0);
  }
  const closing = listener as ListenClient | null;
  await closing?.end().catch(() => undefined);
  await (reconciling as Promise<void> | null);
  log('info', 'payments_stopped');
  return EXIT.ok;
}
