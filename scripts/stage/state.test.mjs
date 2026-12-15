import assert from 'node:assert/strict';
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  StateExistsError,
  createState,
  generateSecrets,
  readState,
  saveState,
  stageDir,
  stagePaths,
} from './state.mjs';
import { tempDir } from './test-support.mjs';

const mode = (path) => statSync(path).mode & 0o777;

test('state: directory 0700, state.json 0600, never overwritten', () => {
  const dir = join(tempDir(), 'stage');
  createState(dir, { version: 1, steps: {} });
  const paths = stagePaths(dir);
  assert.equal(mode(dir), 0o700);
  assert.equal(mode(paths.logs), 0o700);
  assert.equal(mode(paths.state), 0o600);
  assert.throws(() => createState(dir, { version: 2 }), StateExistsError);
  assert.equal(readState(dir).version, 1);
  saveState(dir, { version: 1, steps: { seed: 'done' } });
  assert.equal(mode(paths.state), 0o600);
  assert.equal(readState(dir).steps.seed, 'done');
});

test('state: an existing directory is tightened to 0700', () => {
  const dir = tempDir();
  writeFileSync(join(dir, 'other'), 'x');
  createState(dir, { version: 1 });
  assert.equal(mode(dir), 0o700);
  assert.match(readFileSync(stagePaths(dir).state, 'utf8'), /"version": 1/);
});

test('state: role passwords fit provisioning (32–128 letters or digits) and differ', () => {
  const secrets = generateSecrets();
  const values = [secrets.postgres, secrets.proxy, ...Object.values(secrets.roles)];
  for (const value of values) assert.match(value, /^[A-Za-z0-9]{32,128}$/);
  assert.equal(new Set(values).size, values.length);
  assert.deepEqual(Object.keys(secrets.roles).sort(), [
    'hooks',
    'mailer',
    'owner',
    'payments',
    'runtime',
    'staff',
    'worker',
  ]);
});

test('state: QR_STAGE_DIR overrides the default directory', () => {
  assert.equal(stageDir({ QR_STAGE_DIR: '/tmp/x' }), '/tmp/x');
  assert.match(stageDir({}), /\.local\/stage$/);
});
