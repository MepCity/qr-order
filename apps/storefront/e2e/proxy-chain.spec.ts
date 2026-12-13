import { spawn, type ChildProcess } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import { expect, test } from './fixtures';
import { at } from './points';
import { freePort, repo, startNext, stopped, waitUntil } from './stack';

/*
 * The chain browser → edge → web server → API, as in production (docs/kararlar.md 09): the web
 * server forwards the browser's /api/v1 requests (src/proxy.ts) and fetches the menu of the
 * server-rendered page itself (src/server/menu.ts), both with the same trust headers. The first
 * tests start their own web server (the build under test) between the lab edge and a fake API
 * that records what arrives; the last one checks the real lab chain through the API log.
 */

const SECRET = 'e2e-proxy-secret-' + 'x'.repeat(24);
const EDGE_HEADER = 'x-e2e-edge-address';

test.describe('proxy chain with a recording API', () => {
  test.skip(({ isMobile }) => isMobile, 'Server configuration; the browser size does not matter.');

  const seen: { path: string; headers: IncomingHttpHeaders }[] = [];
  let fakeApi: Server;
  let next: ChildProcess;
  let edge: ChildProcess;
  let edgeOrigin = '';

  test.beforeAll(async () => {
    fakeApi = createServer((req, res) => {
      seen.push({ path: new URL(req.url ?? '/', 'http://fake').pathname, headers: req.headers });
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
    const received = seen[0]!.headers;
    expect(received['x-qr-proxy-secret']).toBe(SECRET);
    expect(received['x-qr-client-address']).toBe('127.0.0.1');
    const all = JSON.stringify(received);
    for (const value of ['forged-secret', '203.0.113.66', '198.51.100.77'])
      expect(all).not.toContain(value);
  });
  test('the server-rendered page fetches its menu with the same trust, nothing of the browser', async ({
    browser,
  }) => {
    const code = 'B'.repeat(22);
    const other = 'C'.repeat(22);
    const context = await browser.newContext({
      locale: 'en-GB',
      extraHTTPHeaders: {
        'x-qr-proxy-secret': 'forged-secret-' + 'y'.repeat(30),
        'x-qr-client-address': '203.0.113.66',
        [EDGE_HEADER]: '198.51.100.77',
        'x-forwarded-for': '198.51.100.88',
        // The root layout learns the page's point from src/proxy.ts alone.
        'x-storefront-point': other,
      },
    });
    await context.addCookies([{ name: 'session', value: 'secret-cookie', url: edgeOrigin }]);
    seen.length = 0;
    const page = await context.newPage();
    await page.goto(edgeOrigin + '/q/' + code);
    // The fake API answers no menu: the page says so, after exactly one request for its point.
    await expect(page.getByTestId('point-error')).toBeVisible();
    expect(seen.map((request) => request.path)).toEqual(['/v1/q/' + code + '/menu']);
    const received = seen[0]!.headers;
    expect(received['x-qr-proxy-secret']).toBe(SECRET);
    expect(received['x-qr-client-address']).toBe('127.0.0.1');
    expect(received['accept-language']).toMatch(/^en-GB/);
    expect(received.cookie).toBeUndefined();
    expect(received.referer).toBeUndefined();
    const all = JSON.stringify(received);
    for (const value of ['forged-secret', '203.0.113.66', '198.51.100.77', '198.51.100.88', other])
      expect(all).not.toContain(value);
    // A prefetch-looking navigation with a forged point header gets the same treatment: the
    // proxy strips the header, so the API is only asked for the page's own point.
    seen.length = 0;
    const forged = 'D'.repeat(22);
    const prefetch = await context.newPage();
    await prefetch.setExtraHTTPHeaders({
      purpose: 'prefetch',
      'next-router-prefetch': '1',
      'x-storefront-point': forged,
    });
    await prefetch.goto(edgeOrigin + '/q/' + code);
    await expect(prefetch.getByTestId('point-error')).toBeVisible();
    expect(seen.map((request) => request.path)).toEqual(['/v1/q/' + code + '/menu']);
    expect(JSON.stringify(seen)).not.toContain(forged);
    await context.close();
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
  // The menu is fetched by the server for the page, the session and the order by the browser:
  // each is limited per client address only if the API learns it from the web server.
  await page.goto(at('salon-12'));
  await page.getByTestId('quick-add-iced-latte').click();
  await page.getByTestId('view-cart').click();
  await page.getByTestId('payment-PAY_LATER').click();
  await page.getByTestId('submit-order').click();
  await expect(page.getByTestId('receipt')).toBeVisible();
  let lines: { route?: string; client?: string }[] = [];
  await expect
    .poll(() => {
      lines = readFileSync(log ?? '', 'utf8')
        .split('\n')
        .filter((line) => line.startsWith('{'))
        .map((line) => JSON.parse(line) as { route?: string; client?: string })
        .filter((line) => line.route?.startsWith('/v1/q/'));
      return lines.some((line) => line.route === '/v1/q/:token/menu');
    })
    .toBe(true);
  expect(new Set(lines.map((line) => line.client))).toEqual(new Set(['proxy']));
});
