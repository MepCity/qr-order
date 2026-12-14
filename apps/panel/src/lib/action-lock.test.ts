import { describe, expect, it } from 'vitest';
import { ActionLock } from './action-lock';

describe('ActionLock', () => {
  it('runs a double tap once: the second call in the same tick sees the lock', async () => {
    const lock = new ActionLock();
    let runs = 0;
    let release: () => void = () => {};
    const work = () =>
      new Promise<void>((resolve) => {
        runs++;
        release = resolve;
      });
    const first = lock.run('t1', work);
    // No await, no re-render: exactly what a second tap in the same frame does.
    const second = lock.run('t1', work);
    const other = lock.run('t2', work);
    expect(runs).toBe(1);
    expect(lock.held).toBe('t1');
    await expect(second).resolves.toBe(false);
    await expect(other).resolves.toBe(false);
    release();
    await expect(first).resolves.toBe(true);
    expect(lock.held).toBeNull();
    // Free again afterwards, also after a failure.
    await expect(lock.run('t3', () => Promise.reject(new Error('boom')))).rejects.toThrow('boom');
    expect(lock.held).toBeNull();
    await expect(lock.run('t4', async () => {})).resolves.toBe(true);
  });

  it('only the holder releases', () => {
    const lock = new ActionLock();
    expect(lock.tryAcquire('a')).toBe(true);
    lock.release('b');
    expect(lock.tryAcquire('b')).toBe(false);
    lock.release('a');
    expect(lock.tryAcquire('b')).toBe(true);
  });
});
