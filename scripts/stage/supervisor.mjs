import { spawn as childSpawn } from 'node:child_process';
import { join } from 'node:path';
import { RotatingLog } from './logs.mjs';

/**
 * Restart delay of a crashed process: 1 s, doubling up to 30 s; a run that lasted at least 60 s
 * counts as healthy and starts the sequence again.
 */
export class Backoff {
  constructor({ initialMs = 1000, maxMs = 30_000, resetAfterMs = 60_000 } = {}) {
    this.initialMs = initialMs;
    this.maxMs = maxMs;
    this.resetAfterMs = resetAfterMs;
    this.attempt = 0;
  }

  /** The delay before the next start, given how long the run that just ended lasted. */
  next(uptimeMs) {
    if (uptimeMs >= this.resetAfterMs) this.attempt = 0;
    const delay = Math.min(this.initialMs * 2 ** this.attempt, this.maxMs);
    this.attempt++;
    return delay;
  }
}

/** Wraps a log so that writes after close() are dropped (late child output must not crash). */
export function guardLog(log) {
  let closed = false;
  return {
    write: (chunk) => {
      if (!closed) log.write(chunk);
    },
    note: (text) => {
      if (!closed) log.note(text);
    },
    close: () => {
      if (closed) return;
      closed = true;
      log.close();
    },
  };
}

const describeExit = (code, signal, error) =>
  error ? 'error ' + (error.code ?? error.message) : signal ? 'signal ' + signal : 'code ' + code;

/**
 * Runs and supervises the stage's processes. A `service` that exits is restarted with Backoff; a
 * `timer` runs every `intervalMs`, counted from the end of the previous run, never overlapping.
 * stdout and stderr of each go to `<logDir>/<name>.log` (RotatingLog). stop() ends them in
 * reverse order: SIGTERM, then SIGKILL after `stopTimeoutMs`.
 *
 * @typedef {{ name: string, kind: 'service' | 'timer', command: string, args: string[], cwd?: string, env: Record<string, string>, intervalMs?: number }} ProcessSpec
 */
export class Supervisor {
  /**
   * @param {{ specs: ProcessSpec[], logDir: string, spawn?: typeof childSpawn, onChange?: () => void, now?: () => number, stopTimeoutMs?: number, openLog?: (file: string) => { write(chunk: unknown): void, note(text: string): void, close(): void } }} options
   */
  constructor({
    specs,
    logDir,
    spawn = childSpawn,
    onChange = () => {},
    now = () => Date.now(),
    stopTimeoutMs = 5000, // 8 children in sequence stay under 45 s (launchd ExitTimeOut is 60)
    openLog = (file) => new RotatingLog(file),
  }) {
    this.spawn = spawn;
    this.onChange = onChange;
    this.now = now;
    this.stopTimeoutMs = stopTimeoutMs;
    this.stopping = false;
    this.entries = specs.map((spec) => ({
      spec,
      log: guardLog(openLog(join(logDir, spec.name + '.log'))),
      open: 0,
      logDone: false,
      backoff: new Backoff(),
      child: null,
      exited: null,
      timer: null,
      startedAt: null,
      restarts: 0,
      runs: 0,
      lastExit: null,
      lastExitAt: null,
      status: 'pending',
      nextAt: null,
    }));
  }

  start() {
    for (const entry of this.entries) {
      if (entry.spec.kind === 'timer') this.schedule(entry, entry.spec.intervalMs);
      else this.launch(entry);
    }
    this.onChange();
  }

  schedule(entry, delay) {
    entry.nextAt = this.now() + delay;
    entry.timer = setTimeout(() => {
      entry.timer = null;
      if (!this.stopping) this.launch(entry);
    }, delay);
  }

