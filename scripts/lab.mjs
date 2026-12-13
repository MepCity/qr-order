import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, openSync, readFileSync, unlinkSync, writeSync, closeSync } from 'node:fs';
import { createServer } from 'node:net';
import { hostname } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';

const SCOPE = 'qr.scope=local-demo';
// The e2e build gets its own output folder so a running `pnpm demo` keeps serving `.next`.
const E2E_DIST = '.local/next-e2e';
const E2E_LOCK = 'apps/storefront/.local/e2e.lock';

function docker(...args) {
  return execFileSync('docker', args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
  }).trim();
}

function portFrom(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error(name + ' must be a port');
  return port;
}

/** Asks the OS for distinct unused ports, holding them all until each one is known. */
async function freePorts(count) {
  const servers = await Promise.all(
    Array.from(
      { length: count },
      () =>
        new Promise((resolve, reject) => {
          const server = createServer();
          server.unref();
          server.once('error', reject);
          server.listen(0, '127.0.0.1', () => resolve(server));
        }),
    ),
  );
  const ports = servers.map((server) => server.address().port);
  await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve))));
  return ports;
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM means the process exists but belongs to someone else.
    return error.code === 'EPERM';
  }
}

/**
 * Removes containers left by a lab run whose parent process is gone (e.g. after SIGKILL).
 * Only containers carrying this lab's owner labels from this machine are considered, and
 * a container is kept whenever its recorded parent might still be running.
 */
export function removeOrphans() {
  const rows = docker(
    'ps',
    '-a',
    '--filter',
    'label=' + SCOPE,
    '--filter',
    'label=qr.owner-pid',
    '--format',
    '{{.ID}}\t{{.Label "qr.owner-pid"}}\t{{.Label "qr.owner-host"}}\t{{.Label "qr.run"}}',
  );
  for (const row of rows.split('\n').filter(Boolean)) {
    const [id, pid, host, run] = row.split('\t');
    const owner = Number(pid);
    if (host !== hostname() || !Number.isInteger(owner) || owner < 1 || alive(owner)) continue;
    console.log('Removing stale lab container ' + id + ' (run ' + run + ', pid ' + owner + ')');
    try {
      docker('rm', '-f', id);
    } catch {
      // It may have been removed concurrently by its own --rm.
    }
  }
}

/** Concurrent e2e runs would rebuild the shared e2e output under each other, so they queue up. */
function lockE2e() {
  mkdirSync('apps/storefront/.local', { recursive: true });
  for (let i = 0; i < 2; i++) {
    try {
      const fd = openSync(E2E_LOCK, 'wx');
      writeSync(fd, String(process.pid));
      closeSync(fd);
      return () => {
        try {
          if (readFileSync(E2E_LOCK, 'utf8') === String(process.pid)) unlinkSync(E2E_LOCK);
        } catch {}
      };
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      const owner = Number(readFileSync(E2E_LOCK, 'utf8'));
      if (Number.isInteger(owner) && owner > 0 && alive(owner))
        throw Error('Another pnpm verify:e2e is running (pid ' + owner + ').');
      unlinkSync(E2E_LOCK);
    }
  }
  throw Error('Could not lock ' + E2E_LOCK);
}

async function waitFor(url, label, stopped) {
  for (let i = 0; i < 240; i++) {
    if (stopped()) return false;
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(2000) });
      if (response.ok) return true;
    } catch {}
    await delay(250);
  }
  throw Error(label + ' did not start: ' + url);
}

function build(mode, env) {
  if (mode === 'test') {
    execFileSync('pnpm', ['test'], { stdio: 'inherit' });
  } else if (mode === 'demo') {
    execFileSync('pnpm', ['build'], { stdio: 'inherit', env });
  } else {
    execFileSync('pnpm', ['-r', '--filter', '!@qr/storefront', 'run', 'build'], {
      stdio: 'inherit',
      env,
    });
    execFileSync('pnpm', ['--filter', '@qr/storefront', 'run', 'build'], {
      stdio: 'inherit',
      env,
    });
  }
}

/**
 * mode: `demo` (fixed ports, runs until Ctrl+C), `test` (API integration tests) or
 * `e2e` (Playwright against a disposable stack on free ports, then tears it down).
 */
export async function run(mode) {
  const e2e = mode === 'e2e';
  const unlock = e2e ? lockE2e() : () => {};
  try {
    await runLocked(mode, e2e);
  } finally {
    unlock();
  }
}

