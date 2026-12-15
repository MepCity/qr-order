import assert from 'node:assert/strict';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { destroyCommand } from './commands.mjs';
import { migrateThenCloseWindow } from './init.mjs';
import { createState, stagePaths } from './state.mjs';
import { sampleState, tempDir } from './test-support.mjs';

function install(lockPid) {
  const dir = join(tempDir(), 'stage');
  createState(dir, sampleState());
  if (lockPid !== undefined) writeFileSync(stagePaths(dir).pid, String(lockPid));
  return dir;
}

test('destroy: refuses and deletes nothing while the up still runs after SIGTERM', async () => {
  const dir = install(4242);
  const signals = [];
  let removed = false;
  await assert.rejects(
    destroyCommand(dir, true, {
      isUp: () => true,
      kill: (pid, signal) => signals.push([pid, signal]),
      sleep: async () => {},
      remove: () => (removed = true),
    }),
    /did not stop; nothing was deleted/,
  );
  assert.deepEqual(signals, [[4242, 'SIGTERM']]);
  assert.equal(removed, false);
  assert.equal(existsSync(dir), true);
});

test('destroy: waits for the up to exit, then deletes', async () => {
  const dir = install(4242);
  let alive = true;
  let removed = false;
  await destroyCommand(dir, true, {
    isUp: () => alive,
    kill: () => {},
    sleep: async () => {
      alive = false;
    },
    remove: () => (removed = true),
  });
  assert.equal(removed, true);
  assert.equal(existsSync(dir), false);
});

test('destroy: a lock pid that is not a stage up is never signalled', async () => {
  const dir = install(4242);
  const signals = [];
  await destroyCommand(dir, true, {
    isUp: () => false,
    kill: (pid, signal) => signals.push([pid, signal]),
    remove: () => {},
  });
  assert.deepEqual(signals, []);
  assert.equal(existsSync(dir), false);
});

test('migrate: a failing migration still closes the window and rethrows the original error', () => {
  const calls = [];
  const run = (file, env, options) => {
    calls.push(file.split('/').at(-1) + (options?.args ? ' ' + options.args[0] : ''));
    if (file.endsWith('migrate.js')) throw new Error('migration failed');
    if (options?.args) throw new Error('close failed too');
  };
  assert.throws(() => migrateThenCloseWindow(sampleState(), run), /migration failed/);
  assert.deepEqual(calls, ['migrate.js', 'provision.js --close-migration-window']);
});
