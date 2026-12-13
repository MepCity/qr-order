import { spawn, type ChildProcess } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import { at } from './points';

/*
 * The chain browser → edge → web server proxy → API, as in production (docs/kararlar.md 09). The
 * first tests start their own web server (the build under test) between the lab edge and a fake
 * API that records what arrives; the last one checks the real lab chain through the API log.
 */

const app = resolve(__dirname, '..');
const repo = resolve(app, '../..');
const SECRET = 'e2e-proxy-secret-' + 'x'.repeat(24);
const EDGE_HEADER = 'x-e2e-edge-address';

async function freePort(): Promise<number> {
  const server = createNetServer();
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address() as { port: number };
  await new Promise((done) => server.close(done));
  return port;
}

function startNext(port: number, env: Record<string, string>): ChildProcess {
  return spawn(
    process.execPath,
    ['node_modules/next/dist/bin/next', 'start', '--hostname', '127.0.0.1', '--port', String(port)],
    {
      cwd: app,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, NEXT_TELEMETRY_DISABLED: '1', ...env },
    },
  );
}

async function waitUntil(probe: () => Promise<boolean>, what: string) {
  for (let i = 0; i < 200; i++) {
    if (await probe().catch(() => false)) return;
    await new Promise((done) => setTimeout(done, 100));
  }
  throw new Error(what + ' did not start');
}

function stopped(child: ChildProcess): Promise<number | null> {
  return new Promise((done) => {
    if (child.exitCode !== null) done(child.exitCode);
    else child.once('exit', (code) => done(code));
  });
}

test.describe('proxy chain with a recording API', () => {
  test.skip(({ isMobile }) => isMobile, 'Server configuration; the browser size does not matter.');

  const seen: IncomingHttpHeaders[] = [];
  let fakeApi: Server;
  let next: ChildProcess;
  let edge: ChildProcess;
  let edgeOrigin = '';

  test.beforeAll(async () => {
    fakeApi = createServer((req, res) => {
      seen.push(req.headers);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"ok":true}');
    });
    await new Promise<void>((done) => fakeApi.listen(0, '127.0.0.1', done));
    const apiPort = (fakeApi.address() as { port: number }).port;
    const [nextPort, edgePort] = [await freePort(), await freePort()];
    next = startNext(nextPort, {
      QR_API_ORIGIN: 'http://127.0.0.1:' + apiPort,
      QR_PROXY_SECRET: SECRET,
      QR_CLIENT_ADDRESS_HEADER: EDGE_HEADER,
    });
    edge = spawn(
      process.execPath,
      ['scripts/lab-edge.mjs', String(edgePort), 'http://127.0.0.1:' + nextPort, EDGE_HEADER],
      { cwd: repo, stdio: 'ignore' },
    );
    edgeOrigin = 'http://127.0.0.1:' + edgePort;
    await waitUntil(
      async () => (await fetch(edgeOrigin + '/api/v1/healthz')).status === 200,
      'web server behind the edge',
    );
  });

  test.afterAll(async () => {
    for (const child of [edge, next]) {
      if (child && child.exitCode === null) {
        child.kill('SIGTERM');
        await stopped(child);
      }
    }
    await new Promise((done) => fakeApi?.close(done));
  });

  test('delivers the secret and the edge address; browser x-qr-* headers change nothing', async ({
    page,
  }) => {
    const path = '/api/v1/q/' + 'A'.repeat(22) + '/menu';
    await page.goto(edgeOrigin + path);
    seen.length = 0;
    const forged = {
      'x-qr-proxy-secret': 'forged-secret-' + 'y'.repeat(30),
      'x-qr-client-address': '203.0.113.66',
      [EDGE_HEADER]: '198.51.100.77',
      'x-forwarded-for': '198.51.100.88',
    };
    const status = await page.evaluate(
      async ([url, headers]) => (await fetch(url, { headers })).status,
      [path, forged] as const,
    );
    expect(status).toBe(200);
    expect(seen).toHaveLength(1);
    const received = seen[0]!;
    expect(received['x-qr-proxy-secret']).toBe(SECRET);
    expect(received['x-qr-client-address']).toBe('127.0.0.1');
    const all = JSON.stringify(received);
    for (const value of ['forged-secret', '203.0.113.66', '198.51.100.77'])
      expect(all).not.toContain(value);
  });
});

test.describe('web server configuration', () => {
  test.skip(({ isMobile }) => isMobile, 'Server configuration; the browser size does not matter.');

  for (const [name, env] of [
    ['secret without an address header', { QR_PROXY_SECRET: SECRET }],
    ['address header without a secret', { QR_CLIENT_ADDRESS_HEADER: EDGE_HEADER }],
    ['an x-qr-* address header', { QR_PROXY_SECRET: SECRET, QR_CLIENT_ADDRESS_HEADER: 'x-qr-ip' }],
  ] as const) {
    test('refuses to start with a ' + name, async () => {
      const child = startNext(
        await freePort(),
        Object.assign({ QR_PROXY_SECRET: '', QR_CLIENT_ADDRESS_HEADER: '' }, env),
      );
      let output = '';
      child.stdout?.on('data', (chunk) => (output += chunk));
      child.stderr?.on('data', (chunk) => (output += chunk));
      const code = await stopped(child);
      expect(code).not.toBe(0);
      expect(output).toMatch(/QR_PROXY_SECRET|QR_CLIENT_ADDRESS_HEADER/);
      expect(output).not.toContain(SECRET);
    });
  }
});

test('the lab API learns every guest client from the proxy, never as unknown', async ({ page }) => {
  const log = process.env.QR_API_LOG;
  test.skip(!log, 'Needs the API log of a pnpm verify:e2e run.');
  const menu = page.waitForResponse((r) =>
    /\/api\/v1\/q\/[^/]+\/menu$/.test(new URL(r.url()).pathname),
  );
  await page.goto(at('salon-12'));
  expect((await menu).ok()).toBe(true);
  let lines: { route?: string; client?: string }[] = [];
  await expect
    .poll(() => {
      lines = readFileSync(log ?? '', 'utf8')
        .split('\n')
        .filter((line) => line.startsWith('{'))
        .map((line) => JSON.parse(line) as { route?: string; client?: string })
        .filter((line) => line.route?.startsWith('/v1/q/'));
      return lines.length;
    })
    .toBeGreaterThan(0);
  expect(new Set(lines.map((line) => line.client))).toEqual(new Set(['proxy']));
});
