import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, mock, test } from 'node:test';
import { Backoff, Supervisor, guardLog } from './supervisor.mjs';

test('backoff: 1 s doubling to 30 s, reset after 60 s of uptime', () => {
  const backoff = new Backoff();
  const quick = [0, 0, 0, 0, 0, 0, 0].map(() => backoff.next(500));
  assert.deepEqual(quick, [1000, 2000, 4000, 8000, 16000, 30000, 30000]);
  assert.equal(backoff.next(59_999), 30000);
  assert.equal(backoff.next(60_000), 1000);
  assert.equal(backoff.next(10), 2000);
});

/** A child process stand-in the test ends at will. */
class FakeChild extends EventEmitter {
  static pid = 100;
  constructor() {
    super();
    this.pid = FakeChild.pid++;
    this.stdout = new PassThrough();
    this.stderr = new PassThrough();
    this.exitCode = null;
    this.signalCode = null;
    this.signals = [];
  }
  exit(code, signal = null) {
    this.exitCode = code;
    this.signalCode = signal;
    this.emit('exit', code, signal);
  }
  kill(signal) {
    this.signals.push(signal);
    if (this.ignoreTerm && signal === 'SIGTERM') return;
    queueMicrotask(() => this.exit(null, signal));
  }
}

const fakeLog = () => {
  const lines = [];
  return {
    lines,
    write: (chunk) => lines.push(String(chunk)),
    note: (t) => lines.push(t),
    close() {},
  };
};

function harness(specs) {
  const children = [];
  const logs = {};
  const supervisor = new Supervisor({
    specs,
    logDir: '/nonexistent',
    spawn: (command, args) => {
      const child = new FakeChild();
      child.command = args[0];
      children.push(child);
      return child;
    },
    openLog: (file) => (logs[file.split('/').at(-1)] = fakeLog()),
  });
  return { supervisor, children, logs };
}

const service = (name) => ({ name, kind: 'service', command: 'node', args: [name], env: {} });

beforeEach(() => mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 }));
afterEach(() => mock.timers.reset());

test('supervisor: a crashing service restarts with backoff; a healthy run resets it', () => {
  const { supervisor, children } = harness([service('api')]);
  supervisor.start();
  assert.equal(children.length, 1);
  const delays = [];
  for (let i = 0; i < 6; i++) {
    children.at(-1).exit(1);
    const count = children.length;
    let waited = 0;
    while (children.length === count) {
      mock.timers.tick(500);
      waited += 500;
    }
    delays.push(waited);
  }
  assert.deepEqual(delays, [1000, 2000, 4000, 8000, 16000, 30000]);
  assert.equal(supervisor.snapshot().api.restarts, 6);
  // Up for a minute: the next crash restarts after 1 s again.
  mock.timers.tick(60_000);
  children.at(-1).exit(1);
  mock.timers.tick(999);
  assert.equal(children.length, 7);
  mock.timers.tick(1);
  assert.equal(children.length, 8);
  assert.equal(supervisor.snapshot().api.status, 'running');
});

test('supervisor: a timer runs every interval after the previous run ended', () => {
  const { supervisor, children } = harness([
    {
      name: 'cleanup',
      kind: 'timer',
      command: 'node',
      args: ['cleanup'],
      env: {},
      intervalMs: 60_000,
    },
  ]);
  supervisor.start();
  assert.equal(children.length, 0);
  mock.timers.tick(60_000);
  assert.equal(children.length, 1);
  mock.timers.tick(120_000); // still running: no second run
  assert.equal(children.length, 1);
  children[0].exit(0);
  mock.timers.tick(59_999);
  assert.equal(children.length, 1);
  mock.timers.tick(1);
  assert.equal(children.length, 2);
  assert.equal(supervisor.snapshot().cleanup.runs, 2);
});

test('supervisor: output goes to the process log', () => {
  const { supervisor, children, logs } = harness([service('api')]);
  supervisor.start();
  children[0].stdout.write('hello\n');
  children[0].stderr.write('oops\n');
  assert.ok(logs['api.log'].lines.includes('hello\n'));
  assert.ok(logs['api.log'].lines.includes('oops\n'));
});

test('supervisor: stop ends children in reverse order, SIGKILL after the timeout', async () => {
  const { supervisor, children } = harness([service('api'), service('web'), service('edge')]);
  supervisor.start();
  const order = [];
  for (const child of children) child.once('exit', () => order.push(child.command));
  children[1].ignoreTerm = true;
  const stopped = supervisor.stop();
  // Let the edge stop, then let the web server overrun its 5 s.
  for (let i = 0; i < 10 && order.length < 1; i++) await Promise.resolve();
  for (let i = 0; i < 20; i++) {
    await Promise.resolve();
    mock.timers.tick(1000);
  }
  await stopped;
  assert.deepEqual(order, ['edge', 'web', 'api']);
  assert.deepEqual(children[1].signals, ['SIGTERM', 'SIGKILL']);
  assert.equal(children.length, 3, 'nothing restarted while stopping');
  assert.ok(Object.values(supervisor.snapshot()).every((entry) => entry.status === 'stopped'));
});

test('supervisor: a worst-case stop of 8 children stays under 45 s', () => {
  const { supervisor } = harness([service('api')]);
  assert.ok(supervisor.stopTimeoutMs * 8 < 45_000);
});

test('supervisor: output after the log was closed is dropped, not thrown', async () => {
  const { supervisor, children, logs } = harness([service('api')]);
  supervisor.start();
  await supervisor.stop();
  children[0].emit('close', null, 'SIGTERM'); // all output read: now the log closes
  assert.doesNotThrow(() => children[0].stdout.write('late\n'));
  assert.ok(!logs['api.log'].lines.includes('late\n'));
});

test('guardLog: writes after close are dropped', () => {
  const calls = [];
  const log = guardLog({
    write: (chunk) => calls.push(chunk),
    note: (text) => calls.push(text),
    close: () => calls.push('close'),
  });
  log.write('a');
  log.close();
  log.close();
  assert.doesNotThrow(() => {
    log.write('b');
    log.note('c');
  });
  assert.deepEqual(calls, ['a', 'close']);
});
