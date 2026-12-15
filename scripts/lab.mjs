import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
  writeSync,
  closeSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { hostname } from 'node:os';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { labWebEnv } from './lab-env.mjs';
import { startEdge } from './lab-edge.mjs';

const SCOPE = 'qr.scope=local-demo';
// The e2e build gets its own output folder so a running `pnpm demo` keeps serving `.next`.
const E2E_DIST = '.local/next-e2e';
const E2E_LOCK = 'apps/storefront/.local/e2e.lock';
// Seed records hold the run's QR tokens (bearer credentials for the demo points): never in git.
const SEED_DIR = '.local/seed';
const DEMO_ALIASES = ['salon-12', 'bahce-7', 'oda-204', 'kadikoy-5', 'diger-1'];
// All lab traffic comes from 127.0.0.1, so the per-address limits are raised for demo and e2e.
const LAB_RATE_LIMIT_FACTOR = '20';
// The lab edge (lab-edge.mjs) writes the client address into this header in front of the web
// server, like a load balancer would; the web server forwards it to the API with its secret.
const LAB_CLIENT_HEADER = 'x-lab-client-address';
// Demo only: the cleanup job runs this often, never overlapping itself.
const CLEANUP_INTERVAL_MS = 60_000;
// Staff mail (invitations, password resets) is delivered this often in the demo and e2e.
const MAIL_INTERVAL_MS = 10_000;
const E2E_MAIL_INTERVAL_MS = 400;
// Browser test runs only (both refused outside QR_MODE=local): the stream heartbeat and the
// guest status poll, shortened so tests measure them in seconds instead of waiting 20 s / 10 s.
const E2E_HEARTBEAT_MS = 2_000;
const E2E_GUEST_POLL_MS = 1_000;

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

/** One sealing key pair from the package's own keygen (its output never reaches a terminal). */
function sealingKeys() {
  const lines = execFileSync(process.execPath, ['packages/payments/dist/cli/keygen.js', '1'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
  }).split('\n');
  const value = (name) => lines.find((line) => line.startsWith(name + '='))?.slice(name.length + 1);
  const publicKey = value('QR_PAYMENTS_PUBLIC_KEY');
  const privateKey = value('QR_PAYMENTS_PRIVATE_KEYS');
  if (!publicKey || !privateKey) throw Error('payments keygen failed');
  return { publicKey, privateKey };
}

function build(mode, env) {
  if (mode === 'test') {
    execFileSync('pnpm', ['test'], { stdio: 'inherit' });
  } else if (mode === 'demo') {
    execFileSync('pnpm', ['build'], { stdio: 'inherit', env });
  } else {
    execFileSync(
      'pnpm',
      ['-r', '--filter', '!@qr/storefront', '--filter', '!@qr/panel', 'run', 'build'],
      {
        stdio: 'inherit',
        env,
      },
    );
    execFileSync('pnpm', ['--filter', '@qr/storefront', 'run', 'build'], {
      stdio: 'inherit',
      env,
    });
    execFileSync('pnpm', ['--filter', '@qr/panel', 'run', 'build'], {
      stdio: 'inherit',
      env,
    });
  }
}

/** Runs a child to completion; resolves with its exit code. */
function runChild(command, args, env, track) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: 'inherit', env });
    track(child);
    child.once('error', reject);
    child.once('exit', (code) => resolve(code));
  });
}

/**
 * Bootstrap of a fresh cluster, in the order production will use: a superuser creates the roles
 * and hands the database to qr_owner (provisioning, which opens the migration window), qr_owner
 * applies the migrations, the superuser closes the window, and the sample data is written as
 * qr_owner under explicit tenant contexts.
 */
function bootstrap(superuser, owner, passwords, seedFile, env) {
  const node = (script, extra, args = []) =>
    execFileSync(process.execPath, [script, ...args], {
      stdio: 'inherit',
      env: { ...env, ...extra },
    });
  node('packages/database/dist/cli/provision.js', {
    QR_PROVISION_DATABASE: superuser,
    QR_OWNER_PASSWORD: passwords.owner,
    QR_RUNTIME_PASSWORD: passwords.runtime,
    QR_WORKER_PASSWORD: passwords.worker,
    QR_STAFF_PASSWORD: passwords.staff,
    QR_MAILER_PASSWORD: passwords.mailer,
    QR_PAYMENTS_PASSWORD: passwords.payments,
    QR_HOOKS_PASSWORD: passwords.hooks,
  });
  node('packages/database/dist/cli/migrate.js', { QR_MIGRATE_DATABASE: owner });
  // Migrations done: qr_owner can no longer become the definer roles (debt Q2).
  node('packages/database/dist/cli/provision.js', { QR_PROVISION_DATABASE: superuser }, [
    '--close-migration-window',
  ]);
  node('packages/sample-data/dist/cli/seed.js', {
    QR_SEED_DATABASE: owner,
    QR_SEED_OUTPUT: seedFile,
  });
}

