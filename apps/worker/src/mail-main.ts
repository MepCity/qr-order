import pg from 'pg';
import {
  type CliOptions,
  DEFAULT_CONNECT_TIMEOUT_MS,
  EXIT,
  describe,
  positiveInteger,
} from './cli-main.js';
import { MAIL_DEFAULTS, type Mailer, mailerFor, runMail } from './mail.js';

/**
 * One mail delivery run as a command: reads the environment, picks the mailer (QR_MAIL_MODE),
 * connects as qr_mailer, delivers and reports one JSON line. `mailer` replaces the configured
 * one in tests. Returns the exit code instead of exiting.
 */
export async function mailCommand(options: CliOptions & { mailer?: Mailer }): Promise<number> {
  const out = options.out ?? ((line) => process.stdout.write(line + '\n'));
  const err = options.err ?? ((line) => process.stderr.write(line + '\n'));
  const report = (write: (line: string) => void, event: string, fields: object) =>
    write(JSON.stringify({ time: new Date().toISOString(), event, ...fields }));
  const { env } = options;

  const url = env.QR_MAILER_DATABASE;
  const panelOrigin = env.QR_PANEL_ORIGIN ?? '';
  const mode = env.QR_MAIL_MODE ?? 'disabled';
  const batchSize = positiveInteger(env, 'QR_MAIL_BATCH_SIZE', MAIL_DEFAULTS.batchSize);
  const connectTimeoutMs = positiveInteger(
    env,
    'QR_MAIL_CONNECT_TIMEOUT_MS',
    DEFAULT_CONNECT_TIMEOUT_MS,
  );
  const invalid = Object.entries({
    QR_MAILER_DATABASE:
      !url || !URL.canParse(url) || decodeURIComponent(new URL(url).username) !== 'qr_mailer',
    QR_PANEL_ORIGIN: !URL.canParse(panelOrigin) || new URL(panelOrigin).origin !== panelOrigin,
    QR_MAIL_MODE: mode !== 'log' && mode !== 'disabled',
    QR_MAIL_BATCH_SIZE: batchSize === undefined || batchSize > 100,
    QR_MAIL_CONNECT_TIMEOUT_MS: connectTimeoutMs === undefined,
  })
    .filter(([, bad]) => bad)
    .map(([name]) => name);
  if (invalid.length || batchSize === undefined || connectTimeoutMs === undefined) {
    report(err, 'mail_config_invalid', { variables: invalid });
    return EXIT.config;
  }
  const mailer =
    options.mailer ??
    mailerFor(
      { mode: mode === 'log' ? 'log' : 'disabled', runMode: env.QR_MODE, panelOrigin },
      out,
    );
  if ('refused' in mailer) {
    report(err, 'mail_config_invalid', { variables: ['QR_MAIL_MODE'], reason: mailer.refused });
    return EXIT.config;
  }

  const client = new pg.Client({
    connectionString: url,
    application_name: 'qr-mail',
    connectionTimeoutMillis: connectTimeoutMs,
    statement_timeout: 30_000,
    lock_timeout: 5_000,
  });
  client.on('error', () => undefined);
  try {
    await client.connect();
  } catch (error) {
    report(err, 'mail_failed', { stage: 'connect', error: describe(error) });
    return EXIT.connect;
  }
  try {
    const result = await runMail(client, mailer, panelOrigin, {
      ...MAIL_DEFAULTS,
      batchSize,
    });
    report(out, 'mail', result);
    return result.failed > 0 ? EXIT.failed : EXIT.ok;
  } catch (error) {
    report(err, 'mail_failed', { stage: 'run', error: describe(error) });
    return EXIT.failed;
  } finally {
    await client.end().catch(() => undefined);
  }
}
