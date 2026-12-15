import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import {
  DEFAULTS,
  dockerName,
  onOff,
  ownerEmail,
  parsePorts,
  rateLimitFactor,
  validateOrigins,
} from './config.mjs';
import {
  assertOwnContainer,
  assertOwnVolume,
  containerState,
  createVolume,
  docker,
  ensureContainer,
  psqlAsOwner,
  runContainer,
  volumeExists,
  waitReady,
} from './docker.mjs';
import { assertBuilt, assertPortsFree } from './ports.mjs';
import {
  REPO_ROOT,
  createState,
  ensureDir,
  generateSecrets,
  initComplete,
  readState,
  roleUrl,
  saveState,
  stagePaths,
  superuserUrl,
  writePrivate,
} from './state.mjs';

/** Runs one of the packages' CLIs from the checkout; its output is its own (no secrets in it). */
function node(script, env, { args = [], input } = {}) {
  execFileSync(process.execPath, [script, ...args], {
    cwd: REPO_ROOT,
    input,
    env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', ...env },
    stdio: [input === undefined ? 'ignore' : 'pipe', 'inherit', 'inherit'],
  });
}

/** One sealing key pair from the package's own keygen; its output never reaches a terminal. */
function paymentKeyPair() {
  const lines = execFileSync(process.execPath, ['packages/payments/dist/cli/keygen.js', '1'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
  }).split('\n');
  const value = (name) => lines.find((line) => line.startsWith(name + '='))?.slice(name.length + 1);
  const publicKey = value('QR_PAYMENTS_PUBLIC_KEY');
  const privateKey = value('QR_PAYMENTS_PRIVATE_KEYS');
  if (!publicKey || !privateKey) throw new Error('payments keygen failed');
  return { publicKey, privateKey };
}

const flagOrEnv = (flags, flag, name) => flags[flag] ?? process.env[name] ?? undefined;

/**
 * The state of a new install from the init flags (or QR_STAGE_WEB_ORIGIN, QR_STAGE_PANEL_ORIGIN,
 * QR_STAGE_HOOK_ORIGIN). Validation first, so a typo creates nothing.
 */
export function newState(flags) {
  const origins = validateOrigins({
    web: flagOrEnv(flags, 'web-origin', 'QR_STAGE_WEB_ORIGIN'),
    panel: flagOrEnv(flags, 'panel-origin', 'QR_STAGE_PANEL_ORIGIN'),
    hook: flagOrEnv(flags, 'hook-origin', 'QR_STAGE_HOOK_ORIGIN'),
  });
  return {
    version: 1,
    stageId: randomUUID(),
    createdAt: new Date().toISOString(),
    origins,
    ports: parsePorts(flags),
    docker: {
      container: dockerName(flags['container-name'] ?? DEFAULTS.container, '--container-name'),
      volume: dockerName(flags['volume-name'] ?? DEFAULTS.volume, '--volume-name'),
      image: DEFAULTS.image,
    },
    database: DEFAULTS.database,
    ownerEmail: ownerEmail(flags['owner-email'] ?? DEFAULTS.ownerEmail),
    rateLimitFactor: rateLimitFactor(flags['rate-limit-factor']),
    iyzicoReporting: onOff(flags['iyzico-reporting'], '--iyzico-reporting'),
    secrets: generateSecrets(),
    paymentKeys: null,
    steps: {},
  };
}

/** `up`: open the migration window, apply new migrations, close it again. */
export function migrateWithinWindow(state) {
  const superuser = { QR_PROVISION_DATABASE: superuserUrl(state) };
  node('packages/database/dist/cli/provision.js', superuser, { args: ['--open-migration-window'] });
  migrateThenCloseWindow(state, node);
}

/**
 * Applies migrations, then closes the migration window (qr_owner may no longer become the
 * definer roles, debt Q2) even when they fail. The migration error wins over a close error.
 */
export function migrateThenCloseWindow(state, run) {
  const superuser = { QR_PROVISION_DATABASE: superuserUrl(state) };
  const close = () =>
    run('packages/database/dist/cli/provision.js', superuser, {
      args: ['--close-migration-window'],
    });
  try {
    run('packages/database/dist/cli/migrate.js', { QR_MIGRATE_DATABASE: roleUrl(state, 'owner') });
  } catch (error) {
    try {
      close();
    } catch {}
    throw error;
  }
  close();
}

function seedRecord(file) {
  try {
    const record = JSON.parse(readFileSync(file, 'utf8'));
    return record && record.points && record.tenants ? record : null;
  } catch {
    return null;
  }
}