const VISIT_NOTES = {
  AUTO: 'ilk okutmada açılır, boşta kalınca kapanır',
  STAFF: 'personel açar (demoda açık başlar)',
  STAY: 'konaklamaya bağlı (şimdilik STAFF gibi)',
};

function createOwnerAccount(owner, tenantId, email, displayName, env) {
  const password = randomBytes(12).toString('base64url');
  execFileSync(
    process.execPath,
    [
      'packages/database/dist/cli/staff-create.js',
      '--tenant',
      tenantId,
      '--email',
      email,
      '--name',
      displayName,
    ],
    {
      input: password + '\n',
      stdio: ['pipe', 'ignore', 'inherit'],
      env: { ...env, QR_STAFF_CREATE_DATABASE: owner },
    },
  );
  return { email, password, tenantId };
}

/**
 * Demo only: the first OWNER of the demo cafe, with a password made for this run and printed once.
 * Goes through `pnpm staff:create` like an operator would, the password on standard input.
 */
function demoOwner(owner, seedFile, panelOrigin, env) {
  const { points } = JSON.parse(readFileSync(seedFile, 'utf8'));
  const tenant = points['salon-12']?.tenantId;
  if (!tenant) return null;
  const account = createOwnerAccount(owner, tenant, 'sahip@luwi.example', 'Demo Sahip', env);
  console.log('\nPanel: ' + panelOrigin);
  console.log(
    'Panel girişi (yalnız bu çalıştırma için): ' + account.email + '  parola: ' + account.password,
  );
  return account;
}

/**
 * Demo/lab only: creates a simulator merchant and configures the demo tenant's payment account
 * through the exact admin route (`PUT /v1/admin/payment-account`) so the credential is sealed via
 * the API's own sealing path. Production seeds never create a payment account.
 */
async function setupDemoPaymentAccount(panelOrigin, simulatorOrigin, controlToken, ownerAccount) {
  if (!ownerAccount) return;
  const merchantRes = await fetch(simulatorOrigin + '/control/merchants', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Sim-Control': controlToken },
    body: '{}',
  });
  if (!merchantRes.ok) {
    throw Error('simulator merchant setup failed: ' + merchantRes.status);
  }
  const { merchantId, secret } = await merchantRes.json();
  const panelHeaders = {
    Origin: panelOrigin,
    'X-QR-Panel': '1',
    'Content-Type': 'application/json',
  };
  const loginRes = await fetch(panelOrigin + '/api/admin/auth/login', {
    method: 'POST',
    headers: panelHeaders,
    body: JSON.stringify({ email: ownerAccount.email, password: ownerAccount.password }),
  });
  if (!loginRes.ok) throw Error('demo payment account login failed: ' + loginRes.status);
  const setCookie = loginRes.headers.get('set-cookie') ?? '';
  const cookiePair = /^((?:__Host-)?qr-staff=[^;]*)/.exec(setCookie)?.[1];
  if (!cookiePair) throw Error('demo payment account login returned no session cookie');
  try {
    const putRes = await fetch(panelOrigin + '/api/admin/payment-account', {
      method: 'PUT',
      headers: { ...panelHeaders, Cookie: cookiePair },
      body: JSON.stringify({
        provider: 'SIMULATOR',
        mode: 'TEST',
        credential: { merchantId, secret },
      }),
    });
    if (!putRes.ok) {
      throw Error('demo payment account setup failed: ' + putRes.status);
    }
  } finally {
    // The demo owner's session ends here: nothing of it outlives the setup.
    const logout = await fetch(panelOrigin + '/api/admin/auth/logout', {
      method: 'POST',
      headers: { Origin: panelOrigin, 'X-QR-Panel': '1', Cookie: cookiePair },
    }).catch((error) => error);
    if (!(logout instanceof Response) || !logout.ok)
      console.warn(
        'Uyarı: demo ödeme hesabı kurulumundan sonra oturum kapatılamadı (' +
          (logout instanceof Response ? logout.status : String(logout)) +
          '); oturum süresi dolunca kendiliğinden kapanır.',
      );
  }
}

