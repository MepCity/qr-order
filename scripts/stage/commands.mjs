import { existsSync, readFileSync, rmSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { containerState, psqlAsOwner, removeContainer, removeVolume } from './docker.mjs';
import { runningUp } from './lock.mjs';
import { isStageUp } from './pid-identity.mjs';
import { REPO_ROOT, readState, stagePaths } from './state.mjs';

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

/** The supervisor's status file, if its supervisor is still alive. */
export function liveStatus(dir, isUp = isStageUp) {
  const status = readJson(stagePaths(dir).status);
  return status && isUp(status.supervisorPid) ? status : null;
}

async function probe(url, { method = 'GET', expect = (status) => status < 400 } = {}) {
  try {
    const response = await fetch(url, {
      method,
      redirect: 'manual',
      signal: AbortSignal.timeout(5000),
    });
    await response.body?.cancel();
    return expect(response.status) ? 'ok' : 'HTTP ' + response.status;
  } catch (error) {
    return 'down (' + (error.cause?.code ?? error.name) + ')';
  }
}

const seconds = (ms) => Math.round(ms / 1000) + ' s';

/** `pnpm stage status`: no secrets; resolves false when anything is down. */
export async function statusCommand(dir) {
  const state = readState(dir);
  let healthy = true;
  const container = containerState(state.docker.container) ?? 'missing';
  if (container !== 'running') healthy = false;
  console.log('Container ' + state.docker.container + ': ' + container);
  const status = liveStatus(dir);
  if (!status) {
    healthy = false;
    console.log('Supervisor: not running (start it with `pnpm stage up` or launchd)');
  } else {
    const now = Date.now();
    console.log(
      'Supervisor: pid ' + status.supervisorPid + ', up ' + seconds(now - status.startedAt),
    );
    for (const [name, entry] of Object.entries(status.processes)) {
      let line = '  ' + name.padEnd(11) + entry.status.padEnd(11);
      if (entry.kind === 'timer') {
        line += 'runs ' + entry.runs + (entry.lastExit ? ', last ' + entry.lastExit : '');
      } else {
        if (entry.status !== 'running') healthy = false;
        if (entry.pid) line += 'pid ' + entry.pid + ', up ' + seconds(now - entry.startedAt) + ', ';
        line += 'restarts ' + entry.restarts;
        if (entry.lastExit) line += ', last exit ' + entry.lastExit;
      }
      console.log(line);
    }
  }
  console.log('Origins: web ' + state.origins.web);
  console.log('         panel ' + state.origins.panel);
  console.log('         hooks ' + state.origins.hook);
  const local = (port, path) => 'http://127.0.0.1:' + port + path;
  const checks = [
    ['API /readyz', await probe(local(state.ports.api, '/readyz'))],
    ['storefront edge /', await probe(local(state.ports.web, '/'))],
    ['panel edge /giris', await probe(local(state.ports.panel, '/giris'))],
    // The hook edge answers 404 to anything but a notification: that answer means it is up.
    ['hook edge', await probe(local(state.ports.hook, '/'), { expect: (code) => code === 404 })],
  ];
  for (const [label, result] of checks) {
    if (result !== 'ok') healthy = false;
    console.log('Health ' + label.padEnd(18) + result);
  }
  console.log(healthy ? 'Status: ok' : 'Status: DOWN');
  return healthy;
}

/** `pnpm stage links`: the QR links of the sample data and the panel. */
export function linksCommand(dir) {
  const state = readState(dir);
  const paths = stagePaths(dir);
  const record = readJson(paths.seed);
  if (!record) throw new Error('No seed record at ' + paths.seed + '; init has not finished.');
  console.log('TEST install. These QR links are capability URLs: anyone holding one can open');
  console.log('that service point and order. Share them only with testers.\n');
  for (const [alias, point] of Object.entries(record.points))
    console.log(
      '  ' +
        point.tenant.padEnd(6) +
        alias.padEnd(12) +
        state.origins.web +
        '/q/' +
        point.token +
        '  ' +
        point.label,
    );
  console.log('\nPanel: ' + state.origins.panel + '/giris');
  console.log('Owner: ' + state.ownerEmail + ' (password in ' + paths.ownerPassword + ')');
}

/** `pnpm stage iyzico on|off`: the payments.iyzicoEnabled platform switch. */
export function iyzicoCommand(dir, value) {
  if (value !== 'on' && value !== 'off') throw new Error('Usage: pnpm stage iyzico on|off');
  const state = readState(dir);
  const result = psqlAsOwner(
    state,
    "SELECT ledger.set_platform_switch('payments.iyzicoEnabled', " +
      (value === 'on' ? 'true' : 'false') +
      ')',
  );
  console.log('payments.iyzicoEnabled = ' + (result === 't' ? 'on' : 'off'));
}

/** `pnpm stage destroy --yes-delete-data`. Without the flag it only explains. */
export async function destroyCommand(dir, confirmed, hooks = {}) {
  const {
    isUp = isStageUp,
    kill = (pid, signal) => process.kill(pid, signal),
    sleep = (ms) => delay(ms),
    remove = (state) => {
      removeContainer(state);
      removeVolume(state);
    },
    waitMs = 90_000,
  } = hooks;
  const paths = stagePaths(dir);
  if (!existsSync(paths.state)) {
    console.log('No stage install at ' + dir + '; nothing to destroy.');
    return;
  }
  const state = readState(dir);
  if (!confirmed) {
    console.log('destroy deletes the whole test install for good:');
    console.log('  - stops `pnpm stage up` if it runs (unload the launchd agent first, or it');
    console.log('    starts again)');
    console.log(
      '  - removes container ' + state.docker.container + ' and volume ' + state.docker.volume,
    );
    console.log('    (the database: orders, accounts, QR links)');
    console.log('  - removes ' + dir + ' (secrets, payment keys, seed record, logs)');
    console.log('Take a backup first (docs/deneme-ortami.md). To go ahead:');
    console.log('  pnpm stage destroy --yes-delete-data');
    return;
  }
  // The up.pid lock, not status.json, tells whether an `up` runs; only a verified one is signalled.
  const pid = runningUp(paths.pid, isUp);
  if (pid !== null) {
    console.log('Stopping the supervisor (pid ' + pid + ')');
    kill(pid, 'SIGTERM');
    for (let waited = 0; waited < waitMs && isUp(pid); waited += 250) await sleep(250);
    if (isUp(pid)) throw new Error('The supervisor did not stop; nothing was deleted.');
  }
  remove(state);
  rmSync(dir, { recursive: true, force: true });
  console.log('Removed container, volume and ' + dir + '.');
}

/** The directory of the first `docker` executable on PATH, if any. */
function dockerDir(path = process.env.PATH ?? '') {
  for (const dir of path.split(delimiter)) if (dir && existsSync(join(dir, 'docker'))) return dir;
  return null;
}

const xml = (text) =>
  String(text)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');

/** `pnpm stage launchd --print`: the launchd agent for this checkout, on stdout. */
export function launchdCommand(dir, print) {
  if (!print)
    throw new Error(
      'Usage: pnpm stage launchd --print > ~/Library/LaunchAgents/com.qr.stage.plist',
    );
  const template = readFileSync(
    join(REPO_ROOT, 'deploy/launchd/com.qr.stage.plist.template'),
    'utf8',
  );
  const path = [
    dirname(process.execPath),
    dockerDir(),
    '/opt/homebrew/bin',
    '/usr/local/bin',
    '/usr/bin',
    '/bin',
    '/usr/sbin',
    '/sbin',
  ].filter((entry, index, all) => entry && all.indexOf(entry) === index);
  const values = {
    NODE: process.execPath,
    REPO: REPO_ROOT.replace(/\/$/, ''),
    STATE_DIR: dir,
    PATH: path.join(':'),
    HOME: process.env.HOME ?? '',
  };
  process.stdout.write(
    template.replace(/\{\{([A-Z_]+)\}\}/g, (match, name) =>
      name in values ? xml(values[name]) : match,
    ),
  );
}
