import { randomBytes } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** The checkout the stage runs from (scripts/stage/ is two levels below it). */
export const REPO_ROOT = fileURLToPath(new URL('../..', import.meta.url));

/** The state directory: QR_STAGE_DIR, or `.local/stage` in the checkout (git-ignored). */
export function stageDir(env = process.env) {
  const raw = env.QR_STAGE_DIR;
  if (!raw) return join(REPO_ROOT, '.local', 'stage');
  return isAbsolute(raw) ? raw : resolve(REPO_ROOT, raw);
}

export function stagePaths(dir) {
  return Object.freeze({
    dir,
    state: join(dir, 'state.json'),
    seed: join(dir, 'seed.json'),
    ownerPassword: join(dir, 'owner-password.txt'),
    logs: join(dir, 'logs'),
    status: join(dir, 'status.json'),
    pid: join(dir, 'up.pid'),
  });
}

/** Role passwords: 48 hex digits (provisioning accepts 32–128 letters or digits). */
const rolePassword = () => randomBytes(24).toString('hex');

export const ROLES = Object.freeze([
  'owner',
  'runtime',
  'worker',
  'staff',
  'mailer',
  'payments',
  'hooks',
]);

/** Every secret of a new install, generated here and kept only in state.json. */
export function generateSecrets() {
  const roles = Object.fromEntries(ROLES.map((role) => [role, rolePassword()]));
  return { postgres: rolePassword(), roles, proxy: rolePassword() };
}

/** Init steps in order; each is recorded in state.json once done. */
export const INIT_STEPS = Object.freeze([
  'container',
  'provision',
  'migrate',
  'closeWindow',
  'seed',
  'switches',
  'owner',
]);

export const initComplete = (state) => INIT_STEPS.every((step) => state.steps[step] === 'done');

export class StateExistsError extends Error {}

/** Creates the directory (0700, also when it exists) and its logs directory. */
export function ensureDir(dir) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  const logs = join(dir, 'logs');
  mkdirSync(logs, { recursive: true, mode: 0o700 });
  chmodSync(logs, 0o700);
}

/**
 * Writes a new state.json (0600) and refuses to replace one: an existing install is continued
 * with `up` or `init --resume`, or removed with `destroy --yes-delete-data`.
 */
export function createState(dir, state) {
  ensureDir(dir);
  const file = stagePaths(dir).state;
  let fd;
  try {
    fd = openSync(file, 'wx', 0o600);
  } catch (error) {
    if (error.code === 'EEXIST')
      throw new StateExistsError(
        file +
          ' already exists. Start the install with `pnpm stage up`, finish a failed init with ' +
          '`pnpm stage init --resume`, or remove everything with `pnpm stage destroy --yes-delete-data`.',
      );
    throw error;
  }
  try {
    writeSync(fd, JSON.stringify(state, null, 2) + '\n');
  } finally {
    closeSync(fd);
  }
  chmodSync(file, 0o600);
}

export function readState(dir) {
  const file = stagePaths(dir).state;
  if (!existsSync(file))
    throw new Error('No stage install at ' + dir + ' (state.json missing). Run `pnpm stage init`.');
  return JSON.parse(readFileSync(file, 'utf8'));
}

/** Writes a JSON or text file readable by this user only, replacing it atomically. */
export function writePrivate(file, content) {
  const temp = file + '.' + process.pid + '.tmp';
  writeFileSync(temp, content, { mode: 0o600 });
  chmodSync(temp, 0o600);
  renameSync(temp, file);
}

export function saveState(dir, state) {
  writePrivate(stagePaths(dir).state, JSON.stringify(state, null, 2) + '\n');
}

/** The connection URL of `user` (passwords are hex, so nothing needs escaping). */
export function databaseUrl(state, user, password) {
  return (
    'postgresql://' +
    user +
    ':' +
    password +
    '@127.0.0.1:' +
    state.ports.postgres +
    '/' +
    state.database
  );
}

export const roleUrl = (state, role) => databaseUrl(state, 'qr_' + role, state.secrets.roles[role]);

export const superuserUrl = (state) => databaseUrl(state, 'postgres', state.secrets.postgres);
