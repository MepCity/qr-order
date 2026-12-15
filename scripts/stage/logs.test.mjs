import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { RotatingLog } from './logs.mjs';
import { tempDir } from './test-support.mjs';

test('log: rotates past the size limit and keeps the newest files only', () => {
  const file = join(tempDir(), 'api.log');
  const log = new RotatingLog(file, { maxBytes: 10, keep: 3 });
  for (const line of ['aaaaaaaa\n', 'bbbbbbbb\n', 'cccccccc\n', 'dddddddd\n', 'eeeeeeee\n'])
    log.write(line);
  log.close();
  assert.equal(readFileSync(file, 'utf8'), 'eeeeeeee\n');
  assert.equal(readFileSync(file + '.1', 'utf8'), 'dddddddd\n');
  assert.equal(readFileSync(file + '.2', 'utf8'), 'cccccccc\n');
  assert.equal(readFileSync(file + '.3', 'utf8'), 'bbbbbbbb\n');
  assert.equal(existsSync(file + '.4'), false);
  assert.equal(statSync(file).mode & 0o777, 0o600);
});

test('log: appends to an existing file and counts its size', () => {
  const file = join(tempDir(), 'web.log');
  const first = new RotatingLog(file, { maxBytes: 12 });
  first.write('123456\n');
  first.close();
  const second = new RotatingLog(file, { maxBytes: 12 });
  second.write('abc\n');
  second.write('defgh\n');
  second.close();
  assert.equal(readFileSync(file + '.1', 'utf8'), '123456\nabc\n');
  assert.equal(readFileSync(file, 'utf8'), 'defgh\n');
});

test('log: a single write larger than the limit still lands in one file', () => {
  const file = join(tempDir(), 'big.log');
  const log = new RotatingLog(file, { maxBytes: 4 });
  log.write('0123456789\n');
  log.close();
  assert.equal(readFileSync(file, 'utf8'), '0123456789\n');
});