async function runLocked(mode, e2e) {
  const buildEnv = {
    ...process.env,
    NEXT_TELEMETRY_DISABLED: '1',
    ...(e2e ? { QR_NEXT_DIST_DIR: E2E_DIST } : {}),
  };
  build(mode, buildEnv);
  // The web app resolves QR_API_ORIGIN per request (src/proxy.ts), so ports can be chosen after
  // the build, right before the servers bind them.
  const [apiPort, webPort] = e2e
    ? await freePorts(2)
    : [portFrom('QR_API_PORT', 3180), portFrom('QR_WEB_PORT', 3181)];
  if (apiPort === webPort) throw Error('QR_API_PORT and QR_WEB_PORT must differ');
  const apiOrigin = 'http://127.0.0.1:' + apiPort;
  const webOrigin = 'http://127.0.0.1:' + webPort;
  const webEnv = { ...buildEnv, QR_API_ORIGIN: apiOrigin };
  removeOrphans();

  const secret = () => randomBytes(24).toString('hex');
  const root = secret(),
    app = secret(),
    runId = randomBytes(6).toString('hex');
  const id = docker(
    'run',
    '--rm',
    '-d',
    '--label',
    SCOPE,
    '--label',
    'qr.run=' + runId,
    '--label',
    'qr.owner-pid=' + process.pid,
    '--label',
    'qr.owner-host=' + hostname(),
    '-p',
    '127.0.0.1::5432',
    '--tmpfs',
    '/var/lib/postgresql/data:rw',
    '-e',
    'POSTGRES_DB=qr_demo',
    '-e',
    'POSTGRES_PASSWORD=' + root,
    'postgres:16-alpine',
  );
  let web,
    child,
    suite,
    stopping = false;
  const stop = () => {
    stopping = true;
    suite?.kill('SIGTERM');
    child?.kill('SIGTERM');
    web?.kill('SIGTERM');
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  try {
    const port = docker('port', id, '5432/tcp').split(':').at(-1);
    const endpoint = '@127.0.0.1:' + port + '/qr_demo';
    const env = {
      ...process.env,
      QR_MODE: 'local',
      QR_DEMO_DATABASE: 'postgresql://qr_runtime:' + app + endpoint,
    };
    const owner = 'postgresql://postgres:' + root + endpoint;
    for (let i = 0; i < 90; i++) {
      if (stopping) return;
      try {
        execFileSync(
          'docker',
          ['exec', id, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres', '-d', 'qr_demo'],
          { stdio: 'ignore' },
        );
        break;
      } catch {
        if (i === 89) throw Error('PostgreSQL did not start');
        await delay(350);
      }
    }
    execFileSync(process.execPath, ['apps/api/seed.mjs'], {
      stdio: 'inherit',
      env: { ...env, QR_TEST_OWNER: owner },
    });
    if (stopping) return;
    if (mode === 'test') env.QR_TEST_OWNER = owner;
    else env.PORT = String(apiPort);
    child =
      mode === 'test'
        ? spawn('pnpm', ['--filter', '@qr/api', 'integration'], { stdio: 'inherit', env })
        : spawn(process.execPath, ['apps/api/dist/main.js'], {
            stdio: e2e ? ['ignore', 'ignore', 'inherit'] : 'inherit',
            env,
          });

    const watch = (proc, expected) =>
      new Promise((resolve, reject) => {
        proc.once('error', reject);
        proc.once('exit', (code) => {
          if (!stopping && (!expected || code !== 0)) process.exitCode = 1;
          resolve(code);
        });
      });
    const apiExit = watch(child, mode === 'test');
    if (mode === 'test') {
      await apiExit;
      return;
    }
    web = spawn(
      process.execPath,
      [
        'node_modules/next/dist/bin/next',
        'start',
        '--hostname',
        '127.0.0.1',
        '--port',
        String(webPort),
      ],
      {
        cwd: 'apps/storefront',
        stdio: e2e ? ['ignore', 'ignore', 'inherit'] : 'inherit',
        env: webEnv,
      },
    );
    const webExit = watch(web, false);
    if (!e2e) {
      await Promise.race([apiExit, webExit]);
      stop();
      await Promise.all([apiExit, webExit]);
      return;
    }
    const down = () => stopping || child.exitCode !== null || web.exitCode !== null;
    if (!(await waitFor(apiOrigin + '/v1/points/salon-12/menu', 'API', down))) return;
    if (!(await waitFor(webOrigin + '/', 'Web', down))) return;
    console.log('e2e stack: web ' + webOrigin + ', API ' + apiOrigin + ', run ' + runId);
    suite = spawn(
      'pnpm',
      ['--filter', '@qr/storefront', 'exec', 'playwright', 'test', ...process.argv.slice(2)],
      { stdio: 'inherit', env: { ...process.env, QR_WEB_ORIGIN: webOrigin } },
    );
    const code = await new Promise((resolve, reject) => {
      suite.once('error', reject);
      suite.once('exit', (status) => resolve(status));
    });
    suite = undefined;
    if (code !== 0) process.exitCode = 1;
    stop();
    await Promise.all([apiExit, webExit]);
  } catch (error) {
    process.exitCode = 1;
    throw error;
  } finally {
    stop();
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
    docker('rm', '-f', id);
  }
}
