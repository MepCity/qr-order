import { spawn } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EXIT } from '../../src/cli-main.js';
import { paymentsCommand } from '../../src/payments/main.js';
import { leaks } from './payments-logscan.js';
import { guestPayment, waitFor } from './payments-probe.js';
import { apiEnv, freePort, stack, type Stack } from './payments-stack.js';

/**
 * The service as a command: configuration, `--once`, and the long-running loop woken by the
 * database's notifications (LISTEN qr_payments) rather than its sweep. And the API refusing to
 * start with a private key.
 */
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
let s: Stack;
beforeAll(async () => {
  s = await stack();
}, 120_000);
afterAll(async () => {
  await s?.close();
}, 60_000);

const commandEnv = (extra: Record<string, string> = {}) => ({
  QR_MODE: 'local',
  QR_PAYMENTS_DATABASE: s.db.url('payments'),
  QR_PAYMENTS_PRIVATE_KEYS: s.keys.privateKey,
  QR_PAYMENTS_RETURN_BASE: 'http://127.0.0.1:9',
  QR_PAYMENTS_HOOK_BASE: s.apiOrigin,
  QR_SIMULATOR_ORIGIN: s.sim.origin,
  QR_PAYMENTS_LEASE_SECONDS: '10',
  QR_PAYMENTS_HTTP_TIMEOUT_MS: '2000',
  ...extra,
});

const sink = () => {
  const lines: string[] = [];
  return { lines, write: (line: string) => lines.push(line) };
};

describe('payments command', { timeout: 60_000 }, () => {
  it('--once opens what waits and exits 0', async () => {
    const p = await s.pay(s.a);
    const { lines, write } = sink();
    const code = await paymentsCommand({
      env: commandEnv(),
      args: ['--once'],
      out: write,
      err: write,
    });
    expect(code).toBe(EXIT.ok);
    expect((await guestPayment(s, p))?.state).toBe('PENDING');
    expect(lines.some((l) => l.includes('"event":"payments_cycle"'))).toBe(true);
    s.logs.push(...lines);
  });

  it('runs until stopped, woken by the database when a payment is started', async () => {
    let stop = () => {};
    const stopped = new Promise<void>((done) => (stop = done));
    const { lines, write } = sink();
    // A sweep far longer than the test: only the notification can wake it in time.
    const running = paymentsCommand({
      env: commandEnv({ QR_PAYMENTS_SWEEP_MS: '600000' }),
      out: write,
      err: write,
      stop: stopped,
    });
    await waitFor('started', () =>
      Promise.resolve(lines.some((l) => l.includes('payments_started'))),
    );
    await new Promise((done) => setTimeout(done, 300));
    const p = await s.pay(s.b);
    await waitFor('opened', async () => (await guestPayment(s, p))?.state === 'PENDING', 10_000);
    stop();
    expect(await running).toBe(EXIT.ok);
    expect(lines.at(-1)).toContain('payments_stopped');
    s.logs.push(...lines);
  });

  it.each([
    [{ QR_PAYMENTS_DATABASE: '' }, 'QR_PAYMENTS_DATABASE'],
    [{ QR_PAYMENTS_PRIVATE_KEYS: 'v1:nope' }, 'QR_PAYMENTS_PRIVATE_KEYS'],
    [{ QR_MODE: 'production' }, 'QR_SIMULATOR_ORIGIN'],
    [{ QR_SIMULATOR_ORIGIN: 'https://sim.example.com' }, 'QR_SIMULATOR_ORIGIN'],
    [{ QR_PAYMENTS_RETURN_BASE: 'http://shop.example.com' }, 'QR_PAYMENTS_RETURN_BASE'],
    [{ QR_PAYMENTS_LEASE_SECONDS: '5' }, 'QR_PAYMENTS_LEASE_SECONDS'],
  ])('refuses %o (exit 2), naming the variable only', async (extra, name) => {
    const { lines, write } = sink();
    expect(
      await paymentsCommand({ env: commandEnv(extra), args: ['--once'], out: write, err: write }),
    ).toBe(EXIT.config);
    expect(lines.join('\n')).toContain(name);
    expect(lines.join('\n')).not.toContain(s.keys.privateKey.slice(3, 40));
  });

  it('the API refuses to start with a private key, and does not echo it', async () => {
    const child = spawn(process.execPath, [resolve(root, 'apps/api/dist/main.js')], {
      env: {
        ...apiEnv(s.db, s.keys),
        PORT: String(await freePort()),
        QR_PAYMENTS_PRIVATE_KEYS: s.keys.privateKey,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const output: string[] = [];
    child.stdout.on('data', (chunk: Buffer) => output.push(chunk.toString()));
    child.stderr.on('data', (chunk: Buffer) => output.push(chunk.toString()));
    const code = await new Promise<number | null>((done) => child.once('exit', done));
    expect(code).not.toBe(0);
    expect(output.join('')).toContain('QR_PAYMENTS_PRIVATE_KEYS');
    expect(output.join('')).not.toContain(s.keys.privateKey.slice(3, 40));
  });

  it('logged no credential, signature or body anywhere', () => {
    expect(leaks(s)).toEqual([]);
  });
});
