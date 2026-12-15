import { closeSync, existsSync, fstatSync, openSync, renameSync, rmSync, writeSync } from 'node:fs';

export const LOG_MAX_BYTES = 10 * 1024 * 1024;
export const LOG_KEEP = 5;

/**
 * An append-only log file with size rotation: once a write would take `<name>.log` past
 * `maxBytes`, it becomes `<name>.log.1` (older ones move up to `.2` … `.<keep>`, the oldest is
 * dropped) and a new file is started. Files are readable by this user only. Synchronous writes:
 * the volume of a test install is small and nothing is lost on a crash of the supervisor.
 */
export class RotatingLog {
  constructor(file, { maxBytes = LOG_MAX_BYTES, keep = LOG_KEEP } = {}) {
    this.file = file;
    this.maxBytes = maxBytes;
    this.keep = keep;
    this.open();
  }

  open() {
    this.fd = openSync(this.file, 'a', 0o600);
    this.size = fstatSync(this.fd).size;
  }

  rotate() {
    closeSync(this.fd);
    rmSync(this.file + '.' + this.keep, { force: true });
    for (let i = this.keep - 1; i >= 1; i--) {
      const from = this.file + '.' + i;
      if (existsSync(from)) renameSync(from, this.file + '.' + (i + 1));
    }
    renameSync(this.file, this.file + '.1');
    this.open();
  }

  write(chunk) {
    const data = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
    if (this.size > 0 && this.size + data.length > this.maxBytes) this.rotate();
    writeSync(this.fd, data);
    this.size += data.length;
  }

  /** One line from the supervisor itself, with a timestamp. Never pass a secret here. */
  note(text) {
    this.write('[stage ' + new Date().toISOString() + '] ' + text + '\n');
  }

  close() {
    closeSync(this.fd);
  }
}