  launch(entry) {
    const { spec, log } = entry;
    entry.startedAt = this.now();
    entry.nextAt = null;
    entry.status = 'running';
    let child;
    let settle;
    entry.exited = new Promise((resolve) => (settle = resolve));
    let ended = false;
    const end = (code, signal, error) => {
      if (ended) return;
      ended = true;
      entry.child = null;
      entry.lastExit = describeExit(code, signal, error);
      entry.lastExitAt = this.now();
      settle();
      this.ended(entry, code, signal, error);
    };
    try {
      child = this.spawn(spec.command, spec.args, {
        cwd: spec.cwd,
        env: spec.env,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (error) {
      end(null, null, error);
      return;
    }
    entry.child = child;
    if (spec.kind === 'timer') entry.runs++;
    else log.note('started ' + spec.name + ' (pid ' + child.pid + ')');
    child.stdout?.on('data', (chunk) => log.write(chunk));
    child.stderr?.on('data', (chunk) => log.write(chunk));
    // The log is closed on 'close' (all output read), not 'exit': data can follow an exit.
    entry.open++;
    let closedOnce = false;
    const closed = () => {
      if (closedOnce) return;
      closedOnce = true;
      entry.open--;
      this.closeLog(entry);
    };
    child.once('close', closed);
    child.once('error', (error) => {
      closed();
      end(null, null, error);
    });
    child.once('exit', (code, signal) => end(code, signal));
    this.onChange();
  }

  /** Closes the entry's log once stop() was called and no child has output left to deliver. */
  closeLog(entry) {
    if (this.stopping && entry.logDone && entry.open <= 0) entry.log.close();
  }

  ended(entry, code, signal, error) {
    const { spec, log } = entry;
    if (this.stopping) {
      entry.status = 'stopped';
      this.onChange();
      return;
    }
    if (spec.kind === 'timer') {
      if (code !== 0) log.note(spec.name + ' run ended with ' + describeExit(code, signal, error));
      entry.status = 'idle';
      this.schedule(entry, spec.intervalMs);
    } else {
      const uptime = this.now() - entry.startedAt;
      const delay = entry.backoff.next(uptime);
      entry.restarts++;
      entry.status = 'restarting';
      log.note(
        spec.name +
          ' exited (' +
          describeExit(code, signal, error) +
          ') after ' +
          Math.round(uptime / 1000) +
          ' s; restarting in ' +
          delay / 1000 +
          ' s',
      );
      this.schedule(entry, delay);
    }
    this.onChange();
  }

  /** A JSON-friendly view for the status file: no environment, no arguments. */
  snapshot() {
    return Object.fromEntries(
      this.entries.map((entry) => [
        entry.spec.name,
        {
          kind: entry.spec.kind,
          status: entry.status,
          pid: entry.child?.pid ?? null,
          startedAt: entry.status === 'running' ? entry.startedAt : null,
          restarts: entry.restarts,
          runs: entry.runs,
          lastExit: entry.lastExit,
          lastExitAt: entry.lastExitAt,
          nextAt: entry.nextAt,
        },
      ]),
    );
  }

  async terminate(entry) {
    const { child } = entry;
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    child.kill('SIGTERM');
    let timer;
    const timedOut = new Promise((resolve) => {
      timer = setTimeout(() => resolve(true), this.stopTimeoutMs);
    });
    const late = await Promise.race([entry.exited.then(() => false), timedOut]);
    clearTimeout(timer);
    if (late) {
      entry.log.note(entry.spec.name + ' did not stop in time; killing it');
      child.kill('SIGKILL');
      await entry.exited;
    }
  }

  /** Stops every process in reverse start order; resolves once all have ended. */
  async stop() {
    this.stopping = true;
    for (const entry of this.entries) {
      if (entry.timer) clearTimeout(entry.timer);
      entry.timer = null;
      entry.nextAt = null;
    }
    for (const entry of [...this.entries].reverse()) {
      await this.terminate(entry);
      entry.status = 'stopped';
    }
    this.onChange();
    for (const entry of this.entries) {
      entry.logDone = true;
      this.closeLog(entry);
    }
  }
}
