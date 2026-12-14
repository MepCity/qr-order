import pg from 'pg';
import { CLEANUP_DEFAULTS, runCleanup } from './cleanup.js';

/** Exit codes of the cleanup command; schedulers can tell a misconfiguration from an outage. */
export const EXIT = Object.freeze({
  ok: 0,
  /** The run started but failed; it changed nothing that a later run cannot finish. */
  failed: 1,
  /** The environment is wrong; retrying will not help. */
  config: 2,
  /** The database could not be reached or refused the login (also on timeout). */
  connect: 3,
});

export interface CliOptions {
  readonly env: Readonly<Record<string, string | undefined>>;
  /** One JSON object per call; stdout for results, stderr for failures. */
  readonly out?: (line: string) => void;
  readonly err?: (line: string) => void;
}

export const DEFAULT_CONNECT_TIMEOUT_MS = 10_000;

/**
 * pg error messages name the user, host or database at most, never the password; the connection
 * string itself is never logged. Only the message and the SQLSTATE or system code are kept.
 */
export function describe(error: unknown): { message: string; code?: string } {
  if (!(error instanceof Error)) return { message: 'unknown error' };
  const code = (error as { code?: unknown }).code;
  return { message: error.message, ...(typeof code === 'string' ? { code } : {}) };
}

export function positiveInteger(
  env: CliOptions['env'],
  name: string,
  fallback: number,
): number | undefined {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value >= 1 ? value : undefined;
}

/**
 * One cleanup run as a command: reads the environment, connects as qr_worker, runs, and reports
 * one JSON line. Returns the exit code instead of exiting, so it can be tested in process.
 */
export async function cleanupCommand(options: CliOptions): Promise<number> {
  const out = options.out ?? ((line) => process.stdout.write(line + '\n'));
  const err = options.err ?? ((line) => process.stderr.write(line + '\n'));
  const report = (write: (line: string) => void, event: string, fields: object) =>
    write(JSON.stringify({ time: new Date().toISOString(), event, ...fields }));
  const { env } = options;

  const url = env.QR_WORKER_DATABASE;
  const settings = {
    batchSize: positiveInteger(env, 'QR_CLEANUP_BATCH_SIZE', CLEANUP_DEFAULTS.batchSize),
    sessionGraceMinutes: positiveInteger(
      env,
      'QR_CLEANUP_SESSION_GRACE_MINUTES',
      CLEANUP_DEFAULTS.sessionGraceMinutes,
    ),
    connectTimeoutMs: positiveInteger(
      env,
      'QR_CLEANUP_CONNECT_TIMEOUT_MS',
      DEFAULT_CONNECT_TIMEOUT_MS,
    ),
  };
  const invalid = Object.entries({
    QR_WORKER_DATABASE:
      !url || !URL.canParse(url) || decodeURIComponent(new URL(url).username) !== 'qr_worker',
    QR_CLEANUP_BATCH_SIZE: settings.batchSize === undefined,
    QR_CLEANUP_SESSION_GRACE_MINUTES: settings.sessionGraceMinutes === undefined,
    QR_CLEANUP_CONNECT_TIMEOUT_MS: settings.connectTimeoutMs === undefined,
  })
    .filter(([, bad]) => bad)
    .map(([name]) => name);
  const { batchSize, sessionGraceMinutes, connectTimeoutMs } = settings;
  if (
    invalid.length ||
    batchSize === undefined ||
    sessionGraceMinutes === undefined ||
    connectTimeoutMs === undefined
  ) {
    report(err, 'cleanup_config_invalid', { variables: invalid });
    return EXIT.config;
  }

  const client = new pg.Client({
    connectionString: url,
    application_name: 'qr-cleanup',
    connectionTimeoutMillis: connectTimeoutMs,
    statement_timeout: 30_000,
    lock_timeout: 5_000,
  });
  // A connection lost while idle must not crash the process with an unhandled 'error' event.
  client.on('error', () => undefined);
  try {
    await client.connect();
  } catch (error) {
    report(err, 'cleanup_failed', { stage: 'connect', error: describe(error) });
    return EXIT.connect;
  }
  try {
    const result = await runCleanup(client, { batchSize, sessionGraceMinutes });
    report(out, 'cleanup', result);
    return EXIT.ok;
  } catch (error) {
    report(err, 'cleanup_failed', { stage: 'run', error: describe(error) });
    return EXIT.failed;
  } finally {
    await client.end().catch(() => undefined);
  }
}
