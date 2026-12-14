import { describe, expect, it } from 'vitest';
import { EXIT } from '../../src/cli-main.js';
import { mailCommand } from '../../src/mail-main.js';
import {
  mailerFor,
  panelLink,
  runMail,
  type Mailer,
  type MailQueryable,
  type StaffMail,
} from '../../src/mail.js';

const TOKEN = 'A'.repeat(43);

/** Answers claim_mail with `batches` in turn; records every statement. */
function fakeDb(batches: { id: string; kind: string; recipient: string; token: string }[][]) {
  const calls: { sql: string; values: unknown[] }[] = [];
  const db: MailQueryable = {
    query<R extends object>(sql: string, values: unknown[]) {
      calls.push({ sql, values });
      if (sql.includes('claim_mail'))
        return Promise.resolve({ rows: (batches.shift() ?? []) as R[] });
      if (sql.includes('purge_mail')) return Promise.resolve({ rows: [{ purged: 2 }] as R[] });
      return Promise.resolve({ rows: [] as R[] });
    },
  };
  return { db, calls };
}

describe('mailerFor', () => {
  const log: string[] = [];
  const config = { mode: 'log' as const, runMode: 'local', panelOrigin: 'http://127.0.0.1:4180' };

  it('logs the link only in local mode with a loopback panel', async () => {
    const mailer = mailerFor(config, (line) => log.push(line));
    expect('send' in mailer).toBe(true);
    await (mailer as Mailer).send({ kind: 'INVITATION', to: 'a@example.com', link: 'L' });
    expect(JSON.parse(log[0]!)).toMatchObject({
      event: 'dev_mail',
      to: 'a@example.com',
      link: 'L',
    });
  });

  it.each([
    [{ ...config, mode: 'disabled' as const }, 'mail_disabled'],
    [{ ...config, runMode: 'production' }, 'log_mailer_needs_local_mode'],
    [{ ...config, runMode: undefined }, 'log_mailer_needs_local_mode'],
    [{ ...config, panelOrigin: 'https://panel.example.com' }, 'log_mailer_needs_loopback_panel'],
    [{ ...config, panelOrigin: 'not a url' }, 'log_mailer_needs_loopback_panel'],
  ])('refuses %o', (bad, reason) => {
    expect(mailerFor(bad, () => undefined)).toEqual({ refused: reason });
  });

  it('puts the token in the fragment of the right panel page', () => {
    expect(panelLink('http://127.0.0.1:1', 'INVITATION', TOKEN)).toBe(
      'http://127.0.0.1:1/davet#' + TOKEN,
    );
    expect(panelLink('http://127.0.0.1:1', 'PASSWORD_RESET', TOKEN)).toBe(
      'http://127.0.0.1:1/sifre-sifirla#' + TOKEN,
    );
  });
});

describe('runMail', () => {
  it('reports each delivered mail sent, leaves failed ones claimed, then purges', async () => {
    const mails = [
      { id: '1', kind: 'INVITATION', recipient: 'a@example.com', token: TOKEN },
      { id: '2', kind: 'PASSWORD_RESET', recipient: 'b@example.com', token: TOKEN },
    ];
    const { db, calls } = fakeDb([mails]);
    const sent: StaffMail[] = [];
    const mailer: Mailer = {
      send(mail) {
        if (mail.to === 'b@example.com') return Promise.reject(new Error('smtp down'));
        sent.push(mail);
        return Promise.resolve();
      },
    };
    const result = await runMail(db, mailer, 'http://127.0.0.1:9', { batchSize: 5, maxBatches: 3 });
    expect(result).toEqual({ sent: 1, failed: 1, purged: 2 });
    expect(sent).toEqual([
      { kind: 'INVITATION', to: 'a@example.com', link: 'http://127.0.0.1:9/davet#' + TOKEN },
    ]);
    const marked = calls.filter((c) => c.sql.includes('mail_sent'));
    expect(marked.map((c) => c.values)).toEqual([['1']]);
    // A short batch ends the run; parameters only.
    expect(calls.filter((c) => c.sql.includes('claim_mail'))).toHaveLength(1);
    for (const { sql } of calls) expect(sql).not.toContain(TOKEN);
  });
});

describe('mailCommand configuration', () => {
  const env = {
    QR_MODE: 'local',
    QR_MAILER_DATABASE: 'postgresql://qr_mailer:x@127.0.0.1:1/qr',
    QR_PANEL_ORIGIN: 'http://127.0.0.1:4180',
    QR_MAIL_MODE: 'log',
  };
  const run = async (overrides: Record<string, string | undefined>) => {
    const err: string[] = [];
    const code = await mailCommand({
      env: { ...env, ...overrides },
      out: () => undefined,
      err: (line) => err.push(line),
    });
    return { code, error: JSON.parse(err[0] ?? '{}') as Record<string, unknown> };
  };

  it.each([
    [{ QR_MAIL_MODE: undefined }, 'mail_disabled'],
    [{ QR_MAIL_MODE: 'disabled' }, 'mail_disabled'],
    [{ QR_MODE: 'production' }, 'log_mailer_needs_local_mode'],
    [{ QR_PANEL_ORIGIN: 'https://panel.example.com' }, 'log_mailer_needs_loopback_panel'],
  ])('refuses %o before connecting', async (overrides, reason) => {
    expect(await run(overrides)).toMatchObject({
      code: EXIT.config,
      error: { event: 'mail_config_invalid', reason },
    });
  });

  it.each([
    { QR_MAILER_DATABASE: 'postgresql://qr_worker:x@127.0.0.1:1/qr' },
    { QR_MAIL_MODE: 'smtp' },
    { QR_MAIL_BATCH_SIZE: '0' },
    { QR_PANEL_ORIGIN: 'http://127.0.0.1:4180/path' },
  ])('refuses the invalid setting %o', async (overrides) => {
    expect(await run(overrides)).toMatchObject({
      code: EXIT.config,
      error: { event: 'mail_config_invalid', variables: [Object.keys(overrides)[0]] },
    });
  });
});