/** The init steps after the state exists; each finished step is recorded, so --resume skips it. */
async function runSteps(dir, state) {
  const paths = stagePaths(dir);
  const mark = (step, value = 'done') => {
    state.steps[step] = value;
    saveState(dir, state);
    if (value === 'done') console.log('stage init: ' + step + ' done');
  };
  if (state.steps.container !== 'done') {
    if (!assertOwnVolume(state)) createVolume(state);
    if (!assertOwnContainer(state)) runContainer(state);
    else if (containerState(state.docker.container) !== 'running')
      docker(['start', state.docker.container]);
    await waitReady(state);
    mark('container');
  } else {
    ensureContainer(state);
    await waitReady(state);
  }
  const { roles } = state.secrets;
  if (state.steps.provision !== 'done') {
    node('packages/database/dist/cli/provision.js', {
      QR_PROVISION_DATABASE: superuserUrl(state),
      QR_OWNER_PASSWORD: roles.owner,
      QR_RUNTIME_PASSWORD: roles.runtime,
      QR_WORKER_PASSWORD: roles.worker,
      QR_STAFF_PASSWORD: roles.staff,
      QR_MAILER_PASSWORD: roles.mailer,
      QR_PAYMENTS_PASSWORD: roles.payments,
      QR_HOOKS_PASSWORD: roles.hooks,
    });
    mark('provision');
  }
  if (state.steps.migrate !== 'done') {
    // A failed migration still closes the window; the original error is what surfaces.
    migrateThenCloseWindow(state, node);
    mark('migrate');
    mark('closeWindow');
  }
  if (state.steps.closeWindow !== 'done') {
    node(
      'packages/database/dist/cli/provision.js',
      { QR_PROVISION_DATABASE: superuserUrl(state) },
      {
        args: ['--close-migration-window'],
      },
    );
    mark('closeWindow');
  }
  if (state.steps.seed !== 'done') {
    // The seed is not idempotent: it runs exactly once. A run that started and left no record may
    // have written part of the sample data, which nothing can tell apart from a clean database.
    if (state.steps.seed === 'started') {
      if (!seedRecord(paths.seed))
        throw new Error(
          'An earlier sample-data run did not finish; the database may hold part of it. Run ' +
            '`pnpm stage destroy --yes-delete-data` and `pnpm stage init` again.',
        );
    } else {
      mark('seed', 'started');
      node('packages/sample-data/dist/cli/seed.js', {
        QR_SEED_DATABASE: roleUrl(state, 'owner'),
        QR_SEED_OUTPUT: paths.seed,
      });
    }
    mark('seed');
  }
  if (state.steps.switches !== 'done') {
    // The seed turns the simulator on for the lab; the stage runs no simulator, so its accounts
    // could never be served. iyzico stays as it is (off) until `pnpm stage iyzico on`.
    psqlAsOwner(state, "SELECT ledger.set_platform_switch('payments.simulatorEnabled', false)");
    mark('switches');
  }
  if (state.steps.owner !== 'done') {
    const record = seedRecord(paths.seed);
    const tenant = record?.tenants?.luwi;
    if (!tenant) throw new Error('seed.json has no luwi tenant');
    // A retry reuses the password already written, so file and account never disagree.
    const password = existsSync(paths.ownerPassword)
      ? readFileSync(paths.ownerPassword, 'utf8').trim()
      : randomBytes(18).toString('base64url');
    writePrivate(paths.ownerPassword, password + '\n');
    node(
      'packages/database/dist/cli/staff-create.js',
      { QR_STAFF_CREATE_DATABASE: roleUrl(state, 'owner') },
      {
        args: ['--tenant', tenant, '--email', state.ownerEmail, '--name', 'Deneme Sahip'],
        input: password + '\n',
      },
    );
    mark('owner');
  }
}

/** `pnpm stage init [--resume] --web-origin … --panel-origin … --hook-origin …`. */
export async function initCommand(dir, flags) {
  assertBuilt();
  let state;
  if (flags.resume) {
    state = readState(dir);
    if (initComplete(state)) {
      console.log('stage init: already complete. Start it with `pnpm stage up`.');
      return;
    }
    console.log('stage init: resuming (flags other than --resume are ignored)');
    ensureDir(dir);
  } else {
    state = newState(flags);
    if (existsSync(stagePaths(dir).state)) createState(dir, state); // throws: never overwrite
    await assertPortsFree(state.ports);
    if (containerState(state.docker.container) !== null)
      throw new Error(
        'A container named ' + state.docker.container + ' already exists; choose --container-name.',
      );
    if (volumeExists(state.docker.volume))
      throw new Error(
        'A volume named ' + state.docker.volume + ' already exists; choose --volume-name.',
      );
    state.paymentKeys = paymentKeyPair();
    createState(dir, state);
  }
  await runSteps(dir, state);
  console.log('\nstage init complete. State: ' + dir);
  console.log('Owner password file: ' + stagePaths(dir).ownerPassword + ' (never printed)');
  console.log(
    'Next: `pnpm stage up` (or install the launchd agent: `pnpm stage launchd --print`).',
  );
}
