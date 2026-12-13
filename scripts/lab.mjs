import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
function docker(...args) {
  return execFileSync('docker', args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
  }).trim();
}
export async function run(mode) {
  execFileSync('pnpm', [mode === 'demo' ? 'build' : 'test'], { stdio: 'inherit' });
  const secret = () => randomBytes(24).toString('hex');
  const root = secret(),
    app = secret();
  const id = docker(
    'run',
    '--rm',
    '-d',
    '--label',
    'qr.scope=local-demo',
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
    stopping = false;
  const stop = () => {
    stopping = true;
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
    else env.PORT = '3180';
    child =
      mode === 'demo'
        ? spawn(process.execPath, ['apps/api/dist/main.js'], { stdio: 'inherit', env })
        : spawn('pnpm', ['--filter', '@qr/api', 'integration'], { stdio: 'inherit', env });

    const watch = (proc) =>
      new Promise((resolve, reject) => {
        proc.once('error', reject);
        proc.once('exit', (code) => {
          if (!stopping && (mode === 'demo' || code !== 0)) process.exitCode = 1;
          resolve();
        });
      });
    const apiExit = watch(child);
    if (mode === 'test') await apiExit;
    else {
      web = spawn(
        process.execPath,
        ['node_modules/next/dist/bin/next', 'start', '--hostname', '127.0.0.1', '--port', '3181'],
        {
          cwd: 'apps/storefront',
          stdio: 'inherit',
          env: { ...process.env, NEXT_TELEMETRY_DISABLED: '1' },
        },
      );
      const webExit = watch(web);
      await Promise.race([apiExit, webExit]);
      stop();
      await Promise.all([apiExit, webExit]);
    }
  } finally {
    stop();
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
    docker('rm', '-f', id);
  }
}
