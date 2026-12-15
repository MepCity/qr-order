import assert from 'node:assert/strict';
import { existsSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { acquireLock } from './lock.mjs';
import { isStageUp } from './pid-identity.mjs';
import { tempDir } from './test-support.mjs';

const UP = '/usr/local/bin/node /repo/scripts/stage.mjs up';
const lockFile = (pid = 4242) => {
  const file = join(tempDir(), 'up.pid');
  writeFileSync(file, String(pid));
  return file;
};
// Boot was an hour ago; the lock file was just written, so it postdates the boot.
const opts = (isUp) => ({ isUp, uptimeSeconds: () => 3600, pid: 77 });

test('isStageUp: only a stage.mjs up command line counts', () => {
  assert.equal(
    isStageUp(1, () => UP + '\n'),
    true,
  );
  assert.equal(
    isStageUp(1, () => '/usr/bin/vim notes.txt'),
    false,
  );
  assert.equal(
    isStageUp(1, () => '/repo/scripts/stage.mjs status'),
    false,
  );
  assert.equal(
    isStageUp(1, () => ''),
    false,
  );
  assert.equal(
    isStageUp(1, () => {
      throw new Error('ps failed');
    }),
    false,
  );
  assert.equal(
    isStageUp(NaN, () => UP),
    false,
  );
});

test('lock: a live stage up refuses', () => {
  const file = lockFile();
  assert.throws(
    () =>
      acquireLock(
        file,
        opts(() => true),
      ),
    /already running \(pid 4242\)/,
  );
  assert.equal(readFileSync(file, 'utf8'), '4242');
});

test('lock: a pid that is alive but another command is stale', () => {
  const file = lockFile();
  const release = acquireLock(
    file,
    opts((pid) => isStageUp(pid, () => '/usr/bin/vim')),
  );
  assert.equal(readFileSync(file, 'utf8'), '77');
  release();
  assert.equal(existsSync(file), false);
});

test('lock: a pid that is gone is stale', () => {
  const file = lockFile();
  acquireLock(
    file,
    opts(() => false),
  );
  assert.equal(readFileSync(file, 'utf8'), '77');
});

test('lock: a lock older than the boot is stale even if the pid looks like stage up', () => {
  const file = lockFile();
  const old = new Date(Date.now() - 2 * 3600 * 1000);
  utimesSync(file, old, old);
  acquireLock(
    file,
    opts(() => true),
  );
  assert.equal(readFileSync(file, 'utf8'), '77');
});

test('lock: a free lock is taken and released', () => {
  const file = join(tempDir(), 'up.pid');
  const release = acquireLock(
    file,
    opts(() => false),
  );
  assert.equal(readFileSync(file, 'utf8'), '77');
  release();
  assert.equal(existsSync(file), false);
});
