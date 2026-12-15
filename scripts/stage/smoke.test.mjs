import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { secretValues } from './env.mjs';
import { REPO_ROOT } from './state.mjs';
import { ORIGINS, tempDir } from './test-support.mjs';

// End-to-end smoke test of `pnpm stage` (opt-in: QR_STAGE_SMOKE=1, needs Docker and `pnpm build`).
// A throwaway install: temporary state directory, free ports, a container and volume with unique
// names, all removed at the end with `destroy --yes-delete-data`.

const enabled = process.env.QR_STAGE_SMOKE === '1';

async function freePorts(count) {
  const servers = await Promise.all(
    Array.from(
      { length: count },
      () =>
        new Promise((resolve, reject) => {
          const server = createServer();
          server.once('error', reject);
          server.listen(0, '127.0.0.1', () => resolve(server));
        }),
    ),
  );
  const ports = servers.map((server) => server.address().port);
  await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve))));
  return ports;
}

test(
  'stage smoke: init, up, guest page, panel, hook edge, restart persistence, destroy',
  {
    skip: enabled ? false : 'set QR_STAGE_SMOKE=1 (needs Docker and a build)',
    timeout: 15 * 60_000,
  },
  async () => {
    const dir = join(tempDir('qr-stage-smoke-'), 'stage');
    const id = randomBytes(4).toString('hex');
    const names = ['qr-stage-smoke-' + id, 'qr-stage-smoke-' + id + '-pgdata'];
    const [api, web, panel, hook, webNext, panelNext, postgres] = await freePorts(7);
    const env = { ...process.env, QR_STAGE_DIR: dir };
    const output = [];
    const stage = (args, timeout = 10 * 60_000) =>
      new Promise((resolve) => {
        execFile(
          process.execPath,
          ['scripts/stage.mjs', ...args],
          { cwd: REPO_ROOT, env, timeout, maxBuffer: 32 * 1024 * 1024 },
          (error, stdout, stderr) => {
            output.push(stdout, stderr);
            resolve({ code: error ? (error.code ?? 1) : 0, stdout, stderr });
          },
        );
      });
    let up = null;
    const startUp = () => {
      up = spawn(process.execPath, ['scripts/stage.mjs', 'up'], {
        cwd: REPO_ROOT,
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      up.stdout.on('data', (chunk) => output.push(String(chunk)));
      up.stderr.on('data', (chunk) => output.push(String(chunk)));
      up.exited = new Promise((resolve) => up.once('exit', (code) => resolve(code)));
    };
    const stopUp = async () => {
      if (!up || up.exitCode !== null) return up?.exitCode;
      up.kill('SIGTERM');
      return up.exited;
    };
    const waitHealthy = async () => {
      let last;
      for (let i = 0; i < 120; i++) {
        if (up.exitCode !== null) assert.fail('stage up exited: ' + output.join('').slice(-2000));
        last = await stage(['status'], 60_000);
        if (last.code === 0) return last;
        await delay(2000);
      }
      assert.fail('stage never became healthy:\n' + last.stdout + last.stderr);
    };
    const local = (port, path) => 'http://127.0.0.1:' + port + path;
    try {
      const init = await stage([
        'init',
        ...Object.entries(ORIGINS).flatMap(([flag, value]) => ['--' + flag, value]),
        '--container-name',
        names[0],
        '--volume-name',
        names[1],
        '--api-port',
        String(api),
        '--web-port',
        String(web),
        '--panel-port',
        String(panel),
        '--hook-port',
        String(hook),
        '--web-next-port',
        String(webNext),
        '--panel-next-port',
        String(panelNext),
        '--postgres-port',
        String(postgres),
      ]);
      assert.equal(init.code, 0, init.stdout + init.stderr);
      const again = await stage([
        'init',
        ...Object.entries(ORIGINS).flatMap(([f, v]) => ['--' + f, v]),
      ]);
      assert.notEqual(again.code, 0);
      assert.match(again.stderr, /already exists/);

      const seed = JSON.parse(readFileSync(join(dir, 'seed.json'), 'utf8'));
      const point = seed.points['salon-12'] ?? Object.values(seed.points)[0];
      const guestPage = async () => {
        const response = await fetch(local(web, '/q/' + point.token), {
          headers: { 'x-forwarded-for': '203.0.113.50' },
          redirect: 'manual',
        });
        const html = await response.text();
        assert.equal(response.status, 200, html.slice(0, 500));
        assert.match(response.headers.get('content-type') ?? '', /text\/html/);
        assert.ok(html.includes(point.label), 'the guest page names the point ' + point.label);
        return html;
      };

      startUp();
      await waitHealthy();
      await guestPage();
      const login = await fetch(local(panel, '/giris'), { redirect: 'manual' });
      assert.equal(login.status, 200);
      assert.match(await login.text(), /<html/i);
      const other = await fetch(local(hook, '/v1/admin/auth/login'), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      });
      assert.equal(other.status, 404);
      // A notification for an account nobody has reaches the API, which answers 404 itself.
      const unknown = await fetch(
        local(hook, '/v1/hooks/payments/00000000-0000-4000-8000-000000000000'),
        { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' },
      );
      assert.equal(unknown.status, 404);
      assert.match(unknown.headers.get('content-type') ?? '', /json/);
      const links = await stage(['links']);
      assert.equal(links.code, 0);
      assert.ok(links.stdout.includes(ORIGINS['web-origin'] + '/q/' + point.token));
      const iyzico = await stage(['iyzico', 'on']);
      assert.match(iyzico.stdout, /payments\.iyzicoEnabled = on/);

      assert.equal(await stopUp(), 0, 'up exits 0 on SIGTERM');
      startUp();
      await waitHealthy();
      await guestPage(); // same token after a restart: data and links survived

      const state = JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8'));
      const printed = output.join('');
      for (const secret of secretValues(state))
        assert.ok(!printed.includes(secret), 'a secret was printed');
      const ownerPassword = readFileSync(join(dir, 'owner-password.txt'), 'utf8').trim();
      assert.ok(!printed.includes(ownerPassword), 'the owner password was printed');
    } finally {
      await stopUp();
      const destroyed = await stage(['destroy', '--yes-delete-data']);
      rmSync(join(dir, '..'), { recursive: true, force: true });
      assert.equal(destroyed.code, 0, destroyed.stdout + destroyed.stderr);
    }
  },
);
