import { execFileSync } from 'node:child_process';
import { connect } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';

/**
 * The stage's PostgreSQL container through the plain `docker` CLI on PATH (Docker Desktop or
 * colima alike). Only the container and volume named in state.json are ever touched, and only
 * after their `qr.stage` label matched the install's id.
 */

export const LABEL = 'qr.stage';

/** Runs docker; returns stdout. Errors carry docker's first stderr line, never the env. */
export function docker(args, { env, input } = {}) {
  try {
    return execFileSync('docker', args, {
      encoding: 'utf8',
      input,
      env: env ? { ...process.env, ...env } : process.env,
      stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
    }).trim();
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error('docker CLI not found on PATH');
    const reason = String(error.stderr ?? '')
      .trim()
      .split('\n')[0];
    throw new Error('docker ' + args[0] + ' failed' + (reason ? ': ' + reason : ''));
  }
}

const quiet = (args) => {
  try {
    return docker(args);
  } catch {
    return null;
  }
};

/** `running`, `exited`, … or null when there is no such container. */
export const containerState = (name) =>
  quiet(['container', 'inspect', '--format', '{{.State.Status}}', name]);

export const containerLabel = (name) =>
  quiet(['container', 'inspect', '--format', '{{index .Config.Labels "' + LABEL + '"}}', name]);

export const volumeExists = (name) => quiet(['volume', 'inspect', name]) !== null;

export const volumeLabel = (name) =>
  quiet(['volume', 'inspect', '--format', '{{index .Labels "' + LABEL + '"}}', name]);

/** The container is ours (label matches) or absent; anything else is refused. */
export function assertOwnContainer(state) {
  const { container } = state.docker;
  if (containerState(container) === null) return false;
  if (containerLabel(container) !== state.stageId)
    throw new Error(
      'Container ' + container + ' exists but was not created by this stage install; refusing.',
    );
  return true;
}

export function assertOwnVolume(state) {
  const { volume } = state.docker;
  if (!volumeExists(volume)) return false;
  if (volumeLabel(volume) !== state.stageId)
    throw new Error(
      'Volume ' + volume + ' exists but was not created by this stage install; refusing.',
    );
  return true;
}

export function createVolume(state) {
  docker(['volume', 'create', '--label', LABEL + '=' + state.stageId, state.docker.volume]);
}

/**
 * Creates and starts the container on the existing volume. The superuser password reaches docker
 * through its environment (`-e NAME` without a value), never through argv.
 */
export function runContainer(state) {
  docker(
    [
      'run',
      '-d',
      '--name',
      state.docker.container,
      '--label',
      LABEL + '=' + state.stageId,
      '--restart',
      'unless-stopped',
      '-p',
      '127.0.0.1:' + state.ports.postgres + ':5432',
      '-v',
      state.docker.volume + ':/var/lib/postgresql/data',
      '-e',
      'POSTGRES_DB=' + state.database,
      '-e',
      'POSTGRES_PASSWORD',
      state.docker.image,
    ],
    { env: { POSTGRES_PASSWORD: state.secrets.postgres } },
  );
}

/** Starts a stopped container; recreates a missing one on the existing volume, never the volume. */
export function ensureContainer(state) {
  if (!assertOwnVolume(state))
    throw new Error(
      'Volume ' +
        state.docker.volume +
        ' is missing: the database is gone. Restore a backup or run ' +
        '`pnpm stage destroy --yes-delete-data` and `pnpm stage init` again.',
    );
  if (!assertOwnContainer(state)) {
    runContainer(state);
    return 'created';
  }
  if (containerState(state.docker.container) !== 'running') {
    docker(['start', state.docker.container]);
    return 'started';
  }
  return 'running';
}

function tcpOpen(port) {
  return new Promise((resolve) => {
    const socket = connect({ host: '127.0.0.1', port });
    socket.setTimeout(1000);
    const done = (ok) => {
      socket.destroy();
      resolve(ok);
    };
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
    socket.once('timeout', () => done(false));
  });
}

/** Waits until PostgreSQL answers inside the container and its published port is reachable. */
export async function waitReady(state, attempts = 120) {
  for (let i = 0; i < attempts; i++) {
    const ready =
      quiet([
        'exec',
        state.docker.container,
        'pg_isready',
        '-h',
        '127.0.0.1',
        '-U',
        'postgres',
        '-d',
        state.database,
      ]) !== null && (await tcpOpen(state.ports.postgres));
    if (ready) return;
    await delay(500);
  }
  throw new Error('PostgreSQL in ' + state.docker.container + ' did not become ready');
}

/**
 * One statement as qr_owner over the container's local socket (trusted inside the container, so
 * no password travels). Returns psql's unaligned output.
 */
export function psqlAsOwner(state, sql) {
  return docker([
    'exec',
    state.docker.container,
    'psql',
    '-X',
    '-q',
    '-U',
    'qr_owner',
    '-d',
    state.database,
    '-v',
    'ON_ERROR_STOP=1',
    '-tAc',
    sql,
  ]);
}

export function removeContainer(state) {
  if (assertOwnContainer(state)) docker(['rm', '-f', state.docker.container]);
}

export function removeVolume(state) {
  if (assertOwnVolume(state)) docker(['volume', 'rm', state.docker.volume]);
}
