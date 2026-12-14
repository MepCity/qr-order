import { describe, expect, it } from 'vitest';
import { RequestGate } from './request-gate';

function deferred<T>() {
  let resolve: (value: T) => void = () => undefined;
  let reject: (error: unknown) => void = () => undefined;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('RequestGate', () => {
  it('applies a result whose generation is still current', async () => {
    const gate = new RequestGate();
    const result = await gate.run(gate.start(), () => Promise.resolve('page-2'));
    expect(result).toEqual({ status: 'ok', value: 'page-2' });
  });

  it('drops a pending load-more page once the filters change (reset)', async () => {
    const gate = new RequestGate();
    const page = deferred<string>();
    const loadMore = gate.run(gate.start(), () => page.promise);
    const reloadSignals: AbortSignal[] = [];
    gate.reset();
    const reload = await gate.run(gate.start(), (signal) => {
      reloadSignals.push(signal);
      return Promise.resolve('fresh-page-1');
    });
    page.resolve('stale-page-2');
    expect(await loadMore).toEqual({ status: 'stale' });
    expect(reload).toEqual({ status: 'ok', value: 'fresh-page-1' });
    expect(reloadSignals[0]?.aborted).toBe(false);
  });

  it('aborts the superseded request and reports its error as stale', async () => {
    const gate = new RequestGate();
    const ticket = gate.start();
    const pending = gate.run(
      ticket,
      (signal) =>
        new Promise<string>((_, reject) => {
          signal.addEventListener('abort', () => reject(new Error('aborted')));
        }),
    );
    gate.reset();
    expect(ticket.signal.aborted).toBe(true);
    expect(await pending).toEqual({ status: 'stale' });
  });

  it('reports errors of current requests', async () => {
    const gate = new RequestGate();
    const failure = deferred<string>();
    const pending = gate.run(gate.start(), () => failure.promise);
    failure.reject(new Error('boom'));
    const result = await pending;
    expect(result.status).toBe('error');
  });
});