function demoLinks(webOrigin, seedFile) {
  const { points } = JSON.parse(readFileSync(seedFile, 'utf8'));
  console.log('\nDemo masaları (bu çalıştırmaya özel QR bağlantıları):');
  for (const alias of DEMO_ALIASES) {
    const point = points[alias];
    if (point)
      console.log(
        '  ' +
          alias.padEnd(10) +
          webOrigin +
          '/q/' +
          point.token +
          '  ' +
          point.label +
          '  [' +
          point.visitMode +
          ': ' +
          (VISIT_NOTES[point.visitMode] ?? '') +
          ']',
      );
  }
  console.log(
    'Temizlik işi (boşta kalan AUTO ziyaretleri, süresi dolan oturumlar) her ' +
      CLEANUP_INTERVAL_MS / 1000 +
      ' sn çalışır.\n',
  );
}

/**
 * Runs the cleanup CLI every `intervalMs`, waiting for one run to end before scheduling the next.
 * Local demo only; production scheduling is documented in docs/veri-modeli.md.
 */
function scheduleCleanup(
  env,
  intervalMs,
  track,
  script = 'apps/worker/dist/cli/cleanup.js',
  logFile = undefined,
) {
  let timer;
  let cancelled = false;
  const tick = async () => {
    if (cancelled) return;
    if (logFile) {
      const fd = openSync(logFile, 'a');
      try {
        await new Promise((resolve, reject) => {
          const child = spawn(process.execPath, [script], {
            stdio: ['ignore', fd, 'inherit'],
            env,
          });
          track(child);
          child.once('error', reject);
          child.once('exit', (code) => resolve(code));
        });
      } finally {
        closeSync(fd);
      }
    } else {
      await runChild(process.execPath, [script], env, track);
    }
    if (!cancelled) timer = setTimeout(tick, intervalMs);
  };
  timer = setTimeout(tick, intervalMs);
  return () => {
    cancelled = true;
    clearTimeout(timer);
  };
}

