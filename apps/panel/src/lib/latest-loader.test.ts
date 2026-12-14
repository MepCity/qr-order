import { describe, expect, it } from 'vitest';
import { LatestLoader } from './latest-loader';

interface Detail {
  readonly visit: { readonly id: string };
  readonly n: number;
}

/** A fetch whose answers the test hands out by id, in any order. */
function slowFetch() {
  const calls: { id: string; signal: AbortSignal; resolve: (d: Detail) => void }[] = [];
  return {
    calls,
    fetch: (id: string, signal: AbortSignal) =>
      new Promise<Detail>((resolve) => calls.push({ id, signal, resolve })),
    answer(index: number, data: Detail) {
      calls[index]?.resolve(data);
    },
  };
}

function setup() {
  const io = slowFetch();
  const shown: string[] = [];
  const errors: string[] = [];
  const loading: boolean[] = [];
  const loader = new LatestLoader<Detail>({
    fetch: io.fetch,
    idOf: (d) => d.visit.id,
    onData: (id, d) => shown.push(`${id}:${d.n}`),
    onError: (id) => errors.push(id),
    onLoading: (l) => loading.push(l),
  });
  return { io, shown, errors, loading, loader };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('LatestLoader', () => {
  it('selecting A then B never shows A, even when A answers last', async () => {
    const { io, shown, loader } = setup();
    void loader.select('A');
    void loader.select('B');
    expect(io.calls.map((c) => c.id)).toEqual(['A', 'B']);
    expect(io.calls[0]?.signal.aborted).toBe(true);
    io.answer(1, { visit: { id: 'B' }, n: 1 });
    await tick();
    io.answer(0, { visit: { id: 'A' }, n: 1 });
    await tick();
    expect(shown).toEqual(['B:1']);
    expect(loader.selected).toBe('B');
  });

  it('drops an older reload of the same selection that answers after a newer one', async () => {
    const { io, shown, loader } = setup();
    void loader.select('A');
    void loader.reload();
    io.answer(1, { visit: { id: 'A' }, n: 2 });
    await tick();
    io.answer(0, { visit: { id: 'A' }, n: 1 });
    await tick();
    expect(shown).toEqual(['A:2']);
  });

  it('drops an answer for another record than the one selected', async () => {
    const { io, shown, loader } = setup();
    void loader.select('A');
    io.answer(0, { visit: { id: 'B' }, n: 1 });
    await tick();
    expect(shown).toEqual([]);
  });

  it('clears: a null selection drops what is in flight and reports not loading', async () => {
    const { io, shown, errors, loading, loader } = setup();
    void loader.select('A');
    void loader.select(null);
    io.answer(0, { visit: { id: 'A' }, n: 1 });
    await tick();
    expect(shown).toEqual([]);
    expect(errors).toEqual([]);
    expect(loading.at(-1)).toBe(false);
  });

  it('reports errors of the latest load only, and nothing after dispose', async () => {
    const shown: string[] = [];
    const errors: string[] = [];
    const rejects: ((e: Error) => void)[] = [];
    const loader = new LatestLoader<Detail>({
      fetch: () => new Promise<Detail>((_resolve, reject) => rejects.push(reject)),
      idOf: (d) => d.visit.id,
      onData: (id) => shown.push(id),
      onError: (id) => errors.push(id),
      onLoading: () => {},
    });
    void loader.select('A');
    void loader.select('B');
    rejects[0]?.(new Error('old'));
    rejects[1]?.(new Error('new'));
    await tick();
    expect(errors).toEqual(['B']);
    void loader.reload();
    loader.dispose();
    rejects[2]?.(new Error('late'));
    await tick();
    expect(errors).toEqual(['B']);
  });
});
