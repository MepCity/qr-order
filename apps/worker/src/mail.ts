/** Staff mail the database queues (identity.mail_outbox) and this job delivers as qr_mailer. */
export type StaffMailKind = 'INVITATION' | 'PASSWORD_RESET';

export interface StaffMail {
  readonly kind: StaffMailKind;
  readonly to: string;
  /** The panel page that takes the token; the token sits in the fragment, never in a query. */
  readonly link: string;
}

/** Delivers one mail or throws; a throw leaves the row for a later attempt. */
export interface Mailer {
  send(mail: StaffMail): Promise<void>;
}

/** `log`: local development only, prints the link. `disabled`: no delivery at all. */
export type MailMode = 'log' | 'disabled';

export interface MailerConfig {
  readonly mode: MailMode;
  /** QR_MODE of the process; the logging mailer runs only in `local`. */
  readonly runMode: string | undefined;
  readonly panelOrigin: string;
}

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);

/**
 * The mailer for a configuration, or why there is none. The logging mailer writes working links
 * to the log, so it is refused unless the process runs in local mode and the panel is on a
 * loopback address: a deployed worker never gets it by accident.
 */
export function mailerFor(
  config: MailerConfig,
  log: (line: string) => void,
): Mailer | { refused: string } {
  if (config.mode === 'disabled') return { refused: 'mail_disabled' };
  if (config.runMode !== 'local') return { refused: 'log_mailer_needs_local_mode' };
  if (!URL.canParse(config.panelOrigin) || !LOOPBACK.has(new URL(config.panelOrigin).hostname))
    return { refused: 'log_mailer_needs_loopback_panel' };
  return {
    send(mail) {
      log(JSON.stringify({ time: new Date().toISOString(), event: 'dev_mail', ...mail }));
      return Promise.resolve();
    },
  };
}

/** The panel link of a token: /davet for invitations, /sifre-sifirla for password resets. */
export function panelLink(origin: string, kind: StaffMailKind, token: string): string {
  return origin + (kind === 'INVITATION' ? '/davet#' : '/sifre-sifirla#') + token;
}

/** A pg Pool or Client connected as qr_mailer. */
export interface MailQueryable {
  query<R extends object>(sql: string, values: unknown[]): Promise<{ rows: R[] }>;
}

interface ClaimedMail {
  readonly id: string;
  readonly kind: StaffMailKind;
  readonly recipient: string;
  readonly token: string;
}

export interface MailOptions {
  readonly batchSize: number;
  /** Upper bound of batches per run, so one run always ends. */
  readonly maxBatches: number;
}

export const MAIL_DEFAULTS: MailOptions = Object.freeze({ batchSize: 20, maxBatches: 50 });

export interface MailResult {
  readonly sent: number;
  readonly failed: number;
  readonly purged: number;
}

/**
 * One delivery run: claims due mails (each claim counts an attempt and pushes the next one back,
 * see identity.claim_mail), sends them one by one and reports each sent mail, which erases its
 * token. A failed send is left as claimed: it comes back after the backoff, at most 8 attempts.
 * Finally erases tokens nobody can use any more and deletes old rows (identity.purge_mail).
 */
export async function runMail(
  db: MailQueryable,
  mailer: Mailer,
  panelOrigin: string,
  options: MailOptions = MAIL_DEFAULTS,
): Promise<MailResult> {
  let sent = 0;
  let failed = 0;
  for (let batch = 0; batch < options.maxBatches; batch++) {
    const { rows } = await db.query<ClaimedMail>(
      'SELECT id::text AS id, kind, recipient, token FROM identity.claim_mail($1)',
      [options.batchSize],
    );
    for (const row of rows) {
      try {
        await mailer.send({
          kind: row.kind,
          to: row.recipient,
          link: panelLink(panelOrigin, row.kind, row.token),
        });
      } catch {
        failed++;
        continue;
      }
      await db.query('SELECT identity.mail_sent($1::bigint)', [row.id]);
      sent++;
    }
    if (rows.length < options.batchSize) break;
  }
  const { rows } = await db.query<{ purged: number }>('SELECT identity.purge_mail() AS purged', []);
  return { sent, failed, purged: rows[0]?.purged ?? 0 };
}