/**
 * mode: `demo` (fixed ports, runs until Ctrl+C), `test` (database and API integration tests) or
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
  // Sealing keys of this run (docs/tahsilat.md "G2a"): the API seals with the public key, the
  // payments service opens with the private one. Never written anywhere; they die with the run.
  const sealing = sealingKeys();
  // Both web apps resolve QR_API_ORIGIN per request, so ports can be chosen after the build,
  // right before the servers bind them. Each Next server listens on a private port behind its own
  // lab edge, which owns the public web or panel port.
  const [apiPort, webPort, nextPort, panelPort, panelNextPort] = e2e
    ? await freePorts(5)
    : [
        portFrom('QR_API_PORT', 3180),
        portFrom('QR_WEB_PORT', 3181),
        ...(await freePorts(1)),
        portFrom('QR_PANEL_PORT', 3182),
        ...(await freePorts(1)),
      ];
  if (new Set([apiPort, webPort, panelPort]).size !== 3) {
    throw Error('QR_API_PORT, QR_WEB_PORT and QR_PANEL_PORT must differ');
  }
  // The payment simulator always gets a free port (no demo variable names one).
  const [simulatorPort] = await freePorts(1);
  const simulatorOrigin = 'http://127.0.0.1:' + simulatorPort;
  const apiOrigin = 'http://127.0.0.1:' + apiPort;
  const webOrigin = 'http://127.0.0.1:' + webPort;
  const panelOrigin = 'http://127.0.0.1:' + panelPort;
  // Local mode in demo and e2e alike: the guest is sent to the simulator's loopback page.
  const webEnv = labWebEnv(buildEnv, apiOrigin);
  const panelEnv = {
    ...buildEnv,
    // Plain http on loopback is accepted by the panel in local mode only (proxy-config.mjs).
    QR_MODE: 'local',
    QR_API_ORIGIN: apiOrigin,
    QR_PANEL_ORIGIN: panelOrigin,
    QR_STOREFRONT_ORIGIN: webOrigin,
  };
  removeOrphans();

  const secret = () => randomBytes(24).toString('hex');
  const root = secret(),
    app = secret(),
    ownerSecret = secret(),
    workerSecret = secret(),
    staffSecret = secret(),
    mailerSecret = secret(),
    paymentsSecret = secret(),
    hooksSecret = secret(),
    proxySecret = secret(),
    runId = randomBytes(6).toString('hex');
  const seedFile = resolve(SEED_DIR, (mode === 'demo' ? 'demo' : mode + '-' + runId) + '.json');
  const panelE2eFile = resolve(SEED_DIR, 'panel-e2e-' + runId + '.json');
  const mailLog = resolve(SEED_DIR, 'mail-' + runId + '.log');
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
    // The feed test holds 50 writers while the other test files run (feed.test.ts).
    '-c',
    'max_connections=300',
  );
  let web,
    simulator,
    payments,
    edge,
    panel,
    panelEdge,
    child,
    suite,
    tests,
    cleanup,
    mail,
    stopCleanup = () => {},
    stopMail = () => {},
    stopping = false;
  const stop = () => {
    stopping = true;
    stopCleanup();
    stopMail();
    cleanup?.kill('SIGTERM');
    mail?.kill('SIGTERM');
    suite?.kill('SIGTERM');
    tests?.kill('SIGTERM');
    child?.kill('SIGTERM');
    payments?.kill('SIGTERM');
    simulator?.kill('SIGTERM');
    web?.kill('SIGTERM');
    panel?.kill('SIGTERM');
    edge?.closeAllConnections();
    edge?.close();
    panelEdge?.closeAllConnections();
    panelEdge?.close();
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
      QR_STAFF_DATABASE: 'postgresql://qr_staff:' + staffSecret + endpoint,
      // The admin API accepts writes from the panel origin; locally over plain http on loopback,
      // hence the local-only insecure cookie flag.
      QR_PANEL_ORIGIN: panelOrigin,
      QR_STAFF_COOKIE_INSECURE: '1',
      // Staff mail: the API queues it, the worker's mail command delivers it; locally the
      // delivery is a log line with the link (never outside local mode and a loopback panel).
      QR_MAIL_MODE: 'log',
    };
    const worker = 'postgresql://qr_worker:' + workerSecret + endpoint;
    const mailer = 'postgresql://qr_mailer:' + mailerSecret + endpoint;
    const paymentsDatabase = 'postgresql://qr_payments:' + paymentsSecret + endpoint;
    const hooks = 'postgresql://qr_hooks:' + hooksSecret + endpoint;
    const superuser = 'postgresql://postgres:' + root + endpoint;
    const owner = 'postgresql://qr_owner:' + ownerSecret + endpoint;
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
    bootstrap(
      superuser,
      owner,
      {
        owner: ownerSecret,
        runtime: app,
        worker: workerSecret,
        staff: staffSecret,
        mailer: mailerSecret,
        payments: paymentsSecret,
        hooks: hooksSecret,
      },
      seedFile,
      env,
    );
    if (stopping) return;
    if (mode === 'test') {
      // Test runs only: a cheap scrypt cost, so the login tests take milliseconds.
      execFileSync(
        process.execPath,
        ['packages/database/dist/cli/provision.js', '--test-staff-kdf'],
        {
          stdio: 'inherit',
          env: { ...env, QR_PROVISION_DATABASE: superuser },
        },
      );
      const testEnv = {
        ...env,
        QR_TEST_OWNER: owner,
        QR_SEED_FILE: seedFile,
        QR_MAILER_DATABASE: mailer,
      };
      const track = (proc) => (tests = proc);
      const suites = [
        // The container's log is read by the statement logging test (D3).
        // The payment tests act as the payments service, the hooks endpoint and the cleanup job.
        [
          '@qr/database',
          {
            ...testEnv,
            QR_TEST_SUPERUSER: superuser,
            QR_TEST_POSTGRES_CONTAINER: id,
            QR_PAYMENTS_DATABASE: paymentsDatabase,
            QR_HOOKS_DATABASE: hooks,
            QR_WORKER_DATABASE: worker,
          },
        ],
        // The admin tests also add memberships directly, and read staff mail as qr_mailer. The
        // notification and payment tests build their own configuration with hooks and payments.
        [
          '@qr/api',
          {
            ...testEnv,
            QR_TEST_SUPERUSER: superuser,
            QR_TEST_HOOKS_DATABASE: hooks,
            QR_TEST_PAYMENTS_DATABASE: paymentsDatabase,
          },
        ],
        // The payments service tests make scratch databases of their own (the service works
        // across tenants) and run the built API, the simulator and the service against them.
        [
          '@qr/worker',
          {
            ...testEnv,
            QR_WORKER_DATABASE: worker,
            QR_TEST_SUPERUSER: superuser,
            QR_PAYMENTS_DATABASE: paymentsDatabase,
            QR_HOOKS_DATABASE: hooks,
          },
        ],
      ];
      for (const [name, suiteEnv] of suites) {
        const code = await runChild('pnpm', ['--filter', name, 'integration'], suiteEnv, track);
        if (stopping) return;
        if (code !== 0) {
          process.exitCode = 1;
          return;
        }
      }
      return;
    }
    env.PORT = String(apiPort);
    // The payment notification endpoint and sealing key: qr_hooks role and public sealing key only.
    env.QR_HOOKS_DATABASE = hooks;
    env.QR_PAYMENTS_PUBLIC_KEY = sealing.publicKey;
    env.QR_PAYMENTS_RETURN_BASE = webOrigin;
    env.QR_PAYMENTS_HOOK_BASE = apiOrigin;
    env.QR_RATE_LIMIT_FACTOR = LAB_RATE_LIMIT_FACTOR;
    // Both web apps prove themselves with this secret and forward the address their lab edge
    // wrote, so the API limits browser traffic per client address, as in production.
    env.QR_TRUST_PROXY_SECRET = proxySecret;
    env.QR_TRUST_PROXY_ADDRESSES = '127.0.0.1';
    webEnv.QR_PROXY_SECRET = proxySecret;
    webEnv.QR_CLIENT_ADDRESS_HEADER = LAB_CLIENT_HEADER;
    panelEnv.QR_PROXY_SECRET = proxySecret;
    panelEnv.QR_CLIENT_ADDRESS_HEADER = LAB_CLIENT_HEADER;
    let luwiOwner;
    if (e2e) {
      // Test runs only, both refused outside local mode: a 2 s stream heartbeat, so the browser
      // tests measure several heartbeats through the panel proxy in seconds (production: 20 s,
      // apps/api/src/config.ts), and a 1 s guest status poll (production: 10 s,
      // apps/storefront/src/poll-config.mjs), so guest-side assertions do not wait for it. The
      // storefront is in local mode in every lab mode (labWebEnv).
      env.QR_FEED_HEARTBEAT_MS = String(E2E_HEARTBEAT_MS);
      webEnv.QR_GUEST_POLL_MS = String(E2E_GUEST_POLL_MS);
      // Test runs only: a cheap scrypt cost so Playwright auth flows finish quickly.
      execFileSync(
        process.execPath,
        ['packages/database/dist/cli/provision.js', '--test-staff-kdf'],
        {
          stdio: 'inherit',
          env: { ...env, QR_PROVISION_DATABASE: superuser },
        },
      );
      const seeded = JSON.parse(readFileSync(seedFile, 'utf8'));
      luwiOwner = createOwnerAccount(
        owner,
        seeded.tenants.luwi,
        'sahip@luwi.example',
        'Luwi Sahip',
        env,
      );
      const ornekOwner = createOwnerAccount(
        owner,
        seeded.tenants.ornek,
        'ornek@ornek.example',
        'Ornek Sahip',
        env,
      );
      mkdirSync(SEED_DIR, { recursive: true });
      writeFileSync(
        panelE2eFile,
        JSON.stringify({ owners: { luwi: luwiOwner, ornek: ornekOwner } }, null, 2) + '\n',
        { mode: 0o600 },
      );
      writeFileSync(mailLog, '', { mode: 0o600 });
    }
    // e2e: the API's request log goes to a file the browser tests read (proxy-chain.spec.ts).
    const apiLog = resolve(SEED_DIR, 'api-' + runId + '.log');
    if (e2e) mkdirSync(SEED_DIR, { recursive: true });
    const logFd = e2e ? openSync(apiLog, 'w') : undefined;
    child = spawn(process.execPath, ['apps/api/dist/main.js'], {
      stdio: logFd === undefined ? 'inherit' : ['ignore', logFd, 'inherit'],
      env,
    });
    if (logFd !== undefined) closeSync(logFd);

    const watch = (proc, expected) =>
      new Promise((resolve, reject) => {
        proc.once('error', reject);
        proc.once('exit', (code) => {
          if (!stopping && (!expected || code !== 0)) process.exitCode = 1;
          resolve(code);
        });
      });
    const apiExit = watch(child, false);
    // The payment simulator (refuses to start outside local mode) and the payments service,
    // which alone holds the private key and the qr_payments password.
    const simControlToken = secret();
    const quiet = e2e ? ['ignore', 'ignore', 'inherit'] : 'inherit';
    simulator = spawn(process.execPath, ['packages/payments/dist/cli/simulator.js'], {
      stdio: quiet,
      env: {
        ...process.env,
        QR_MODE: 'local',
        QR_SIMULATOR_PORT: String(simulatorPort),
        QR_SIMULATOR_CONTROL_TOKEN: simControlToken,
      },
    });
    const simulatorExit = watch(simulator, false);
    payments = spawn(process.execPath, ['apps/worker/dist/cli/payments.js'], {
      stdio: quiet,
      env: {
        ...process.env,
        QR_MODE: 'local',
        QR_PAYMENTS_DATABASE: paymentsDatabase,
        QR_PAYMENTS_PRIVATE_KEYS: sealing.privateKey,
        QR_PAYMENTS_RETURN_BASE: webOrigin,
        QR_PAYMENTS_HOOK_BASE: apiOrigin,
        QR_SIMULATOR_ORIGIN: simulatorOrigin,
        // Browser tests: the simulator adapter cannot look refunds up, so a refund left UNKNOWN
        // goes to staff at once (decision 60) and the resolve flow can be driven end to end.
        // The lookup path itself is covered by the payments service's integration tests.
        ...(e2e ? { QR_SIMULATOR_REFUND_LOOKUP: 'off' } : {}),
      },
    });
    const paymentsExit = watch(payments, false);
    web = spawn(
      process.execPath,
      [
        'node_modules/next/dist/bin/next',
        'start',
        '--hostname',
        '127.0.0.1',
        '--port',
        String(nextPort),
      ],
      {
        cwd: 'apps/storefront',
        stdio: e2e ? ['ignore', 'ignore', 'inherit'] : 'inherit',
        env: webEnv,
      },
    );
    const webExit = watch(web, false);
    panel = spawn(
      process.execPath,
      [
        'node_modules/next/dist/bin/next',
        'start',
        '--hostname',
        '127.0.0.1',
        '--port',
        String(panelNextPort),
      ],
      {
        cwd: 'apps/panel',
        stdio: e2e ? ['ignore', 'ignore', 'inherit'] : 'inherit',
        env: panelEnv,
      },
    );
    const panelExit = watch(panel, false);
    edge = await startEdge({
      port: webPort,
      target: 'http://127.0.0.1:' + nextPort,
      header: LAB_CLIENT_HEADER,
    });
    panelEdge = await startEdge({
      port: panelPort,
      target: 'http://127.0.0.1:' + panelNextPort,
      header: LAB_CLIENT_HEADER,
    });
    const down = () =>
      stopping ||
      child.exitCode !== null ||
      web.exitCode !== null ||
      panel.exitCode !== null ||
      simulator.exitCode !== null ||
      payments.exitCode !== null;
    if (!e2e) {
      stopCleanup = scheduleCleanup(
        { ...process.env, QR_WORKER_DATABASE: worker },
        CLEANUP_INTERVAL_MS,
        (proc) => (cleanup = proc),
      );
      stopMail = scheduleCleanup(
        { ...env, QR_MAILER_DATABASE: mailer },
        MAIL_INTERVAL_MS,
        (proc) => (mail = proc),
        'apps/worker/dist/cli/mail.js',
      );
      demoLinks(webOrigin, seedFile);
      const ownerAccount = demoOwner(owner, seedFile, panelOrigin, env);
      if (
        (await waitFor(apiOrigin + '/readyz', 'API', down)) &&
        (await waitFor(panelOrigin + '/giris', 'Panel', down)) &&
        (await waitFor(simulatorOrigin + '/healthz', 'Simulator', down))
      ) {
        await setupDemoPaymentAccount(panelOrigin, simulatorOrigin, simControlToken, ownerAccount);
      }
      console.log('Ödeme simülatörü: ' + simulatorOrigin + ' (yalnız bu çalıştırma)\n');
      await Promise.race([apiExit, webExit, panelExit, simulatorExit, paymentsExit]);
      stop();
      await Promise.all([apiExit, webExit, panelExit, simulatorExit, paymentsExit]);
      return;
    }
    if (!(await waitFor(apiOrigin + '/readyz', 'API', down))) return;
    if (!(await waitFor(webOrigin + '/', 'Web', down))) return;
    if (!(await waitFor(panelOrigin + '/giris', 'Panel', down))) return;
    if (!(await waitFor(simulatorOrigin + '/healthz', 'Simulator', down))) return;
    await setupDemoPaymentAccount(panelOrigin, simulatorOrigin, simControlToken, luwiOwner);
    stopMail = scheduleCleanup(
      { ...env, QR_MAILER_DATABASE: mailer },
      E2E_MAIL_INTERVAL_MS,
      (proc) => (mail = proc),
      'apps/worker/dist/cli/mail.js',
      mailLog,
    );
    console.log(
      'e2e stack: web ' +
        webOrigin +
        ', panel ' +
        panelOrigin +
        ', API ' +
        apiOrigin +
        ', run ' +
        runId,
    );
    const rawArgs = process.argv.slice(2);
    const onlyPanel = rawArgs.includes('--panel');
    const onlyStorefront = rawArgs.includes('--storefront');
    const extraArgs = rawArgs.filter((arg) => arg !== '--panel' && arg !== '--storefront');
    const e2eSuites = onlyPanel
      ? ['@qr/panel']
      : onlyStorefront
        ? ['@qr/storefront']
        : ['@qr/storefront', '@qr/panel'];
    const e2eEnv = {
      ...process.env,
      QR_WEB_ORIGIN: webOrigin,
      QR_PANEL_ORIGIN: panelOrigin,
      QR_SEED_FILE: seedFile,
      QR_API_LOG: apiLog,
      QR_MAIL_LOG: mailLog,
      QR_PANEL_E2E_FILE: panelE2eFile,
      QR_NEXT_DIST_DIR: E2E_DIST,
      QR_SIMULATOR_ORIGIN: simulatorOrigin,
      QR_SIMULATOR_CONTROL_TOKEN: simControlToken,
      // The API's own origin, for the test that makes the simulator notify an account directly
      // (payments-findings.spec.ts): the simulator posts only to loopback addresses.
      QR_E2E_API_ORIGIN: apiOrigin,
      // The disposable database, for the few tests that need more rows than a browser makes in
      // reasonable time (apps/panel/e2e/db-seed.ts): never set outside e2e runs.
      QR_E2E_POSTGRES_CONTAINER: id,
      QR_E2E_SUPERUSER: superuser,
      // What the stack runs with, for the tests that measure it (live-stream.spec.ts). Other
      // names than the servers' own: tests that start their own web server pass their
      // environment on, and those servers do not run in local mode.
      QR_E2E_HEARTBEAT_MS: String(E2E_HEARTBEAT_MS),
      QR_E2E_GUEST_POLL_MS: String(E2E_GUEST_POLL_MS),
    };
    for (const pkg of e2eSuites) {
      suite = spawn('pnpm', ['--filter', pkg, 'exec', 'playwright', 'test', ...extraArgs], {
        stdio: 'inherit',
        env: e2eEnv,
      });
      const code = await new Promise((resolve, reject) => {
        suite.once('error', reject);
        suite.once('exit', (status) => resolve(status));
      });
      suite = undefined;
      if (stopping) break;
      if (code !== 0) {
        process.exitCode = 1;
        break;
      }
    }
    stop();
    await Promise.all([apiExit, webExit, panelExit, simulatorExit, paymentsExit]);
  } catch (error) {
    process.exitCode = 1;
    throw error;
  } finally {
    stop();
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
    docker('rm', '-f', id);
    // The tokens die with the database; only the demo record stays for `pnpm demo` e2e runs.
    if (mode !== 'demo') rmSync(seedFile, { force: true });
    if (e2e) {
      rmSync(resolve(SEED_DIR, 'api-' + runId + '.log'), { force: true });
      rmSync(panelE2eFile, { force: true });
      rmSync(mailLog, { force: true });
    }
  }
}
