import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { CLEANUP_INTERVAL_MS } from './config.mjs';
import { ensureContainer, waitReady } from './docker.mjs';
import { buildEnvs } from './env.mjs';
import { migrateWithinWindow } from './init.mjs';
import { acquireLock } from './lock.mjs';
import { RotatingLog } from './logs.mjs';
import { assertBuilt, assertPortsFree } from './ports.mjs';
import {
  REPO_ROOT,
  ensureDir,
  initComplete,
  readState,
  stagePaths,
  writePrivate,
} from './state.mjs';
import { Supervisor } from './supervisor.mjs';

const NEXT_BIN = 'node_modules/next/dist/bin/next';

/** Every process of a running stage, in start order (stopped in reverse). */
export function processSpecs(state, envs) {
  const node = process.execPath;
  const next = (app, port, env) => ({
    kind: 'service',
    command: node,
    args: [NEXT_BIN, 'start', '--hostname', '127.0.0.1', '--port', String(port)],
    cwd: join(REPO_ROOT, 'apps', app),
    env,
  });
  const script = (file, env, extra = {}) => ({
    kind: 'service',
    command: node,
    args: [file],
    cwd: REPO_ROOT,
    env,
    ...extra,
  });
  const edge = 'scripts/stage/edge-main.mjs';
  return [
    { name: 'api', ...script('apps/api/dist/main.js', envs.api) },
    { name: 'payments', ...script('apps/worker/dist/cli/payments.js', envs.payments) },
    { name: 'storefront', ...next('storefront', state.ports.webNext, envs.storefront) },
    { name: 'panel', ...next('panel', state.ports.panelNext, envs.panel) },
    { name: 'web-edge', ...script(edge, envs['web-edge']) },
    { name: 'panel-edge', ...script(edge, envs['panel-edge']) },
    { name: 'hook-edge', ...script(edge, envs['hook-edge']) },
    {
      name: 'cleanup',
      ...script('apps/worker/dist/cli/cleanup.js', envs.cleanup, {
        kind: 'timer',
        intervalMs: CLEANUP_INTERVAL_MS,
      }),
    },
  ];
}

/** `pnpm stage up`: the foreground supervisor the service manager runs. */
export async function upCommand(dir) {
  const state = readState(dir);
  if (!initComplete(state))
    throw new Error('stage init did not finish; run `pnpm stage init --resume` first.');
  assertBuilt();
  ensureDir(dir);
  const paths = stagePaths(dir);
  const unlock = acquireLock(paths.pid);
  const log = new RotatingLog(join(paths.logs, 'stage.log'));
  const say = (text) => {
    console.log(text);
    log.note(text);
  };
  let supervisor;
  try {
    // PostgreSQL's port belongs to the container, which may well be running already.
    await assertPortsFree(
      Object.fromEntries(Object.entries(state.ports).filter(([name]) => name !== 'postgres')),
    );
    const container = ensureContainer(state);
    say('PostgreSQL container ' + state.docker.container + ': ' + container);
    await waitReady(state);
    migrateWithinWindow(state);
    say('migrations applied; migration window closed');
    const startedAt = Date.now();
    const writeStatus = () =>
      writePrivate(
        paths.status,
        JSON.stringify(
          { supervisorPid: process.pid, startedAt, processes: supervisor.snapshot() },
          null,
          2,
        ) + '\n',
      );
    supervisor = new Supervisor({
      specs: processSpecs(state, buildEnvs(state)),
      logDir: paths.logs,
      onChange: writeStatus,
    });
    supervisor.start();
    say('stage up: ' + supervisor.entries.length + ' processes supervised; logs in ' + paths.logs);
    say('  web    ' + state.origins.web + ' -> 127.0.0.1:' + state.ports.web);
    say('  panel  ' + state.origins.panel + ' -> 127.0.0.1:' + state.ports.panel);
    say('  hooks  ' + state.origins.hook + ' -> 127.0.0.1:' + state.ports.hook);
    await new Promise((resolve) => {
      const stop = (signal) => {
        say('stage up: ' + signal + ' received, stopping');
        resolve();
      };
      process.once('SIGTERM', stop);
      process.once('SIGINT', stop);
    });
    await supervisor.stop();
    say('stage up: stopped');
  } finally {
    if (supervisor && !supervisor.stopping) await supervisor.stop();
    rmSync(paths.status, { force: true });
    log.close();
    unlock();
  }
}
