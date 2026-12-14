import { createHash, randomUUID } from 'node:crypto';
import {
  createFirstOwner,
  deriveStaffKey,
  generateStaffToken,
  writeTenant,
  type TenantDefinition,
} from '@qr/database';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EXIT } from '../../src/cli-main.js';
import { mailCommand } from '../../src/mail-main.js';
import type { Mailer, StaffMail } from '../../src/mail.js';

/**
 * scripts/lab.mjs runs this suite against the lab database: QR_TEST_OWNER is qr_owner (fixtures),
 * QR_STAFF_DATABASE the admin API's role (it asks for mail), QR_MAILER_DATABASE the mail role.
 * Other suites may have left mail behind: every assertion looks at this file's addresses only.
 */
const ownerUrl = process.env.QR_TEST_OWNER ?? '';
const staffUrl = process.env.QR_STAFF_DATABASE ?? '';
const mailerUrl = process.env.QR_MAILER_DATABASE ?? '';
const panelOrigin = process.env.QR_PANEL_ORIGIN ?? '';
if (
  process.env.QR_MODE !== 'local' ||
  !ownerUrl ||
  !staffUrl ||
  !mailerUrl ||
  new URL(mailerUrl).hostname !== '127.0.0.1' ||
  new URL(mailerUrl).username !== 'qr_mailer'
)
  throw Error('Use pnpm verify');

const owner = new pg.Client({ connectionString: ownerUrl });
const staff = new pg.Client({ connectionString: staffUrl });
const mailerDb = new pg.Client({ connectionString: mailerUrl });
let session = '';

const tenant: TenantDefinition = {
  name: 'Mail',
  capabilities: ['PAY_LATER'],
  settings: { payment: { methods: ['PAY_LATER'] } },
  products: [{ id: 'tea', name: { tr: 'Çay' }, taxRateBp: 1000, station: 'BAR' }],
  menus: [
    {
      key: 'main',
      name: 'Ana',
      sections: [{ id: 's', name: { tr: 'S' }, items: [{ productId: 'tea', priceMinor: 5000 }] }],
    },
  ],
  brands: [
    {
      name: 'Mail',
      theme: 'default',
      branches: [
        {
          name: 'Merkez',
          currency: 'TRY',
          timeZone: 'Europe/Istanbul',
          locales: ['tr'],
          defaultLocale: 'tr',
          menu: 'main',
          areas: [
            { name: 'Salon', points: [{ alias: 'p', label: { tr: 'Masa' }, kind: 'TABLE' }] },
          ],
        },
      ],
    },
  ],
};

beforeAll(async () => {
  await Promise.all([owner.connect(), staff.connect(), mailerDb.connect()]);
  const { tenantId } = await writeTenant(owner, tenant);
  const email = `posta-${randomUUID().slice(0, 8)}@example.com`;
  const password = 'posta-parola-' + randomUUID();
  await createFirstOwner(owner, { tenantId, email, displayName: 'Posta', password });
  const c = (await staff.query('SELECT * FROM identity.login_challenge($1)', [email])).rows[0];
  const key = await deriveStaffKey(password, c.salt, { logN: c.kdf_log_n, r: c.kdf_r, p: c.kdf_p });
  session = generateStaffToken();
  await staff.query('SELECT * FROM identity.login_verify($1, $2, $3)', [email, key, session]);
});
afterAll(async () => {
  await Promise.all([owner.end(), staff.end(), mailerDb.end()]);
});

const env = () => ({
  QR_MODE: 'local',
  QR_MAILER_DATABASE: mailerUrl,
  QR_PANEL_ORIGIN: panelOrigin,
  QR_MAIL_MODE: 'log',
});

async function invite(address: string) {
  await staff.query('BEGIN');
  try {
    await staff.query('SELECT * FROM identity.enter_staff($1, NULL)', [session]);
    await staff.query('SELECT * FROM identity.create_invitation($1, $2)', [address, 'STAFF']);
    await staff.query('COMMIT');
  } catch (error) {
    await staff.query('ROLLBACK');
    throw error;
  }
}

const tokenOf = (link: string) => link.slice(link.indexOf('#') + 1);
const usable = async (token: string) =>
  (await staff.query('SELECT * FROM identity.invitation_challenge($1)', [token])).rows.length === 1;

describe('mail command', () => {
  it('delivers a queued invitation once, with a working link, and logs one result line', async () => {
    const address = `davet-${randomUUID().slice(0, 8)}@example.com`;
    await invite(address);
    const out: string[] = [];
    expect(
      await mailCommand({ env: env(), out: (l) => out.push(l), err: (l) => out.push(l) }),
    ).toBe(EXIT.ok);
    const lines = out.map((l) => JSON.parse(l) as Record<string, unknown>);
    const mine = lines.filter((l) => l.event === 'dev_mail' && l.to === address);
    expect(mine).toHaveLength(1);
    const link = String(mine[0]!.link);
    expect(link.startsWith(panelOrigin + '/davet#')).toBe(true);
    const token = tokenOf(link);
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(await usable(token)).toBe(true);
    expect(lines.at(-1)).toMatchObject({ event: 'mail', failed: 0 });
    // Delivered once: a second run has nothing for this address.
    const again: string[] = [];
    await mailCommand({ env: env(), out: (l) => again.push(l), err: (l) => again.push(l) });
    expect(again.some((l) => l.includes(address))).toBe(false);
    // The mail role cannot look the token up anywhere: it holds no table right.
    const hash = createHash('sha256').update(token).digest();
    await expect(
      mailerDb.query('SELECT id FROM identity.invitations WHERE token_hash = $1', [hash]),
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('keeps a failed mail for a later attempt and reports the failure', async () => {
    const address = `hata-${randomUUID().slice(0, 8)}@example.com`;
    await invite(address);
    const failing: Mailer = {
      send: (mail) => (mail.to === address ? Promise.reject(new Error('down')) : Promise.resolve()),
    };
    const out: string[] = [];
    expect(
      await mailCommand({ env: env(), mailer: failing, out: (l) => out.push(l), err: () => {} }),
    ).toBe(EXIT.failed);
    expect(JSON.parse(out.at(-1)!)).toMatchObject({ event: 'mail', failed: 1 });
    // Backoff: the next run does not hand it out yet.
    const seen: StaffMail[] = [];
    const recording: Mailer = {
      send: (mail) => {
        seen.push(mail);
        return Promise.resolve();
      },
    };
    expect(await mailCommand({ env: env(), mailer: recording, out: () => {}, err: () => {} })).toBe(
      EXIT.ok,
    );
    expect(seen.some((m) => m.to === address)).toBe(false);
  });

  it('exits 3 on a refused login and never logs the password', async () => {
    const wrong = new URL(mailerUrl);
    wrong.password = 'wrong-' + randomUUID();
    const out: string[] = [];
    expect(
      await mailCommand({
        env: { ...env(), QR_MAILER_DATABASE: wrong.toString() },
        out: (l) => out.push(l),
        err: (l) => out.push(l),
      }),
    ).toBe(EXIT.connect);
    expect(out.join('\n')).not.toContain(wrong.password);
  });
});
